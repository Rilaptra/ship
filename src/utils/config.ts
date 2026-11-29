import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import type {
  ReleaseTargetConfig,
  ResolvedShipConfig,
  ShipConfig,
  UserPreferences,
} from "../types.js";
import { detectDefaultBranch, detectRepoUrl } from "./shell.js";

export const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash";

function getUserPrefsPath(): string {
  const base =
    process.env.XDG_CONFIG_HOME ||
    (process.platform === "win32" && process.env.APPDATA
      ? process.env.APPDATA
      : join(homedir(), ".config"));
  return join(base, "rship", "prefs.json");
}

export function loadUserPrefs(): UserPreferences {
  const p = getUserPrefsPath();
  if (!existsSync(p)) return {};
  try {
    return JSON.parse(readFileSync(p, "utf-8")) as UserPreferences;
  } catch {
    return {};
  }
}

export function saveUserPrefs(next: UserPreferences): void {
  const p = getUserPrefsPath();
  try {
    mkdirSync(dirname(p), { recursive: true });
    const merged = { ...loadUserPrefs(), ...next };
    writeFileSync(p, `${JSON.stringify(merged, null, 2)}\n`);
  } catch {
    // Ignore read-only home dirs (CI containers)
  }
}

export function readRawShipConfig(cwd = process.cwd()): ShipConfig {
  const configPath = join(cwd, "ship.config.json");
  if (existsSync(configPath)) {
    try {
      return JSON.parse(readFileSync(configPath, "utf-8")) as ShipConfig;
    } catch {
      return {};
    }
  }
  const pkgPath = join(cwd, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf-8")) as { rship?: ShipConfig };
      if (pkg.rship && typeof pkg.rship === "object") return pkg.rship;
    } catch {
      return {};
    }
  }
  return {};
}

function autoDetectTargets(cwd: string): ReleaseTargetConfig[] {
  const targets: ReleaseTargetConfig[] = [];
  const pkgPath = join(cwd, "package.json");
  const rootCargo = join(cwd, "Cargo.toml");

  if (existsSync(pkgPath)) {
    let pkgName = basename(cwd);
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf-8")) as { name?: string };
      if (pkg.name) pkgName = pkg.name;
    } catch {
      // Use folder name fallback
    }
    targets.push({
      id: "main",
      name: pkgName,
      kind: "package.json",
      manifestPath: "package.json",
      paths: ["src/", "package.json", "bin/"],
      tagTemplate: "v{{version}}",
      makeLatest: true,
      createTag: true,
    });
  } else if (existsSync(rootCargo)) {
    targets.push({
      id: "rust",
      name: basename(cwd),
      kind: "cargo",
      manifestPath: "Cargo.toml",
      paths: ["src/", "Cargo.toml"],
      tagTemplate: "v{{version}}",
      makeLatest: true,
      createTag: true,
    });
  }

  return targets;
}

export function resolveShipConfig(cwd = process.cwd()): ResolvedShipConfig {
  const raw = readRawShipConfig(cwd);
  const prefs = loadUserPrefs();

  let pkgName = basename(cwd);
  let pkgScope: string | undefined;
  let binName: string | undefined;
  const pkgPath = join(cwd, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf-8")) as {
        name?: string;
        bin?: string | Record<string, string>;
      };
      if (pkg.name) {
        pkgName = pkg.name;
        if (pkg.name.startsWith("@") && pkg.name.includes("/")) {
          pkgScope = pkg.name.split("/")[0];
        }
      }
      if (typeof pkg.bin === "string") {
        binName = pkgName.replace(/^@[^/]+\//, "");
      } else if (pkg.bin && typeof pkg.bin === "object") {
        binName = Object.keys(pkg.bin)[0];
      }
    } catch {
      // Fallback to directory name
    }
  }

  const targets = raw.targets && raw.targets.length > 0 ? raw.targets : autoDetectTargets(cwd);
  const detectedBinaries =
    raw.binaries && raw.binaries.length > 0
      ? raw.binaries
      : binName && existsSync(join(cwd, "src", "cli.ts"))
        ? [
            {
              kind: "bun" as const,
              entrypoint: "./src/cli.ts",
              outfile: `dist/${binName}`,
              bytecode: false,
            },
          ]
        : [];

  return {
    projectName: raw.projectName ?? pkgName,
    branch: raw.branch ?? detectDefaultBranch(cwd),
    repoUrl: raw.repoUrl ?? detectRepoUrl(cwd),
    changelogPath: raw.changelogPath ?? "CHANGELOG.md",
    releaseNotesPath: raw.releaseNotesPath ?? ".rship/release-notes.md",
    readmePath: raw.readmePath ?? "README.md",
    readmeBadgePattern: raw.readmeBadgePattern ?? "Version-\\d+\\.\\d+\\.\\d+(?:-[a-z0-9.]+)?-blue",
    readmeBadgeTemplate: raw.readmeBadgeTemplate ?? "Version-{{version}}-blue",
    ai: {
      defaultModel: raw.ai?.defaultModel ?? prefs.defaultModel ?? DEFAULT_GEMINI_MODEL,
      allowReadmePatch: raw.ai?.allowReadmePatch ?? true,
    },
    verify: {
      build: raw.verify?.build ?? false,
      test: raw.verify?.test ?? existsSync(join(cwd, "tests")),
      rust: raw.verify?.rust ?? false,
      buildScript: raw.verify?.buildScript ?? "build",
    },
    targets,
    versionSync: raw.versionSync,
    binaries: detectedBinaries,
    publish: {
      npm: raw.publish?.npm ?? false,
      githubPackages: raw.publish?.githubPackages ?? false,
      githubRelease: raw.publish?.githubRelease ?? false,
      registryScope: raw.publish?.registryScope ?? pkgScope,
    },
    notify: raw.notify ?? { enabled: false, appName: `${pkgName} Release` },
    envSchema: raw.envSchema,
  };
}
