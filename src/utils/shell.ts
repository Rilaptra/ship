import { createLogger, type ScopedLogger } from "./logger.js";

export interface ExecResult {
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
  output: string;
}

export function execSyncCmd(
  cmd: string[],
  opts: {
    cwd?: string;
    env?: Record<string, string | undefined>;
    silent?: boolean;
    log?: ScopedLogger;
  } = {},
): ExecResult {
  if (!opts.silent) (opts.log ?? createLogger("SHELL")).cmd(cmd.join(" "));
  const proc = Bun.spawnSync(cmd, {
    cwd: opts.cwd ?? process.cwd(),
    env: opts.env ? { ...process.env, ...opts.env } : process.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = proc.stdout.toString().trim();
  const stderr = proc.stderr.toString().trim();
  return {
    ok: proc.exitCode === 0,
    code: proc.exitCode,
    stdout,
    stderr,
    output: [stdout, stderr].filter(Boolean).join("\n"),
  };
}

export async function execAsyncCmd(
  cmd: string[],
  opts: {
    cwd?: string;
    env?: Record<string, string | undefined>;
    inherit?: boolean;
    silent?: boolean;
    log?: ScopedLogger;
  } = {},
): Promise<ExecResult> {
  if (!opts.silent) (opts.log ?? createLogger("SHELL")).cmd(cmd.join(" "));
  const proc = Bun.spawn(cmd, {
    cwd: opts.cwd ?? process.cwd(),
    env: opts.env ? { ...process.env, ...opts.env } : process.env,
    stdout: opts.inherit ? "inherit" : "pipe",
    stderr: opts.inherit ? "inherit" : "pipe",
  });
  const code = await proc.exited;
  const stdout =
    opts.inherit || !proc.stdout ? "" : (await new Response(proc.stdout).text()).trim();
  const stderr =
    opts.inherit || !proc.stderr ? "" : (await new Response(proc.stderr).text()).trim();
  return {
    ok: code === 0,
    code,
    stdout,
    stderr,
    output: [stdout, stderr].filter(Boolean).join("\n"),
  };
}

export function requireGit(): string {
  const git = Bun.which("git");
  if (!git) throw new Error("git executable not found in PATH");
  return git;
}

export function gitSync(args: string[], cwd = process.cwd()): ExecResult {
  return execSyncCmd([requireGit(), ...args], { cwd, silent: true });
}

export function gitRun(args: string[], cwd = process.cwd()): string {
  const res = gitSync(args, cwd);
  if (!res.ok) {
    throw new Error(
      `git ${args.join(" ")} failed: ${res.stderr || res.stdout || `exit ${res.code}`}`,
    );
  }
  return res.stdout;
}

export function hasGitCommits(cwd = process.cwd()): boolean {
  return gitSync(["rev-parse", "--verify", "HEAD"], cwd).ok;
}

export function hasGitRemote(remote = "origin", cwd = process.cwd()): boolean {
  return gitSync(["remote", "get-url", remote], cwd).ok;
}

export function getLatestTag(cwd = process.cwd()): string | undefined {
  const res = gitSync(["describe", "--tags", "--abbrev=0"], cwd);
  return res.ok && res.stdout ? res.stdout : undefined;
}

export function detectCurrentBranch(cwd = process.cwd()): string {
  const res = gitSync(["rev-parse", "--abbrev-ref", "HEAD"], cwd);
  return res.ok && res.stdout && res.stdout !== "HEAD" ? res.stdout : "main";
}

export function detectDefaultBranch(cwd = process.cwd()): string {
  const sym = gitSync(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], cwd);
  if (sym.ok && sym.stdout.includes("/")) {
    return sym.stdout.split("/").pop() ?? "main";
  }
  return "main";
}

export function detectRepoUrl(cwd = process.cwd()): string | undefined {
  const res = gitSync(["remote", "get-url", "origin"], cwd);
  if (!res.ok || !res.stdout) return undefined;
  const raw = res.stdout.trim();
  if (raw.startsWith("git@github.com:")) {
    return `https://github.com/${raw.slice(15).replace(/\.git$/, "")}`;
  }
  if (raw.startsWith("https://") || raw.startsWith("http://")) {
    return raw.replace(/\.git$/, "");
  }
  return undefined;
}

export function getWorkingDiff(cwd = process.cwd()): string {
  const tracked = gitSync(["diff", "HEAD"], cwd);
  const trackedText = tracked.ok ? tracked.stdout : gitSync(["diff"], cwd).stdout;

  const untracked = gitSync(["ls-files", "--others", "--exclude-standard"], cwd);
  const extra: string[] = [];
  if (untracked.ok && untracked.stdout) {
    for (const file of untracked.stdout.split("\n").filter(Boolean)) {
      extra.push(
        `diff --git a/${file} b/${file}\nnew file mode 100644\n--- /dev/null\n+++ b/${file}`,
      );
    }
  }
  return [trackedText, ...extra].filter(Boolean).join("\n");
}

export function getRecentCommits(cwd = process.cwd(), baseRef?: string): string[] {
  const range = baseRef ? `${baseRef}..HEAD` : "-n 15";
  const args = baseRef
    ? ["log", "--pretty=format:%s", range]
    : ["log", "-n", "15", "--pretty=format:%s"];
  const res = gitSync(args, cwd);
  if (!res.ok || !res.stdout) return [];
  return res.stdout
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

export async function smartPushBranch(branch: string, cwd = process.cwd()): Promise<void> {
  const git = requireGit();
  const localBranchExists = gitSync(["rev-parse", "--verify", `refs/heads/${branch}`], cwd).ok;
  const refspec = localBranchExists ? branch : `HEAD:${branch}`;
  const push = await execAsyncCmd([git, "push", "-u", "origin", refspec], { cwd, silent: true });
  if (push.ok) return;
  if (push.stderr.includes("fetch first") || push.stderr.includes("non-fast-forward")) {
    const pull = await execAsyncCmd([git, "pull", "--rebase", "origin", branch], {
      cwd,
      silent: true,
    });
    if (!pull.ok) throw new Error(`git pull --rebase failed: ${pull.stderr || pull.stdout}`);
    const retry = await execAsyncCmd([git, "push", "-u", "origin", refspec], {
      cwd,
      silent: true,
    });
    if (!retry.ok) throw new Error(`git push retry failed: ${retry.stderr || retry.stdout}`);
    return;
  }
  throw new Error(push.stderr || push.stdout || "git push failed");
}

export async function smartPushTag(tag: string, cwd = process.cwd()): Promise<void> {
  const git = requireGit();
  const push = await execAsyncCmd([git, "push", "origin", tag], { cwd, silent: true });
  if (push.ok) return;
  if (push.stderr.includes("already exists")) {
    const force = await execAsyncCmd([git, "push", "--force", "origin", tag], {
      cwd,
      silent: true,
    });
    if (!force.ok) throw new Error(`git push --force tag failed: ${force.stderr}`);
    return;
  }
  throw new Error(push.stderr || push.stdout || `git push tag ${tag} failed`);
}

export function copyToClipboard(text: string): { ok: boolean; error?: string } {
  const input = new TextEncoder().encode(text);
  if (process.platform === "win32") {
    const ps = Bun.which("pwsh") ?? Bun.which("powershell");
    if (!ps) return { ok: false, error: "PowerShell not found in PATH" };
    const cmd =
      "[Console]::InputEncoding = [System.Text.Encoding]::UTF8; Set-Clipboard ([Console]::In.ReadToEnd())";
    const proc = Bun.spawnSync([ps, "-NoProfile", "-NonInteractive", "-Command", cmd], {
      stdin: input,
      stdout: "pipe",
      stderr: "pipe",
    });
    return proc.exitCode === 0
      ? { ok: true }
      : { ok: false, error: proc.stderr.toString().trim() || "Clipboard write failed" };
  }

  const candidates: string[][] =
    process.platform === "darwin"
      ? [["pbcopy"]]
      : [
          ["wl-copy"],
          ["xclip", "-selection", "clipboard", "-i"],
          ["xsel", "--clipboard", "--input"],
        ];
  for (const args of candidates) {
    const bin = Bun.which(args[0]);
    if (!bin) continue;
    const proc = Bun.spawnSync([bin, ...args.slice(1)], {
      stdin: input,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (proc.exitCode === 0) return { ok: true };
  }
  return { ok: false, error: "No clipboard utility found in PATH" };
}
