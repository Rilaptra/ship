import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "rship-cli-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

describe("rship CLI end-to-end", () => {
  const cliPath = join(process.cwd(), "src", "cli.ts");

  test("prints help and runs binary --checksum in JSON mode", () => {
    const help = Bun.spawnSync(["bun", cliPath, "--help"], { stdout: "pipe", stderr: "pipe" });
    expect(help.exitCode).toBe(0);
    expect(help.stdout.toString()).toContain("rship release");

    const dir = createTempDir();
    writeFileSync(join(dir, "demo.exe"), "binary-bytes");
    const ck = Bun.spawnSync(
      ["bun", cliPath, "binary", "--checksum=demo.exe", "--json", `--cwd=${dir}`],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(ck.exitCode).toBe(0);
    const report = JSON.parse(ck.stdout.toString()) as { ok: boolean; sha256: string };
    expect(report.ok).toBe(true);
    expect(report.sha256).toHaveLength(64);
  });

  test("runs release --dry-run --no-ai --no-verify --json and computes SemVer MINOR accurately", () => {
    const dir = createTempDir();
    const git = Bun.which("git");
    if (!git) return;

    Bun.spawnSync([git, "init"], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    Bun.spawnSync([git, "config", "user.email", "dev@example.com"], { cwd: dir });
    Bun.spawnSync([git, "config", "user.name", "Dev"], { cwd: dir });

    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "sample", version: "1.2.3" }, null, 2),
    );
    writeFileSync(join(dir, "src.ts"), "export const a = 1;\n");
    Bun.spawnSync([git, "add", "."], { cwd: dir });
    Bun.spawnSync([git, "commit", "-m", "chore: init"], { cwd: dir });

    // Add a new public exported function -> should trigger SemVer MINOR (1.3.0)
    writeFileSync(
      join(dir, "src.ts"),
      "export const a = 1;\nexport function newFeature() { return 2; }\n",
    );
    writeFileSync(
      join(dir, "ship.config.json"),
      JSON.stringify({
        targets: [
          {
            id: "main",
            name: "sample",
            kind: "package.json",
            manifestPath: "package.json",
            paths: ["src.ts"],
            tagTemplate: "v{{version}}",
          },
        ],
      }),
    );

    const proc = Bun.spawnSync(
      ["bun", cliPath, "release", "--dry-run", "--no-ai", "--no-verify", "--json", `--cwd=${dir}`],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(proc.exitCode).toBe(0);
    const out = JSON.parse(proc.stdout.toString()) as {
      ok: boolean;
      targets: Array<{ oldVersion: string; newVersion: string; bump: string; tag: string }>;
      changelog: string;
      releaseNotes: string;
    };
    expect(out.ok).toBe(true);
    expect(out.targets[0]).toMatchObject({
      oldVersion: "1.2.3",
      newVersion: "1.3.0",
      bump: "minor",
      tag: "v1.3.0",
    });
    expect(out.changelog).toContain("## [1.3.0]");
    expect(out.releaseNotes).toContain("v1.3.0");
  });
});
