import { existsSync } from "node:fs";
import { join } from "node:path";

import { buildSkeleton, parseDiagnostics } from "@rilaptra/patch";

import type { VerifyOptions, VerifyResult, VerifyStageResult } from "../types.js";
import { resolveShipConfig } from "../utils/config.js";
import { c, createLogger, write } from "../utils/logger.js";
import { copyToClipboard, execAsyncCmd } from "../utils/shell.js";

function sec(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

export async function runVerification(options: VerifyOptions = {}): Promise<VerifyResult> {
  const cwd = options.cwd ?? process.cwd();
  const quiet = Boolean(options.json);
  const config = resolveShipConfig(cwd);
  const bunBin = Bun.which("bun") ?? process.execPath;
  const stages: VerifyStageResult[] = [];
  let failedAt: string | null = null;
  let diagOutput = "";

  // Stage 1: Bun Fmt Autofix
  {
    const fmtArgs = options.staged ? [bunBin, "fmt", "--staged"] : [bunBin, "fmt"];
    if (!quiet) {
      write(
        `${c.cyan(`  ▶ Bun Fmt${options.staged ? " (--staged)" : ""} (format & organize imports)`)}\n`,
      );
    }
    const start = Date.now();
    const res = await execAsyncCmd(fmtArgs, { cwd, silent: true });
    const durationMs = Date.now() - start;
    const plain = Bun.stripANSI(res.output);
    const fixed = plain.match(/Formatted (\d+) files?/)?.[1] ?? "0";
    const unchanged = plain.match(/(\d+) unchanged/)?.[1] ?? "0";

    if (!quiet) {
      if (fixed !== "0") {
        write(
          `${c.cyan(`    ℹ ${fixed} file(s) auto-formatted (${unchanged} unchanged, ${sec(durationMs)})`)}\n`,
        );
      } else {
        write(`${c.green(`    ✓ Already formatted (${sec(durationMs)})`)}\n`);
      }
    }
    stages.push({ name: "fmt", ok: res.ok, durationMs, output: plain });
  }

  // Stage 2: Bun Fmt Check (Gate)
  if (!options.staged) {
    if (!quiet) write(`${c.cyan("  ▶ Bun Fmt Check (gate: 0 unformatted)")}\n`);
    const start = Date.now();
    const res = await execAsyncCmd([bunBin, "fmt", "--check"], {
      cwd,
      inherit: !quiet,
      silent: true,
    });
    const durationMs = Date.now() - start;
    if (!quiet) {
      write(
        res.ok
          ? `${c.green(`    ✓ Format check passed (${sec(durationMs)})`)}\n`
          : `${c.red(`    ✗ Format check failed (${sec(durationMs)})`)}\n`,
      );
    }
    stages.push({ name: "fmt:check", ok: res.ok, durationMs });
    if (!res.ok) failedAt = "fmt:check";
  }

  // Stage 3: TypeScript Check (Gate, when tsconfig.json exists)
  if (!failedAt && existsSync(join(cwd, "tsconfig.json"))) {
    if (!quiet) write(`${c.cyan("  ▶ TypeScript Check (bun check)")}\n`);
    const start = Date.now();
    const captureNeeded = quiet || Boolean(options.skeleton);
    const res = await execAsyncCmd([bunBin, "check"], {
      cwd,
      inherit: !captureNeeded,
      silent: true,
    });
    const durationMs = Date.now() - start;
    if (captureNeeded && !quiet && res.output) {
      write(`${res.output}\n`);
    }
    if (!quiet) {
      write(
        res.ok
          ? `${c.green(`    ✓ TypeScript passed (${sec(durationMs)})`)}\n`
          : `${c.red(`    ✗ TypeScript failed (${sec(durationMs)})`)}\n`,
      );
    }
    stages.push({ name: "typecheck", ok: res.ok, durationMs, output: res.output });
    if (!res.ok) {
      failedAt = "typecheck";
      diagOutput += `\n${res.output}`;
    }
  }

  // Stage 4: Unit Tests (optional)
  if (!failedAt && (options.test ?? config.verify.test)) {
    if (!quiet) write(`${c.cyan("  ▶ Tests (bun test --parallel)")}\n`);
    const start = Date.now();
    const captureNeeded = quiet || Boolean(options.skeleton);
    const res = await execAsyncCmd([bunBin, "test", "--parallel"], {
      cwd,
      inherit: !captureNeeded,
      silent: true,
    });
    const durationMs = Date.now() - start;
    if (captureNeeded && !quiet && res.output) write(`${res.output}\n`);
    if (!quiet) {
      write(
        res.ok
          ? `${c.green(`    ✓ Tests passed (${sec(durationMs)})`)}\n`
          : `${c.red(`    ✗ Tests failed (${sec(durationMs)})`)}\n`,
      );
    }
    stages.push({ name: "test", ok: res.ok, durationMs, output: res.output });
    if (!res.ok) {
      failedAt = "test";
      diagOutput += `\n${res.output}`;
    }
  }

  // Stage 5: Production Build (optional)
  if (!failedAt && (options.build ?? config.verify.build)) {
    const script = config.verify.buildScript;
    if (!quiet) write(`${c.cyan(`  ▶ Production Build (bun run ${script})`)}\n`);
    const start = Date.now();
    const res = await execAsyncCmd([bunBin, "run", script], {
      cwd,
      inherit: !quiet,
      silent: true,
    });
    const durationMs = Date.now() - start;
    if (!quiet) {
      write(
        res.ok
          ? `${c.green(`    ✓ Build succeeded (${sec(durationMs)})`)}\n`
          : `${c.red(`    ✗ Build failed (${sec(durationMs)})`)}\n`,
      );
    }
    stages.push({ name: "build", ok: res.ok, durationMs });
    if (!res.ok) failedAt = "build";
  }

  // Stage 6: Rust Cargo Test (optional)
  if (!failedAt && (options.rust ?? config.verify.rust)) {
    const cargoTarget = config.targets.find((t) => t.kind === "cargo");
    const cargoBin = Bun.which("cargo");
    if (cargoTarget && cargoBin) {
      if (!quiet)
        write(
          `${c.cyan(`  ▶ Rust Tests (cargo test --manifest-path ${cargoTarget.manifestPath})`)}\n`,
        );
      const start = Date.now();
      const res = await execAsyncCmd(
        [cargoBin, "test", "--manifest-path", cargoTarget.manifestPath],
        { cwd, inherit: !quiet, silent: true },
      );
      const durationMs = Date.now() - start;
      if (!quiet) {
        write(
          res.ok
            ? `${c.green(`    ✓ Cargo tests passed (${sec(durationMs)})`)}\n`
            : `${c.red(`    ✗ Cargo tests failed (${sec(durationMs)})`)}\n`,
        );
      }
      stages.push({ name: "rust:test", ok: res.ok, durationMs });
      if (!res.ok) failedAt = "rust:test";
    }
  }

  let recoverySkeleton: string | undefined;
  if (failedAt && options.skeleton && diagOutput.trim()) {
    const diags = parseDiagnostics(diagOutput);
    if (diags.length > 0) {
      const skel = buildSkeleton(diags, 3, cwd);
      if (skel.blocks > 0) {
        recoverySkeleton = skel.skeleton;
        if (!quiet) {
          const log = createLogger("VERIFY");
          log.info(`Generated rpatch skeleton (${skel.blocks} block(s)) for AI recovery.`);
          if (options.copySkeleton) {
            const copied = copyToClipboard(skel.skeleton);
            if (copied.ok) log.success("Copied recovery skeleton to clipboard.");
          } else {
            write(`\n${skel.skeleton}\n`);
          }
        }
      }
    }
  }

  return {
    ok: failedAt === null,
    failedAt,
    stages,
    ...(recoverySkeleton ? { recoverySkeleton } : {}),
  };
}
