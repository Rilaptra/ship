import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { EnvVarSchemaGroup, EnvVarSchemaItem } from "../types.js";
import { resolveShipConfig } from "../utils/config.js";
import { c, createLogger, write } from "../utils/logger.js";
import { execAsyncCmd } from "../utils/shell.js";
import { tuiTextPrompt } from "../utils/tui.js";

export function parseEnvExample(content: string): EnvVarSchemaGroup[] {
  const groups: EnvVarSchemaGroup[] = [];
  let current: EnvVarSchemaGroup = { category: "⚙️ Environment Variables", items: [] };
  let pendingDesc = "";

  for (const rawLine of content.replace(/\r/g, "").split("\n")) {
    const line = rawLine.trim();
    if (!line) {
      pendingDesc = "";
      continue;
    }
    if (line.startsWith("#")) {
      const comment = line.replace(/^#+\s*/, "").trim();
      if (/^[-=]{2,}/.test(comment) || /^##/.test(line) || /^\[.+\]$/.test(comment)) {
        const title = comment.replace(/^[-=\s]+|[-=\s]+$/g, "").replace(/^\[|\]$/g, "");
        if (title) {
          if (current.items.length > 0) groups.push(current);
          current = { category: title, items: [] };
          pendingDesc = "";
        }
      } else if (comment) {
        pendingDesc = pendingDesc ? `${pendingDesc} — ${comment}` : comment;
      }
      continue;
    }

    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Z0-9_]+$/.test(key)) continue;
    let val = line.slice(eq + 1).trim();
    let inlineComment = "";
    const hashIdx = val.indexOf(" #");
    if (hashIdx >= 0) {
      inlineComment = val.slice(hashIdx + 2).trim();
      val = val.slice(0, hashIdx).trim();
    }
    val = val.replace(/^["']|["']$/g, "");
    const desc = inlineComment || pendingDesc || `Value for ${key}`;
    const optional = /\boptional\b/i.test(desc);
    const item: EnvVarSchemaItem = {
      key,
      desc,
      required: !optional && !val,
      ...(val ? { default: val } : {}),
    };
    current.items.push(item);
    pendingDesc = "";
  }

  if (current.items.length > 0) groups.push(current);
  return groups;
}

export interface SetupOptions {
  cwd?: string;
  testMode?: boolean;
  skipInstall?: boolean;
  skipDev?: boolean;
  envExamplePath?: string;
}

export async function runSetup(options: SetupOptions = {}): Promise<{
  ok: boolean;
  envFile: string | null;
  writtenKeys: string[];
}> {
  const cwd = options.cwd ?? process.cwd();
  const log = createLogger("SETUP");
  const config = resolveShipConfig(cwd);
  const bunBin = Bun.which("bun") ?? process.execPath;

  log.info(options.testMode ? "Starting setup (test mode)..." : "Starting project setup...");

  if (!options.skipInstall) {
    if (options.testMode) {
      log.cmd("Mock: bun install");
      log.success("Dependencies installed (mock)");
    } else if (existsSync(join(cwd, "package.json"))) {
      const res = await execAsyncCmd([bunBin, "install"], { cwd, inherit: true, log });
      if (!res.ok) throw new Error("bun install failed");
      log.success("Dependencies installed.");
    }
  }

  let groups: EnvVarSchemaGroup[] = config.envSchema ?? [];
  if (groups.length === 0) {
    const examplePath = join(cwd, options.envExamplePath ?? ".env.example");
    if (existsSync(examplePath)) {
      groups = parseEnvExample(readFileSync(examplePath, "utf-8"));
    }
  }

  if (groups.length === 0) {
    log.info("No envSchema in config and no .env.example found — skipping env wizard.");
    return { ok: true, envFile: null, writtenKeys: [] };
  }

  let targetFile = options.testMode ? ".env.local.testing" : ".env.local";
  if (!options.testMode && existsSync(join(cwd, ".env.local"))) {
    log.warn(".env.local already exists — writing to .env.local.new to avoid overwriting.");
    targetFile = ".env.local.new";
  }

  const responses: Record<string, string> = {};
  const lines: string[] = [];

  for (const group of groups) {
    write(`\n${c.bold(`--- ${group.category} ---`)}\n`);
    for (const item of group.items) {
      if (item.sameAs && responses[item.sameAs]) {
        responses[item.key] = responses[item.sameAs];
        lines.push(`${item.key}="${responses[item.key]}"`);
        continue;
      }

      let val = "";
      if (options.testMode) {
        val = item.default ?? `MOCK_${item.key}`;
      } else {
        while (true) {
          val = (
            await tuiTextPrompt({
              title: `${item.key} (${item.desc})${item.default ? ` [${item.default}]` : ""}:`,
              placeholder: item.default ? `default: ${item.default}` : undefined,
              validate: item.required
                ? (v) => Boolean(v.trim()) || "Value is required!"
                : undefined,
            })
          ).trim();
          if (!val && item.default) val = item.default;
          if (val || !item.required) break;
        }
      }
      responses[item.key] = val;
      lines.push(`${item.key}="${val}"`);
    }
  }

  writeFileSync(join(cwd, targetFile), `${lines.join("\n")}\n`);
  log.success(`Environment file written to ${targetFile}`);

  if (!options.testMode && !options.skipDev && existsSync(join(cwd, "package.json"))) {
    log.info("Setup complete. Run `bun dev` whenever you are ready.");
  }

  return { ok: true, envFile: targetFile, writtenKeys: Object.keys(responses) };
}
