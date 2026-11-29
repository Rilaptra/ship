import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  extractChangelogSection,
  parseEnvExample,
  prependChangelogEntry,
  resolveShipConfig,
  syncReadmeVersionBadge,
  syncVersionFiles,
  writeReleaseNotesFile,
  writeSha256File,
} from "../src/index.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "rship-core-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

describe("changelog, release notes, version sync, env parser & SHA-256", () => {
  test("prepends Keep a Changelog entries, extracts sections, and writes concise release notes", () => {
    const dir = createTempDir();
    prependChangelogEntry(
      "CHANGELOG.md",
      "## [1.0.0] - 2026-11-28\n\n### ✨ Added\n- Initial release",
      dir,
    );
    prependChangelogEntry(
      "CHANGELOG.md",
      "## [1.1.0] - 2026-11-29\n\n### ✨ Added\n- SemVer analyzer",
      dir,
    );

    const raw = readFileSync(join(dir, "CHANGELOG.md"), "utf-8");
    expect(raw.indexOf("## [1.1.0]")).toBeLessThan(raw.indexOf("## [1.0.0]"));
    expect(extractChangelogSection(raw, "1.1.0")).toContain("SemVer analyzer");

    const notesPath = writeReleaseNotesFile(
      ".rship/release-notes.md",
      "### Highlights\n- Smart SemVer",
      dir,
    );
    expect(readFileSync(notesPath, "utf-8")).toContain("Smart SemVer");
  });

  test("syncs package.json + Cargo.toml versions into version.ts and README badge", () => {
    const dir = createTempDir();
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", version: "5.1.0" }));
    writeFileSync(join(dir, "Cargo.toml"), '[package]\nname = "agent"\nversion = "3.2.0"\n');
    writeFileSync(
      join(dir, "README.md"),
      "![Version](https://img.shields.io/badge/Version-5.0.0-blue)\n",
    );
    writeFileSync(
      join(dir, "ship.config.json"),
      JSON.stringify({
        targets: [
          {
            id: "web",
            name: "Web",
            kind: "package.json",
            manifestPath: "package.json",
            paths: ["src/"],
            tagTemplate: "web-v{{version}}",
          },
          {
            id: "agent",
            name: "Agent",
            kind: "cargo",
            manifestPath: "Cargo.toml",
            paths: ["agent/"],
            tagTemplate: "agent-v{{version}}",
          },
        ],
        versionSync: {
          file: "src/version.ts",
          eol: "lf",
          exports: [
            { constName: "APP_VERSION", targetId: "web" },
            { constName: "AGENT_VERSION", targetId: "agent" },
          ],
        },
      }),
    );

    const cfg = resolveShipConfig(dir);
    const res = syncVersionFiles(cfg, dir);
    expect(res.versions).toEqual({ web: "5.1.0", agent: "3.2.0" });
    const ts = readFileSync(join(dir, "src/version.ts"), "utf-8");
    expect(ts).toContain('export const APP_VERSION = "5.1.0";');
    expect(ts).toContain('export const AGENT_VERSION = "3.2.0";');

    expect(syncReadmeVersionBadge(cfg, "5.1.0", dir)).toBe(true);
    expect(readFileSync(join(dir, "README.md"), "utf-8")).toContain("Version-5.1.0-blue");
  });

  test("parses .env.example categories, descriptions, defaults & optional flags", () => {
    const groups = parseEnvExample(
      [
        "## Auth",
        "# Secret key for JWT",
        "JWT_SECRET=",
        "",
        "## Telemetry",
        "LOG_LEVEL=info # optional logging verbosity",
      ].join("\n"),
    );

    expect(groups).toHaveLength(2);
    expect(groups[0]?.category).toBe("Auth");
    expect(groups[0]?.items[0]).toMatchObject({ key: "JWT_SECRET", required: true });
    expect(groups[1]?.items[0]).toMatchObject({
      key: "LOG_LEVEL",
      default: "info",
      required: false,
    });
  });

  test("generates standard .sha256 digest via Bun.SHA256", () => {
    const dir = createTempDir();
    const binPath = join(dir, "app.bin");
    writeFileSync(binPath, "hello-binary");
    const res = writeSha256File(binPath);
    expect(res.sha256).toHaveLength(64);
    expect(readFileSync(res.checksumPath, "utf-8")).toBe(`${res.sha256}  app.bin\n`);
  });
});
