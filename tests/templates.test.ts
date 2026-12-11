import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { generatePresetTemplates, resolveShipConfig, runInit } from "../src/index.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "rship-tpl-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

describe("CI/CD templates & rship init", () => {
  test("generates bun-pkg preset including npm, GitHub Packages, Dependabot & binaries", () => {
    const dir = createTempDir();
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "@rilaptra/demo", version: "1.0.0" }),
    );
    const cfg = resolveShipConfig(dir);
    const files = generatePresetTemplates("bun-pkg", cfg);

    const paths = files.map((f) => f.path);
    expect(paths).toContain("bunfig.toml");
    expect(paths).toContain(".github/dependabot.yml");
    expect(paths).toContain(".github/workflows/ci.yml");
    expect(paths).toContain(".github/workflows/pr-check.yml");
    expect(paths).toContain(".github/workflows/release.yml");
    expect(paths).toContain(".github/workflows/build-binary.yml");

    const releaseYml = files.find((f) => f.path === ".github/workflows/release.yml")!.content;
    expect(releaseYml).toContain("npm publish --access public --provenance");
    expect(releaseYml).toContain("https://npm.pkg.github.com");
    expect(releaseYml).toContain("--latest");
    expect(releaseYml).toContain("tag_exists=true");
    expect(releaseYml).toContain("release_exists=true");
    expect(releaseYml).toContain("id: npm_state");
    expect(releaseYml).toContain('npm view "@rilaptra/demo@${{ steps.version.outputs.version }}"');
    expect(releaseYml).toContain("if: steps.npm_state.outputs.published != 'true'");
    expect(releaseYml).toContain("if: steps.version.outputs.tag_exists == 'false'");
    expect(releaseYml).toContain("if: steps.version.outputs.release_exists == 'false'");
    expect(releaseYml).not.toContain("steps.version.outputs.exists");
  });

  test("runInit scaffolds files non-interactively and skips existing without --force", async () => {
    const dir = createTempDir();
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "web-app", version: "1.0.0" }));
    const first = await runInit({ cwd: dir, preset: "nextjs", yes: true, json: true });
    expect(first.ok).toBe(true);
    expect(existsSync(join(dir, "ship.config.json"))).toBe(true);
    expect(readFileSync(join(dir, "bunfig.toml"), "utf-8")).toContain("sortTailwindcss = true");
  });
});
