import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

import type { BinaryArtifact, BinaryBuildConfig } from "../types.js";
import { createLogger, type ScopedLogger } from "../utils/logger.js";
import { execAsyncCmd } from "../utils/shell.js";

export function writeSha256File(filePath: string): { sha256: string; checksumPath: string } {
  const bytes = new Uint8Array(readFileSync(filePath));
  const sha256 = Bun.SHA256.hash(bytes, "hex");
  const checksumPath = `${filePath}.sha256`;
  writeFileSync(checksumPath, `${sha256}  ${basename(filePath)}\n`);
  return { sha256, checksumPath };
}

export async function buildBinaryArtifact(
  cfg: BinaryBuildConfig,
  cwd = process.cwd(),
  log: ScopedLogger = createLogger("BINARY"),
): Promise<BinaryArtifact> {
  const outAbs = resolve(cwd, cfg.outfile);
  mkdirSync(dirname(outAbs), { recursive: true });

  if (cfg.kind === "bun") {
    const bunBin = Bun.which("bun") ?? process.execPath;
    const entry = cfg.entrypoint ?? "./src/cli.ts";
    const cmd = [bunBin, "build", "--compile", entry, "--outfile", outAbs];
    if (cfg.bytecode) cmd.push("--bytecode");
    if (cfg.target) cmd.push("--target", cfg.target);
    const res = await execAsyncCmd(cmd, { cwd, inherit: true, log });
    if (!res.ok) {
      throw new Error(`Bun binary compile failed (exit ${res.code})`);
    }
  } else {
    const cargoBin = Bun.which("cargo");
    if (!cargoBin) throw new Error("cargo executable not found in PATH");
    const jobs = String(cfg.jobs ?? 2);
    const cmd = [cargoBin, "build", "--release", "-j", jobs];
    if (cfg.manifestPath) cmd.push("--manifest-path", resolve(cwd, cfg.manifestPath));
    const res = await execAsyncCmd(cmd, { cwd, inherit: true, log });
    if (!res.ok) {
      throw new Error(`Cargo release build failed (exit ${res.code})`);
    }
  }

  const actualPath = existsSync(outAbs)
    ? outAbs
    : process.platform === "win32" && existsSync(`${outAbs}.exe`)
      ? `${outAbs}.exe`
      : outAbs;
  if (!existsSync(actualPath)) {
    throw new Error(`Compiled binary not found at ${actualPath}`);
  }

  const { sha256, checksumPath } = writeSha256File(actualPath);
  const sizeBytes = statSync(actualPath).size;
  log.success(
    `Built ${basename(actualPath)} (${(sizeBytes / (1024 * 1024)).toFixed(2)} MB) · sha256:${sha256.slice(0, 12)}`,
  );

  return {
    path: actualPath,
    checksumPath,
    sha256,
    sizeBytes,
    kind: cfg.kind,
  };
}
