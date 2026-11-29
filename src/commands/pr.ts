import { generatePrPlan, getGeminiApiKey } from "../ai/gemini.js";
import { analyzeDiffForSemver } from "../core/semver.js";
import type { AiPrPlan } from "../types.js";
import { resolveShipConfig } from "../utils/config.js";
import { c, createLogger, Spinner, write } from "../utils/logger.js";
import {
  detectCurrentBranch,
  execAsyncCmd,
  getRecentCommits,
  gitSync,
  smartPushBranch,
} from "../utils/shell.js";
import { tuiConfirm } from "../utils/tui.js";

export interface PrOptions {
  cwd?: string;
  base?: string;
  draft?: boolean;
  dryRun?: boolean;
  yes?: boolean;
  noAi?: boolean;
  json?: boolean;
  model?: string;
}

export interface PrResult {
  ok: boolean;
  branch: string;
  baseBranch: string;
  plan: AiPrPlan;
  url?: string;
  error?: string;
}

export async function runPullRequest(options: PrOptions = {}): Promise<PrResult> {
  const cwd = options.cwd ?? process.cwd();
  const quiet = Boolean(options.json);
  const log = createLogger("PR", quiet);
  const config = resolveShipConfig(cwd);

  const branch = detectCurrentBranch(cwd);
  const baseBranch = options.base ?? config.branch;
  if (branch === baseBranch) {
    const msg = `Current branch (${branch}) is the same as base branch (${baseBranch}). Create a feature branch first.`;
    if (!quiet) log.error(msg);
    return {
      ok: false,
      branch,
      baseBranch,
      plan: { title: "", body: "", semverImpact: "none", labels: [], source: "local-semver" },
      error: msg,
    };
  }

  const diffRes = gitSync(["diff", `${baseBranch}...HEAD`], cwd);
  const diff =
    diffRes.ok && diffRes.stdout ? diffRes.stdout : gitSync(["diff", "HEAD"], cwd).stdout;
  const commits = getRecentCommits(cwd, baseBranch);
  const analysis = analyzeDiffForSemver(diff, commits);

  const apiKey = options.noAi ? undefined : getGeminiApiKey();
  const model = options.model ?? config.ai.defaultModel;
  const spinner = new Spinner(quiet);
  spinner.start(
    apiKey ? `Generating PR via ${model}...` : "Building PR from SemVer diff analysis...",
  );
  let plan: AiPrPlan;
  try {
    plan = await generatePrPlan({
      apiKey,
      model,
      projectName: config.projectName,
      branch,
      baseBranch,
      diff,
      analysis,
    });
    spinner.stop(true, `PR ready (${plan.semverImpact.toUpperCase()} impact · ${plan.source})`);
  } catch (err) {
    spinner.stop(
      false,
      `AI failed (${err instanceof Error ? err.message : String(err)}) — using local SemVer plan`,
    );
    plan = await generatePrPlan({
      model,
      projectName: config.projectName,
      branch,
      baseBranch,
      diff,
      analysis,
    });
  }

  if (!quiet) {
    write(`\n${c.bold("Title:")} ${plan.title}\n`);
    write(`${c.bold("Base :")} ${baseBranch} <- ${branch}\n`);
    write(`${c.bold("SemVer:")} ${plan.semverImpact.toUpperCase()}\n\n${plan.body}\n\n`);
  }

  if (options.dryRun) {
    return { ok: true, branch, baseBranch, plan };
  }

  const ghBin = Bun.which("gh");
  if (!ghBin) {
    const msg = "GitHub CLI (`gh`) not found in PATH — install `gh` or run with --dry-run.";
    if (!quiet) log.error(msg);
    return { ok: false, branch, baseBranch, plan, error: msg };
  }

  if (!options.yes && process.stdin.isTTY && process.stdout.isTTY) {
    const proceed = await tuiConfirm(
      `Push branch "${branch}" and open PR into "${baseBranch}"?`,
      true,
    );
    if (!proceed) {
      log.warn("PR creation cancelled.");
      return { ok: false, branch, baseBranch, plan, error: "Cancelled by user" };
    }
  }

  await smartPushBranch(branch, cwd);
  const args = [
    ghBin,
    "pr",
    "create",
    "--base",
    baseBranch,
    "--title",
    plan.title,
    "--body",
    plan.body,
  ];
  if (options.draft) args.push("--draft");
  const res = await execAsyncCmd(args, { cwd, silent: true });
  if (!res.ok) {
    if (!quiet) log.error(res.stderr || res.stdout || "gh pr create failed");
    return { ok: false, branch, baseBranch, plan, error: res.stderr || res.stdout };
  }
  if (!quiet) log.success(`Pull Request created: ${res.stdout}`);
  return { ok: true, branch, baseBranch, plan, url: res.stdout };
}
