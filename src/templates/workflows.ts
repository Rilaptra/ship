import type { InitPreset, ResolvedShipConfig } from "../types.js";

export interface GeneratedTemplateFile {
  path: string;
  content: string;
  description: string;
}

export function renderBunfigToml(includeTailwind = false): string {
  const lines = [
    "[fmt]",
    "printWidth = 100",
    "tabWidth = 2",
    "semi = true",
    "singleQuote = false",
    "sortImports = true",
  ];
  if (includeTailwind) lines.push("sortTailwindcss = true");
  lines.push("sortPackageJson = true");
  lines.push('ignorePatterns = ["dist/**", ".next/**", "target/**"]');
  return `${lines.join("\n")}\n`;
}

export function renderDependabotYml(opts: { includeNpm?: boolean; cargoDir?: string }): string {
  const blocks: string[] = [
    `version: 2
updates:
  - package-ecosystem: "github-actions"
    directory: "/"
    schedule:
      interval: "weekly"
    groups:
      actions:
        patterns:
          - "*"`,
  ];

  if (opts.includeNpm !== false) {
    blocks.push(`  - package-ecosystem: "npm"
    directory: "/"
    schedule:
      interval: "weekly"
    open-pull-requests-limit: 5
    groups:
      minor-and-patch:
        update-types: ["minor", "patch"]`);
  }

  if (opts.cargoDir) {
    blocks.push(`  - package-ecosystem: "cargo"
    directory: "${opts.cargoDir}"
    schedule:
      interval: "weekly"
    open-pull-requests-limit: 3
    groups:
      rust-minor-patch:
        update-types: ["minor", "patch"]`);
  }

  return `${blocks.join("\n\n")}\n`;
}

export function renderCiWorkflow(opts: {
  branch: string;
  crossOs?: boolean;
  hasTests?: boolean;
  isNextjs?: boolean;
}): string {
  const matrixBlock = opts.crossOs
    ? `    runs-on: \${{ matrix.os }}
    strategy:
      fail-fast: false
      matrix:
        os: [ubuntu-latest, windows-latest, macos-latest]
        bun-version: ["1.4.5", "latest"]`
    : `    runs-on: ubuntu-latest`;

  const bunVersion = opts.crossOs ? "${{ matrix.bun-version }}" : '"1.4.5"';
  const testStep = opts.hasTests
    ? `
      - name: Test (bun:test)
        run: bun test --parallel`
    : "";
  const envBlock = opts.isNextjs
    ? `    env:
      NEXT_TELEMETRY_DISABLED: "1"
`
    : "";

  return `name: CI

on:
  push:
    branches: [${opts.branch}]
  pull_request:
    branches: [${opts.branch}]
  workflow_dispatch:

concurrency:
  group: ci-\${{ github.ref }}
  cancel-in-progress: true

jobs:
  verify:
    name: Format, Typecheck${opts.hasTests ? ", Test" : ""} & Build
${matrixBlock}
    timeout-minutes: 15
${envBlock}
    steps:
      - name: Checkout
        uses: actions/checkout@v7

      - name: Setup Bun
        uses: oven-sh/setup-bun@v2
        with:
          bun-version: ${bunVersion}

      - name: Install dependencies
        run: bun install --frozen-lockfile

      - name: Format check (bun fmt)
        run: bun fmt --check

      - name: Typecheck (bun check)
        run: bun check
${testStep}
      - name: Build
        run: bun run build
`;
}

export function renderPrCheckWorkflow(branch: string): string {
  return `name: PR Gate

on:
  pull_request:
    types: [opened, edited, synchronize, reopened]
    branches: [${branch}]

jobs:
  pr-policy:
    name: Conventional PR Title & SemVer Label
    runs-on: ubuntu-latest
    steps:
      - name: Validate Conventional PR Title
        env:
          PR_TITLE: \${{ github.event.pull_request.title }}
        run: |
          if echo "$PR_TITLE" | grep -Eq '^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\\([^)]+\\))?!?: .+'; then
            echo "Valid Conventional PR title: $PR_TITLE"
          else
            echo "::error::PR title must follow Conventional Commits (e.g. feat(scope): description or feat!: breaking change)"
            exit 1
          fi
`;
}

export function renderReleaseWorkflow(opts: {
  branch: string;
  packageName: string;
  scope?: string;
  publishNpm?: boolean;
  publishGhPackages?: boolean;
  makeLatest?: boolean;
  tagTrigger?: string;
}): string {
  const latestFlag = opts.makeLatest === false ? "--latest=false" : "--latest";
  if (opts.tagTrigger) {
    return `name: Tag Release

on:
  push:
    tags:
      - "${opts.tagTrigger}"

permissions:
  contents: write

jobs:
  release:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout
        uses: actions/checkout@v7
        with:
          fetch-depth: 0

      - name: Extract Release Notes
        run: |
          TAG="\${GITHUB_REF_NAME}"
          VER="\${TAG##*v}"
          if [ -f ".rship/release-notes.md" ]; then
            cp .rship/release-notes.md release-notes.md
          else
            awk -v ver="$VER" '
              $0 == "## [" ver "]" || index($0, "## [" ver "]") == 1 { flag=1; next }
              (/^## \\[/ || /^\\[[^\\]]+\\]:/) && flag { exit }
              flag { print }
            ' CHANGELOG.md > release-notes.md
          fi
          [ -s release-notes.md ] || echo "Release $TAG" > release-notes.md

      - name: Create GitHub Release
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          gh release create "\${GITHUB_REF_NAME}" \\
            --title "\${GITHUB_REF_NAME}" \\
            --notes-file release-notes.md \\
            ${latestFlag}
`;
  }

  const scope = opts.scope ?? "@rilaptra";
  const npmSteps = opts.publishNpm
    ? `
      - name: Check npm registry for existing version
        id: npm_state
        run: |
          if npm view "${opts.packageName}@\${{ steps.version.outputs.version }}" version >/dev/null 2>&1; then
            echo "published=true" >> "$GITHUB_OUTPUT"
          else
            echo "published=false" >> "$GITHUB_OUTPUT"
          fi

      - name: Publish to npmjs.org
        if: steps.npm_state.outputs.published != 'true' && secrets.NPM_TOKEN != ''
        env:
          NPM_TOKEN: \${{ secrets.NPM_TOKEN }}
          NPM_CONFIG_USERCONFIG: \${{ runner.temp }}/.npmrc-npmjs
        run: |
          echo "//registry.npmjs.org/:_authToken=\${NPM_TOKEN}" > "$NPM_CONFIG_USERCONFIG"
          npm publish --access public --provenance`
    : "";

  const ghPkgSteps = opts.publishGhPackages
    ? `
      - name: Publish to GitHub Packages
        env:
          GITHUB_TOKEN: \${{ github.token }}
          NPM_CONFIG_USERCONFIG: \${{ runner.temp }}/.npmrc-ghpkg
        run: |
          {
            echo "${scope}:registry=https://npm.pkg.github.com"
            echo "//npm.pkg.github.com/:_authToken=\${GITHUB_TOKEN}"
          } > "$NPM_CONFIG_USERCONFIG"

          if npm view "${opts.packageName}@\${{ steps.version.outputs.version }}" version >/dev/null 2>&1; then
            echo "v\${{ steps.version.outputs.version }} already exists on GitHub Packages — skipped."
          else
            npm publish
          fi`
    : "";

  return `name: Release

on:
  push:
    branches: [${opts.branch}]
  workflow_dispatch:

concurrency:
  group: release
  cancel-in-progress: false

permissions:
  contents: write
  packages: write
  id-token: write

jobs:
  release:
    name: Verify, Publish, Tag & GitHub Release
    runs-on: ubuntu-latest
    steps:
      - name: Checkout
        uses: actions/checkout@v7
        with:
          fetch-depth: 0

      - name: Setup Bun
        uses: oven-sh/setup-bun@v2
        with:
          bun-version: "1.4.5"

      - name: Setup Node.js (npm publish CLI)
        uses: actions/setup-node@v4
        with:
          node-version: "20"

      - name: Install, verify & build
        run: |
          bun install --frozen-lockfile
          bun fmt --check
          bun check
          bun test --parallel
          bun run build

      - name: Read package version & check release state
        id: version
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          VERSION=$(bun -p "require('./package.json').version")
          echo "version=$VERSION" >> "$GITHUB_OUTPUT"
          echo "tag=v$VERSION" >> "$GITHUB_OUTPUT"

          if git rev-parse "v$VERSION" >/dev/null 2>&1; then
            echo "tag_exists=true" >> "$GITHUB_OUTPUT"
          else
            echo "tag_exists=false" >> "$GITHUB_OUTPUT"
          fi

          if gh release view "v$VERSION" >/dev/null 2>&1; then
            echo "release_exists=true" >> "$GITHUB_OUTPUT"
          else
            echo "release_exists=false" >> "$GITHUB_OUTPUT"
          fi
${npmSteps}${ghPkgSteps}
      - name: Create and push tag (if missing)
        if: steps.version.outputs.tag_exists == 'false'
        run: |
          git tag "\${{ steps.version.outputs.tag }}"
          git push origin "\${{ steps.version.outputs.tag }}"

      - name: Extract release notes
        if: steps.version.outputs.release_exists == 'false'
        run: |
          VERSION="\${{ steps.version.outputs.version }}"
          if [ -f ".rship/release-notes.md" ]; then
            cp .rship/release-notes.md release-notes.md
          else
            awk -v ver="$VERSION" '
              $0 == "## [" ver "]" || index($0, "## [" ver "]") == 1 { flag=1; next }
              (/^## \\[/ || /^\\[[^\\]]+\\]:/) && flag { exit }
              flag { print }
            ' CHANGELOG.md > release-notes.md
          fi
          [ -s release-notes.md ] || echo "Release v$VERSION" > release-notes.md

      - name: Create GitHub Release (if missing)
        if: steps.version.outputs.release_exists == 'false'
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          gh release create "\${{ steps.version.outputs.tag }}" \\
            --title "v\${{ steps.version.outputs.version }}" \\
            --target "$GITHUB_SHA" \\
            ${latestFlag} \\
            --notes-file release-notes.md
`;
}

export function renderBinaryWorkflow(opts: {
  branch: string;
  binaryName: string;
  entrypoint: string;
}): string {
  return `name: Build & Publish Standalone Binaries

on:
  push:
    tags:
      - "v*"
  workflow_dispatch:

permissions:
  contents: write

jobs:
  build-binary:
    runs-on: \${{ matrix.os }}
    strategy:
      fail-fast: false
      matrix:
        include:
          - os: ubuntu-latest
            artifact: ${opts.binaryName}-linux-x64
          - os: windows-latest
            artifact: ${opts.binaryName}-windows-x64.exe
          - os: macos-latest
            artifact: ${opts.binaryName}-darwin-arm64

    steps:
      - uses: actions/checkout@v7
      - uses: oven-sh/setup-bun@v2
        with:
          bun-version: "1.4.5"

      - name: Install & compile standalone binary
        shell: bash
        run: |
          bun install --frozen-lockfile
          mkdir -p dist-bin
          bun build --compile --bytecode ${opts.entrypoint} --outfile "dist-bin/\${{ matrix.artifact }}"
          bun -e "const p='dist-bin/\${{ matrix.artifact }}'; const h=Bun.SHA256.hash(await Bun.file(p).bytes(),'hex'); await Bun.write(p+'.sha256', h+'  \${{ matrix.artifact }}\\n');"

      - name: Upload binary + SHA-256 to GitHub Release
        if: startsWith(github.ref, 'refs/tags/')
        shell: bash
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          TAG="\${GITHUB_REF_NAME}"
          for i in $(seq 1 24); do
            if gh release view "$TAG" >/dev/null 2>&1; then
              break
            fi
            echo "Waiting for release $TAG to be created ($i/24)..."
            sleep 5
          done
          if ! gh release view "$TAG" >/dev/null 2>&1; then
            gh release create "$TAG" --title "$TAG" --generate-notes || true
          fi
          gh release upload "$TAG" \\
            "dist-bin/\${{ matrix.artifact }}" \\
            "dist-bin/\${{ matrix.artifact }}.sha256" \\
            --clobber
`;
}

export function generatePresetTemplates(
  preset: InitPreset,
  config: ResolvedShipConfig,
): GeneratedTemplateFile[] {
  const files: GeneratedTemplateFile[] = [];
  const isNext = preset === "nextjs" || preset === "hybrid-rust";
  const isBunPkg = preset === "bun-pkg" || preset === "all";
  const cargoTarget = config.targets.find((t) => t.kind === "cargo");
  const cargoDir = cargoTarget
    ? `/${cargoTarget.manifestPath.replace(/\/?Cargo\.toml$/, "") || ""}`
    : preset === "hybrid-rust"
      ? "/ghost-agent"
      : undefined;

  files.push({
    path: ".gitattributes",
    content: "* text=auto eol=lf\n",
    description: "Enforce consistent LF line endings across Windows/Linux/macOS CI",
  });
  files.push({
    path: "bunfig.toml",
    content: renderBunfigToml(isNext),
    description: "Bun v1.4.5+ native formatter configuration",
  });
  files.push({
    path: ".github/dependabot.yml",
    content: renderDependabotYml({ includeNpm: true, cargoDir }),
    description: "Grouped weekly Dependabot updates (Actions, npm, Cargo)",
  });
  files.push({
    path: ".github/workflows/ci.yml",
    content: renderCiWorkflow({
      branch: config.branch,
      crossOs: isBunPkg,
      hasTests: isBunPkg,
      isNextjs: isNext,
    }),
    description: "Bun CI workflow (format, typecheck, test, build)",
  });
  files.push({
    path: ".github/workflows/pr-check.yml",
    content: renderPrCheckWorkflow(config.branch),
    description: "Pull Request Conventional Commit title & SemVer gate",
  });
  files.push({
    path: ".github/workflows/release.yml",
    content: renderReleaseWorkflow({
      branch: config.branch,
      packageName: config.projectName,
      scope: config.publish.registryScope,
      publishNpm: isBunPkg,
      publishGhPackages: isBunPkg,
      makeLatest: preset !== "hybrid-rust",
      tagTrigger: preset === "hybrid-rust" ? "web-v*" : undefined,
    }),
    description: "Automated release workflow (npm, GitHub Packages, tags, GitHub Releases)",
  });

  if (preset === "bun-pkg" || preset === "all") {
    const binName = config.projectName.replace(/^@[^/]+\//, "");
    files.push({
      path: ".github/workflows/build-binary.yml",
      content: renderBinaryWorkflow({
        branch: config.branch,
        binaryName: binName,
        entrypoint: "./src/cli.ts",
      }),
      description: "Cross-OS standalone Bun binary + SHA-256 release uploader",
    });
  }

  return files;
}
