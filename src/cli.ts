#!/usr/bin/env bun

import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { runInit } from "./commands/init.js";
import { runPullRequest } from "./commands/pr.js";
import { runRelease } from "./commands/release.js";
import { runSetup } from "./commands/setup.js";
import { buildBinaryArtifact, writeSha256File } from "./core/binary.js";
import { syncVersionFiles } from "./core/sync.js";
import { runVerification } from "./core/verify.js";
import type { InitPreset, ReleaseFlags, SemverLevel } from "./types.js";
import { resolveShipConfig } from "./utils/config.js";
import { c, createLogger, write } from "./utils/logger.js";
import { tuiSelect } from "./utils/tui.js";

function printHelp(): void {
  write(`
${c.bold("rship")} (@rilaptra/ship) — Bun-first DevOps, SemVer AI Release & CI/CD Toolkit

${c.bold("Usage:")}
  rship                          Launch interactive @rilaptra/tui command menu
  rship release [flags]          AI SemVer release (changelog, release notes, commit, tags, publish)
  rship verify [flags]           Code verification (bun fmt, bun check, --test, --build, --skeleton)
  rship pr [flags]               Generate AI Pull Request with SemVer impact via \`gh pr create\`
  rship sync [flags]             Sync versions from manifests to version.ts / configured outputs
  rship binary [flags]           Compile Bun/Cargo standalone binary + generate .sha256 checksum
  rship setup [flags]            Interactive .env wizard (from .env.example or ship.config.json)
  rship init [flags]             Scaffold ship.config.json, bunfig.toml, CI/CD & Dependabot

${c.bold("Common Flags:")}
  --cwd=DIR                      Target repository directory (default: cwd)
  --yes, -y                      Skip interactive prompts
  --agent                        Agent mode: headless + JSON stdout
  --json                         Print structured JSON output to stdout
  --dry-run                      Preview plan without modifying disk or pushing
  --help, -h                     Show this help message

${c.bold("Release Flags:")}
  --major | --minor | --patch    Override SemVer bump level manually
  --no-ai                        Use deterministic local SemVer analyzer (offline)
  --no-verify                    Skip verification stage
  --no-push                      Commit & tag locally without pushing
  --build / --test / --rust      Enable build / tests / Cargo release binary
  --npm / --gh-packages          Publish package to npmjs.org / GitHub Packages
  --gh-release                   Create GitHub Release with concise release notes + binaries
  --latest / --no-latest         Control GitHub Release Latest badge explicitly
  --model=NAME                   Override Gemini model for this run
  --notify                       Send native OS toast notification

${c.bold("Verify Flags:")}
  --staged                       Format staged files only (\`bun fmt --staged\`)
  --test / --build / --rust      Include bun test / production build / cargo test
  --skeleton [--copy]            Emit @rilaptra/patch skeleton on typecheck/test failures

${c.bold("Init & PR Flags:")}
  --preset=bun-pkg|nextjs|hybrid-rust|all   Workflow preset for \`rship init\`
  --force                                   Overwrite existing scaffold files
  --base=BRANCH / --draft                   PR target branch / draft mode
`);
}

function getFlagValue(argv: string[], prefix: string): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith(`${prefix}=`)) return argv[i].slice(prefix.length + 1);
    if (argv[i] === prefix && argv[i + 1] && !argv[i + 1].startsWith("-")) {
      return argv[i + 1];
    }
  }
  return undefined;
}

function hasFlag(argv: string[], ...names: string[]): boolean {
  return names.some((n) => argv.includes(n));
}

function writeJson(data: unknown): void {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  if (hasFlag(argv, "--help", "-h")) {
    printHelp();
    return;
  }

  const cwdArg = getFlagValue(argv, "--cwd");
  const cwd = cwdArg ? resolve(process.cwd(), cwdArg) : process.cwd();
  if (!existsSync(cwd)) {
    const log = createLogger("SHIP");
    log.error(`Target directory not found: ${cwd}`);
    process.exitCode = 1;
    return;
  }

  let cmd = argv.find((a) => !a.startsWith("-")) ?? "";
  const isAgent = hasFlag(argv, "--agent");
  const isJson = isAgent || hasFlag(argv, "--json");
  const isYes = isAgent || hasFlag(argv, "--yes", "-y");

  if (!cmd && !isJson && process.stdin.isTTY && process.stdout.isTTY) {
    const picked = await tuiSelect("🚀 rship — Choose a DevOps command:", [
      { label: "🚀 Release (AI SemVer, Changelog, Release Notes, Tag & Push)", value: "release" },
      { label: "🔍 Verify Code (bun fmt + bun check + optional test/build)", value: "verify" },
      { label: "🔀 Create Pull Request (AI Summary + SemVer Impact)", value: "pr" },
      { label: "🔄 Sync Versions (manifests -> version.ts)", value: "sync" },
      { label: "📦 Build Binary + SHA-256 Checksum", value: "binary" },
      { label: "⚙️  Setup Environment (.env.example wizard)", value: "setup" },
      { label: "🛠️  Init CI/CD Workflows & Dependabot", value: "init" },
      { label: "✖ Exit", value: "exit" },
    ]);
    if (!picked || picked === "exit") return;
    cmd = picked;
  }

  if (!cmd) {
    printHelp();
    return;
  }

  if (cmd === "verify") {
    if (!isJson) write(`\n${c.cyanBold("🔍 rship Code Verification")}\n\n`);
    const res = await runVerification({
      cwd,
      build: hasFlag(argv, "--build"),
      test: hasFlag(argv, "--test"),
      rust: hasFlag(argv, "--rust"),
      staged: hasFlag(argv, "--staged"),
      skeleton: hasFlag(argv, "--skeleton"),
      copySkeleton: hasFlag(argv, "--copy"),
      json: isJson,
    });
    if (isJson) writeJson(res);
    else {
      const log = createLogger("VERIFY");
      if (res.ok) log.success("All verification stages passed — ready to commit!");
      else log.error(`Verification failed at "${res.failedAt}".`);
    }
    process.exitCode = res.ok ? 0 : 1;
    return;
  }

  if (cmd === "sync") {
    const cfg = resolveShipConfig(cwd);
    const log = createLogger("SYNC", isJson);
    const res = syncVersionFiles(cfg, cwd, {}, log);
    if (isJson) writeJson({ ok: true, ...res });
    return;
  }

  if (cmd === "setup") {
    const res = await runSetup({
      cwd,
      testMode: hasFlag(argv, "--test"),
      skipInstall: hasFlag(argv, "--skip-install"),
      skipDev: hasFlag(argv, "--skip-dev"),
      envExamplePath: getFlagValue(argv, "--example"),
    });
    if (isJson) writeJson(res);
    return;
  }

  if (cmd === "init") {
    const preset = getFlagValue(argv, "--preset") as InitPreset | undefined;
    const res = await runInit({
      cwd,
      preset,
      force: hasFlag(argv, "--force"),
      yes: isYes,
      json: isJson,
    });
    if (isJson) writeJson(res);
    process.exitCode = res.ok ? 0 : 1;
    return;
  }

  if (cmd === "pr") {
    const res = await runPullRequest({
      cwd,
      base: getFlagValue(argv, "--base"),
      draft: hasFlag(argv, "--draft"),
      dryRun: hasFlag(argv, "--dry-run"),
      yes: isYes,
      noAi: hasFlag(argv, "--no-ai"),
      json: isJson,
      model: getFlagValue(argv, "--model"),
    });
    if (isJson) writeJson(res);
    process.exitCode = res.ok ? 0 : 1;
    return;
  }

  if (cmd === "binary") {
    const log = createLogger("BINARY", isJson);
    const checksumOnly = getFlagValue(argv, "--checksum");
    if (checksumOnly) {
      const targetAbs = resolve(cwd, checksumOnly);
      const res = writeSha256File(targetAbs);
      if (isJson) writeJson({ ok: true, file: targetAbs, ...res });
      else log.success(`SHA-256 written: ${res.checksumPath} (${res.sha256})`);
      return;
    }

    const cfg = resolveShipConfig(cwd);
    const entry = getFlagValue(argv, "--entry");
    const out = getFlagValue(argv, "--out");
    const list =
      entry && out
        ? [
            {
              kind: "bun" as const,
              entrypoint: entry,
              outfile: out,
              bytecode: hasFlag(argv, "--bytecode"),
              target: getFlagValue(argv, "--target"),
            },
          ]
        : [...cfg.binaries, ...cfg.targets.filter((t) => t.binary).map((t) => t.binary!)];

    if (list.length === 0) {
      const msg =
        "No binary targets configured. Pass --entry=./src/cli.ts --out=./dist/app or configure ship.config.json.";
      if (isJson) writeJson({ ok: false, error: msg });
      else log.error(msg);
      process.exitCode = 1;
      return;
    }

    const artifacts = [];
    for (const item of list) {
      artifacts.push(await buildBinaryArtifact(item, cwd, log));
    }
    if (isJson) writeJson({ ok: true, artifacts });
    return;
  }

  if (cmd === "release" || cmd === "tag") {
    const bumpOverride: Exclude<SemverLevel, "none"> | undefined = hasFlag(argv, "--major")
      ? "major"
      : hasFlag(argv, "--minor")
        ? "minor"
        : hasFlag(argv, "--patch")
          ? "patch"
          : undefined;

    const flags: ReleaseFlags = {
      cwd,
      yes: isYes,
      agent: isAgent,
      json: isJson,
      dryRun: hasFlag(argv, "--dry-run"),
      noAi: hasFlag(argv, "--no-ai"),
      noPush: hasFlag(argv, "--no-push"),
      noVerify: hasFlag(argv, "--no-verify"),
      build: hasFlag(argv, "--build"),
      test: hasFlag(argv, "--test"),
      rustBuild: hasFlag(argv, "--rust"),
      npm: hasFlag(argv, "--npm"),
      ghPackages: hasFlag(argv, "--gh-packages"),
      ghRelease: hasFlag(argv, "--gh-release") || cmd === "tag",
      latest: hasFlag(argv, "--latest") ? true : hasFlag(argv, "--no-latest") ? false : undefined,
      bumpOverride,
      model: getFlagValue(argv, "--model"),
      notify: hasFlag(argv, "--notify"),
    };

    const outcome = await runRelease(flags);
    if (isJson) writeJson(outcome);
    process.exitCode = outcome.ok ? 0 : 1;
    return;
  }

  const log = createLogger("SHIP", isJson);
  const msg = `Unknown command: ${cmd}. Run \`rship --help\` for usage.`;
  if (isJson) writeJson({ ok: false, error: msg });
  else log.error(msg);
  process.exitCode = 1;
}

if (import.meta.main) {
  await main();
}
