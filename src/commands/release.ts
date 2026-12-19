import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import {
  applyPatches,
  createBackupArchive,
  detectFormat,
  type FilePatch,
  parseSearchReplace,
  parseUnified,
  preprocessMarkdownInput,
} from "@rilaptra/patch";

import {
  buildLocalReleasePlan,
  fetchAvailableGeminiModels,
  generateAiReleasePlan,
  getGeminiApiKey,
} from "../ai/gemini.js";
import { buildBinaryArtifact } from "../core/binary.js";
import {
  extractChangelogSection,
  prependChangelogEntry,
  writeReleaseNotesFile,
} from "../core/changelog.js";
import { analyzeDiffForSemver, filterDiffByPaths } from "../core/semver.js";
import {
  readTargetVersion,
  syncReadmeVersionBadge,
  syncVersionFiles,
  writeTargetVersion,
} from "../core/sync.js";
import { runVerification } from "../core/verify.js";
import type {
  AiReleasePlan,
  BinaryArtifact,
  ReleaseFlags,
  ResolvedShipConfig,
  TargetVersionPlan,
} from "../types.js";
import { resolveShipConfig, saveUserPrefs } from "../utils/config.js";
import { c, createLogger, printStep, Spinner, write } from "../utils/logger.js";
import {
  execAsyncCmd,
  getLatestTag,
  getRecentCommits,
  getWorkingDiff,
  gitRun,
  gitSync,
  hasGitCommits,
  hasGitRemote,
  smartPushBranch,
  smartPushTag,
} from "../utils/shell.js";
import { tuiConfirm, tuiNotify, tuiSelect } from "../utils/tui.js";

export interface ReleaseOutcome {
  ok: boolean;
  dryRun: boolean;
  targets: TargetVersionPlan[];
  commitMessage: string;
  changelog: string;
  releaseNotes: string;
  releaseNotesFile?: string;
  tags: Array<{ tag: string; makeLatest: boolean }>;
  binaries: BinaryArtifact[];
  published: { npm: boolean; githubPackages: boolean; githubRelease: boolean };
  error?: string;
}

function renderTag(template: string, version: string): string {
  return template.replace(/\{\{version\}\}/g, version);
}

function applyReadmePatchBlocks(
  blocksText: string,
  readmePath: string,
  cwd: string,
  log: ReturnType<typeof createLogger>,
): void {
  const prepared = preprocessMarkdownInput(blocksText);
  const format = detectFormat(prepared);
  if (format !== "search-replace" && format !== "unified") return;
  const lines = prepared.split("\n");
  const parsed = format === "search-replace" ? parseSearchReplace(lines) : parseUnified(lines);
  for (const err of parsed.errors) log.warn(`readmeBlocks: ${err}`);
  const expected = readmePath.replace(/\\/g, "/").toLowerCase();
  const allowed = parsed.patches.filter((p) => p.path.toLowerCase() === expected);
  if (allowed.length === 0) return;

  const results = applyPatches(allowed, { write: true, approved: null, baseDir: cwd });
  for (const r of results) {
    if (r.status === "changed") {
      log.success(`${readmePath} updated by AI (${r.ops.length} block(s)).`);
    } else if (r.status === "error") {
      log.warn(`Skipped README AI block (${r.error}) — release continues.`);
    }
  }
}

async function restoreReleaseBackup(archivePath: string, cwd: string): Promise<void> {
  const baseAbs = resolve(cwd);
  const bytes = await Bun.file(archivePath).bytes();
  const files = await new Bun.Archive(bytes).files();
  for (const [relPath, entry] of files) {
    if (relPath === ".rpatch-manifest.json") continue;
    const abs = resolve(baseAbs, relPath);
    const rel = relative(baseAbs, abs);
    if (
      !rel ||
      rel === ".." ||
      rel.startsWith("../") ||
      rel.startsWith("..\\") ||
      isAbsolute(rel)
    ) {
      continue;
    }
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, new Uint8Array(await entry.arrayBuffer()));
  }
}

async function createReleaseBackup(
  config: ResolvedShipConfig,
  cwd: string,
): Promise<string | null> {
  const paths = new Set<string>([config.changelogPath, config.readmePath]);
  for (const t of config.targets) paths.add(t.manifestPath);
  if (config.versionSync) paths.add(config.versionSync.file);

  const fakePatches: FilePatch[] = [...paths]
    .filter((p) => existsSync(join(cwd, p)))
    .map((p) => ({
      path: p,
      format: "search-replace",
      ops: [{ kind: "replace", search: [], replace: [] }],
    }));

  if (fakePatches.length === 0) return null;
  const archivePath = join(tmpdir(), `rship-backup-${Date.now()}.tar.gz`);
  const res = await createBackupArchive(fakePatches, cwd, archivePath);
  return res?.path ?? null;
}

async function publishToNpm(cwd: string, log: ReturnType<typeof createLogger>): Promise<boolean> {
  const npmBin = Bun.which("npm");
  if (!npmBin) {
    log.warn("npm CLI not found in PATH — skipping npm publish.");
    return false;
  }
  const res = await execAsyncCmd([npmBin, "publish", "--access", "public"], {
    cwd,
    inherit: true,
    log,
  });
  if (!res.ok) throw new Error("npm publish failed");
  return true;
}

async function publishToGithubPackages(
  scope: string | undefined,
  cwd: string,
  log: ReturnType<typeof createLogger>,
): Promise<boolean> {
  const npmBin = Bun.which("npm");
  if (!npmBin) {
    log.warn("npm CLI not found in PATH — skipping GitHub Packages publish.");
    return false;
  }
  const args = [npmBin, "publish", "--registry=https://npm.pkg.github.com"];
  if (scope) log.info(`Publishing ${scope} package to GitHub Packages...`);
  const res = await execAsyncCmd(args, { cwd, inherit: true, log });
  if (!res.ok) throw new Error("GitHub Packages publish failed");
  return true;
}

async function publishGithubRelease(params: {
  tag: string;
  title: string;
  notesFile: string;
  makeLatest: boolean;
  artifacts: BinaryArtifact[];
  cwd: string;
  log: ReturnType<typeof createLogger>;
}): Promise<boolean> {
  const ghBin = Bun.which("gh");
  if (!ghBin) {
    params.log.warn("gh CLI not found in PATH — skipping GitHub Release creation.");
    return false;
  }
  const args = [
    ghBin,
    "release",
    "create",
    params.tag,
    "--title",
    params.title,
    "--notes-file",
    params.notesFile,
    params.makeLatest ? "--latest" : "--latest=false",
    ...params.artifacts.flatMap((a) => [a.path, a.checksumPath]),
  ];
  const res = await execAsyncCmd(args, { cwd: params.cwd, silent: true });
  if (!res.ok) throw new Error(`gh release create failed: ${res.stderr || res.stdout}`);
  params.log.success(
    `GitHub Release published: ${params.tag} (${params.makeLatest ? "latest" : "non-latest"})`,
  );
  return true;
}

export async function runRelease(flags: ReleaseFlags): Promise<ReleaseOutcome> {
  const cwd = flags.cwd;
  const quiet = flags.json;
  const log = createLogger("RELEASE", quiet);
  const spinner = new Spinner(quiet);
  const config = resolveShipConfig(cwd);
  const interactive =
    !flags.yes && !flags.agent && !quiet && Boolean(process.stdin.isTTY && process.stdout.isTTY);

  if (!quiet) {
    write(
      `\n${c.cyanBold(`🚀 ${config.projectName.toUpperCase()} — rship SemVer Release Pipeline`)}\n`,
    );
  }

  let backupArchive: string | null = null;
  let committed = false;

  try {
    // Step 1: Git pre-flight & change detection
    printStep(1, 7, "Detect Changes & SemVer Signals", quiet);
    const isInitialCommit = !hasGitCommits(cwd);
    const hasOrigin = hasGitRemote("origin", cwd);
    let skipPush = flags.noPush;

    if (!flags.dryRun && !skipPush && !hasOrigin) {
      if (interactive) {
        const localOnly = await tuiConfirm(
          'No git remote "origin" configured yet — commit & tag locally without pushing?',
          true,
        );
        if (!localOnly) {
          throw new Error(
            'Git remote "origin" not found. Run `git remote add origin <repo-url>` first, or pass --no-push.',
          );
        }
        skipPush = true;
      } else {
        throw new Error(
          'Git remote "origin" not found. Add remote or pass --no-push for local-only release.',
        );
      }
    }

    if (!flags.dryRun && !skipPush && hasOrigin && !isInitialCommit) {
      const fetchRes = gitSync(["fetch", "origin"], cwd);
      if (fetchRes.ok) {
        const st = gitSync(["status", "-uno"], cwd);
        if (st.stdout.includes("Your branch is behind")) {
          log.warn("Local branch is behind origin — rebasing...");
          gitRun(["pull", "--rebase", "origin", config.branch], cwd);
        }
      }
    }

    const diff = getWorkingDiff(cwd);
    const latestTag = isInitialCommit ? undefined : getLatestTag(cwd);
    const recentCommits = isInitialCommit ? [] : getRecentCommits(cwd, latestTag);
    const overallAnalysis = analyzeDiffForSemver(diff, recentCommits);

    const targetContexts = config.targets.map((target) => {
      const currentVersion = readTargetVersion(target, cwd);
      const targetDiff = filterDiffByPaths(diff, target.paths);
      const analysis = analyzeDiffForSemver(targetDiff, recentCommits);
      const changed = targetDiff.length > 0 || (config.targets.length === 1 && diff.length > 0);
      return { target, currentVersion, changed, analysis };
    });

    if (targetContexts.every((t) => !t.changed)) {
      const msg = "No working-tree changes detected for any configured target.";
      if (!quiet) log.warn(msg);
      return {
        ok: false,
        dryRun: flags.dryRun,
        targets: [],
        commitMessage: "",
        changelog: "",
        releaseNotes: "",
        tags: [],
        binaries: [],
        published: { npm: false, githubPackages: false, githubRelease: false },
        error: msg,
      };
    }

    for (const tc of targetContexts) {
      log.info(
        `${tc.target.name} (${tc.currentVersion}): ${tc.changed ? tc.analysis.summary : "unchanged"}`,
      );
    }

    // Step 2: Code verification
    printStep(2, 7, "Code Verification", quiet);
    if (!flags.noVerify) {
      const ver = await runVerification({
        cwd,
        build: flags.build || config.verify.build,
        test: flags.test || config.verify.test,
        rust: flags.rustBuild || config.verify.rust,
        json: quiet,
      });
      if (!ver.ok) throw new Error(`Verification failed at stage "${ver.failedAt}"`);
    } else {
      log.warn("Verification skipped (--no-verify).");
    }

    // Step 3: AI SemVer analysis & release notes generation
    printStep(3, 7, "SemVer Decision, Changelog & Release Notes", quiet);
    let model = flags.model ?? config.ai.defaultModel;
    const apiKey = flags.noAi ? undefined : getGeminiApiKey();

    if (apiKey && interactive && !flags.model) {
      spinner.start("Fetching available Gemini models...");
      try {
        const models = await fetchAvailableGeminiModels(apiKey);
        spinner.stop(true, `Found ${models.length} Gemini model(s).`);
        if (models.length > 0) {
          const keep = models.includes(model)
            ? await tuiConfirm(`Continue with Gemini model "${model}"?`, true)
            : false;
          if (!keep) {
            const picked = await tuiSelect(
              "Select Gemini model:",
              models.map((m) => ({
                label: m === model ? `${m} (current)` : m,
                value: m,
              })),
            );
            if (picked) {
              model = picked;
              saveUserPrefs({ defaultModel: model });
              log.success(`Saved default model preference: ${model}`);
            }
          }
        }
      } catch (err) {
        spinner.stop(
          false,
          `Could not list models (${err instanceof Error ? err.message : String(err)})`,
        );
      }
    }

    let aiPlan: AiReleasePlan;
    if (isInitialCommit && !flags.bumpOverride) {
      const initialTargets: AiReleasePlan["targets"] = {};
      for (const tc of targetContexts) {
        initialTargets[tc.target.id] = {
          version: tc.currentVersion,
          bump: "none",
          reason: "Initial repository release (keeping current manifest version)",
        };
      }
      const primaryVer = targetContexts[0]?.currentVersion ?? "1.0.0";
      const existingChangelog = existsSync(join(cwd, config.changelogPath))
        ? await Bun.file(join(cwd, config.changelogPath)).text()
        : "";
      const existingSection = extractChangelogSection(existingChangelog, primaryVer);
      aiPlan = {
        targets: initialTargets,
        commitMessage: `chore: initial release v${primaryVer}`,
        changelog: existingSection
          ? `## [${primaryVer}] - ${new Date().toISOString().split("T")[0]}\n\n${existingSection}`
          : buildLocalReleasePlan({
              projectName: config.projectName,
              targets: targetContexts,
              overallAnalysis,
            }).changelog,
        releaseNotes:
          existingSection ??
          `### ${config.projectName} v${primaryVer}\n\n- Initial release of ${config.projectName}.`,
        readmeBlocks: "",
        source: "local-semver",
      };
    } else if (apiKey && !flags.bumpOverride) {
      spinner.start(`Analyzing SemVer & generating notes with ${model}...`);
      try {
        aiPlan = await generateAiReleasePlan({
          apiKey,
          model,
          projectName: config.projectName,
          targets: targetContexts,
          allowReadmePatch: config.ai.allowReadmePatch,
          diff,
        });
        spinner.stop(true, `AI SemVer plan ready (${model})`);
      } catch (err) {
        spinner.stop(
          false,
          `AI failed: ${err instanceof Error ? err.message : String(err)} — falling back to local SemVer analyzer`,
        );
        aiPlan = buildLocalReleasePlan({
          projectName: config.projectName,
          targets: targetContexts,
          overallAnalysis,
          bumpOverride: flags.bumpOverride,
        });
      }
    } else {
      aiPlan = buildLocalReleasePlan({
        projectName: config.projectName,
        targets: targetContexts,
        overallAnalysis,
        bumpOverride: flags.bumpOverride,
      });
    }

    const plannedTargets: TargetVersionPlan[] = targetContexts.map((tc) => {
      const entry = aiPlan.targets[tc.target.id] ?? {
        version: tc.currentVersion,
        bump: "none" as const,
        reason: "unchanged",
      };
      const makeLatest = flags.latest ?? tc.target.makeLatest ?? true;
      const tag =
        tc.changed && tc.target.createTag !== false
          ? renderTag(tc.target.tagTemplate, entry.version)
          : undefined;
      return {
        id: tc.target.id,
        name: tc.target.name,
        oldVersion: tc.currentVersion,
        newVersion: entry.version,
        bump: entry.bump,
        reason: entry.reason,
        changed: tc.changed,
        tag,
        makeLatest,
      };
    });

    if (!quiet) {
      for (const pt of plannedTargets) {
        const arrow = pt.changed
          ? `${pt.oldVersion} -> ${c.greenBold(pt.newVersion)} (${pt.bump.toUpperCase()})`
          : `${pt.oldVersion} (unchanged)`;
        write(`  • ${c.bold(pt.name)}: ${arrow}\n`);
        if (pt.changed) write(`    ${c.gray(pt.reason)}\n`);
      }
      write(`  • ${c.bold("Commit:")} ${aiPlan.commitMessage}\n`);
    }

    if (flags.dryRun) {
      return {
        ok: true,
        dryRun: true,
        targets: plannedTargets,
        commitMessage: aiPlan.commitMessage,
        changelog: aiPlan.changelog,
        releaseNotes: aiPlan.releaseNotes,
        tags: plannedTargets
          .filter((t) => t.tag)
          .map((t) => ({ tag: t.tag!, makeLatest: t.makeLatest })),
        binaries: [],
        published: { npm: false, githubPackages: false, githubRelease: false },
      };
    }

    if (interactive) {
      const ok = await tuiConfirm("Apply version bumps, changelog, commit, and tags?", true);
      if (!ok) {
        log.warn("Release cancelled by user.");
        return {
          ok: false,
          dryRun: false,
          targets: plannedTargets,
          commitMessage: aiPlan.commitMessage,
          changelog: aiPlan.changelog,
          releaseNotes: aiPlan.releaseNotes,
          tags: [],
          binaries: [],
          published: { npm: false, githubPackages: false, githubRelease: false },
          error: "Cancelled by user",
        };
      }
    }

    // Step 4: Backup & Write Version Manifests, Changelog, Release Notes, README
    printStep(4, 7, "Write Versions, Changelog & Release Notes", quiet);
    backupArchive = await createReleaseBackup(config, cwd);

    const versionMap: Record<string, string> = {};
    for (const pt of plannedTargets) {
      versionMap[pt.id] = pt.newVersion;
      if (pt.changed) {
        const targetCfg = config.targets.find((t) => t.id === pt.id)!;
        writeTargetVersion(targetCfg, pt.newVersion, cwd);
      }
    }

    syncVersionFiles(config, cwd, versionMap, log);
    const primaryVerForLog = plannedTargets[0]?.newVersion;
    const currentChangelogText = existsSync(join(cwd, config.changelogPath))
      ? await Bun.file(join(cwd, config.changelogPath)).text()
      : "";
    const alreadyHasSection =
      Boolean(primaryVerForLog) &&
      Boolean(extractChangelogSection(currentChangelogText, primaryVerForLog!));
    if (!alreadyHasSection) {
      prependChangelogEntry(config.changelogPath, aiPlan.changelog, cwd);
    }
    const releaseNotesFile = writeReleaseNotesFile(
      config.releaseNotesPath,
      aiPlan.releaseNotes,
      cwd,
    );

    const primaryTarget = plannedTargets[0];
    if (primaryTarget) {
      syncReadmeVersionBadge(config, primaryTarget.newVersion, cwd);
    }
    if (aiPlan.readmeBlocks && config.ai.allowReadmePatch) {
      applyReadmePatchBlocks(aiPlan.readmeBlocks, config.readmePath, cwd, log);
    }

    // Format only release-managed files so git commit & prepublishOnly stay clean
    const bunBin = Bun.which("bun") ?? process.execPath;
    const filesToFormat = [
      config.changelogPath,
      config.readmePath,
      ...config.targets.map((t) => t.manifestPath),
      ...(config.versionSync ? [config.versionSync.file] : []),
    ].filter((p) => existsSync(join(cwd, p)));
    if (filesToFormat.length > 0) {
      await execAsyncCmd([bunBin, "fmt", ...filesToFormat], { cwd, silent: true });
    }

    // Step 5: Optional Binary Compilation + SHA-256 Checksums
    printStep(5, 7, "Build Binaries & SHA-256 Checksums", quiet);
    const binaries: BinaryArtifact[] = [];
    const binConfigs = [
      ...config.binaries,
      ...config.targets
        .filter((t) => t.binary && (flags.rustBuild || t.binary.kind === "bun"))
        .map((t) => t.binary!),
    ];
    if (binConfigs.length > 0 && (flags.build || flags.rustBuild || flags.ghRelease)) {
      for (const binCfg of binConfigs) {
        binaries.push(await buildBinaryArtifact(binCfg, cwd, log));
      }
    } else {
      log.info("No binaries requested for this run.");
    }

    // Step 6: Git Commit & Tag
    printStep(6, 7, "Git Commit & Tags", quiet);
    gitRun(["add", "-u"], cwd);
    const filesToStage = [
      config.changelogPath,
      config.readmePath,
      releaseNotesFile,
      ...config.targets.map((t) => t.manifestPath),
      ...(config.versionSync ? [config.versionSync.file] : []),
    ].filter((p) => existsSync(resolve(cwd, p)));
    if (filesToStage.length > 0) {
      gitRun(["add", "--", ...filesToStage], cwd);
    }
    gitRun(["commit", "-m", aiPlan.commitMessage], cwd);
    committed = true;

    const createdTags: Array<{ tag: string; makeLatest: boolean; title: string }> = [];
    for (const pt of plannedTargets) {
      if (!pt.tag) continue;
      const existing = gitSync(["tag", "-l", pt.tag], cwd).stdout;
      if (existing) gitRun(["tag", "-d", pt.tag], cwd);
      gitRun(["tag", "-a", pt.tag, "-m", `${pt.name} ${pt.tag}`], cwd);
      createdTags.push({ tag: pt.tag, makeLatest: pt.makeLatest, title: `${pt.name} ${pt.tag}` });
    }
    log.success(`Committed & created ${createdTags.length} tag(s).`);

    // Step 7: Push & Publish
    printStep(7, 7, "Push & Publish", quiet);
    const published = { npm: false, githubPackages: false, githubRelease: false };
    if (!skipPush) {
      spinner.start(`Pushing ${config.branch} and ${createdTags.length} tag(s)...`);
      await smartPushBranch(config.branch, cwd);
      for (const t of createdTags) await smartPushTag(t.tag, cwd);
      spinner.stop(true, "Pushed branch and tags to origin.");
    } else {
      log.info("Push skipped (local-only mode).");
    }

    if ((flags.npm || config.publish.npm) && !skipPush) {
      published.npm = await publishToNpm(cwd, log);
    }
    if ((flags.ghPackages || config.publish.githubPackages) && !skipPush) {
      published.githubPackages = await publishToGithubPackages(
        config.publish.registryScope,
        cwd,
        log,
      );
    }
    if ((flags.ghRelease || config.publish.githubRelease) && !skipPush) {
      for (const t of createdTags) {
        const ok = await publishGithubRelease({
          tag: t.tag,
          title: t.title,
          notesFile: releaseNotesFile,
          makeLatest: t.makeLatest,
          artifacts: binaries,
          cwd,
          log,
        });
        if (ok) published.githubRelease = true;
      }
    }

    if (backupArchive && existsSync(backupArchive)) {
      rmSync(backupArchive, { force: true });
    }

    if (flags.notify || config.notify.enabled) {
      const verSummary = plannedTargets
        .filter((t) => t.changed)
        .map((t) => `${t.name} v${t.newVersion}`)
        .join(" · ");
      await tuiNotify({
        title: `🚀 ${config.projectName} Released`,
        message: verSummary || aiPlan.commitMessage,
        appName: config.notify.appName ?? `${config.projectName} Release`,
        icon: config.notify.icon,
        launchUrl: config.notify.launchUrl ?? config.repoUrl,
      });
    }

    return {
      ok: true,
      dryRun: false,
      targets: plannedTargets,
      commitMessage: aiPlan.commitMessage,
      changelog: aiPlan.changelog,
      releaseNotes: aiPlan.releaseNotes,
      releaseNotesFile,
      tags: createdTags.map(({ tag, makeLatest }) => ({ tag, makeLatest })),
      binaries,
      published,
    };
  } catch (err) {
    spinner.stop(false, "Release step failed.");
    const msg = err instanceof Error ? err.message : String(err);
    if (!quiet) log.error(`Release pipeline failed: ${msg}`);
    if (!committed && backupArchive && existsSync(backupArchive)) {
      log.warn("Restoring pre-release backup archive...");
      await restoreReleaseBackup(backupArchive, cwd);
      rmSync(backupArchive, { force: true });
    } else if (committed && backupArchive && existsSync(backupArchive)) {
      rmSync(backupArchive, { force: true });
      if (!quiet) {
        log.info(
          "Commit & tag were already created locally — fix remote/publish and push manually.",
        );
      }
    }
    if (flags.notify || config.notify.enabled) {
      await tuiNotify({
        title: `🔥 ${config.projectName} Release Failed`,
        message: msg,
        appName: config.notify.appName ?? "rship",
        isError: true,
      });
    }
    return {
      ok: false,
      dryRun: flags.dryRun,
      targets: [],
      commitMessage: "",
      changelog: "",
      releaseNotes: "",
      tags: [],
      binaries: [],
      published: { npm: false, githubPackages: false, githubRelease: false },
      error: msg,
    };
  }
}
