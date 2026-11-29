import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { generatePresetTemplates } from "../templates/workflows.js";
import type { InitPreset, ShipConfig } from "../types.js";
import { resolveShipConfig } from "../utils/config.js";
import { createLogger } from "../utils/logger.js";
import { tuiMultiSelect, tuiSelect } from "../utils/tui.js";

export interface InitOptions {
  cwd?: string;
  preset?: InitPreset;
  force?: boolean;
  yes?: boolean;
  json?: boolean;
}

export interface InitResult {
  ok: boolean;
  preset: InitPreset;
  written: string[];
  skipped: string[];
}

export async function runInit(options: InitOptions = {}): Promise<InitResult> {
  const cwd = options.cwd ?? process.cwd();
  const log = createLogger("INIT", Boolean(options.json));
  const config = resolveShipConfig(cwd);

  let preset: InitPreset | undefined = options.preset;
  if (!preset && !options.yes && process.stdin.isTTY && process.stdout.isTTY) {
    const chosen = await tuiSelect<InitPreset>("Select CI/CD project preset:", [
      {
        label: "📦 Bun Package / CLI (cross-OS CI, npm + GitHub Packages, binaries)",
        value: "bun-pkg",
      },
      { label: "🌐 Next.js Web App (Bun CI, Tailwind fmt, PR gate, releases)", value: "nextjs" },
      {
        label: "🦀 Hybrid Web + Rust Agent (multi-target tags, Cargo dependabot)",
        value: "hybrid-rust",
      },
      { label: "🚀 Full Suite (all workflows + binaries + Dependabot)", value: "all" },
    ]);
    if (!chosen) return { ok: false, preset: "bun-pkg", written: [], skipped: [] };
    preset = chosen;
  }
  const activePreset: InitPreset = preset ?? "bun-pkg";

  const templates = generatePresetTemplates(activePreset, config);
  const starterConfig: ShipConfig = {
    projectName: config.projectName,
    branch: config.branch,
    changelogPath: config.changelogPath,
    releaseNotesPath: config.releaseNotesPath,
    targets: config.targets,
    ...(config.binaries.length > 0 ? { binaries: config.binaries } : {}),
    publish: {
      npm: activePreset === "bun-pkg" || activePreset === "all",
      githubPackages: activePreset === "bun-pkg" || activePreset === "all",
      githubRelease: true,
    },
  };
  templates.unshift({
    path: "ship.config.json",
    content: `${JSON.stringify(starterConfig, null, 2)}\n`,
    description: "rship project configuration (targets, SemVer, publish, sync)",
  });

  let selectedPaths = templates.map((t) => t.path);
  if (!options.yes && process.stdin.isTTY && process.stdout.isTTY) {
    const picked = await tuiMultiSelect(
      "Choose files to scaffold:",
      templates.map((t) => ({
        label: t.path,
        value: t.path,
        desc: t.description,
        selected: true,
      })),
    );
    if (!picked || picked.length === 0) {
      log.warn("Init cancelled.");
      return { ok: false, preset: activePreset, written: [], skipped: [] };
    }
    selectedPaths = picked;
  }

  const written: string[] = [];
  const skipped: string[] = [];

  for (const tpl of templates) {
    if (!selectedPaths.includes(tpl.path)) continue;
    const abs = join(cwd, tpl.path);
    if (existsSync(abs) && !options.force) {
      skipped.push(tpl.path);
      log.warn(`Skipped existing file: ${tpl.path} (pass --force to overwrite)`);
      continue;
    }
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, tpl.content);
    written.push(tpl.path);
    log.success(`Created ${tpl.path}`);
  }

  return { ok: true, preset: activePreset, written, skipped };
}
