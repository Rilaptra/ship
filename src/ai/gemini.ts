import { buildFallbackChangelog, buildFallbackReleaseNotes } from "../core/changelog.js";
import { bumpSemver, classifyBumpBetween, parseSemver } from "../core/semver.js";
import type {
  AiPrPlan,
  AiReleasePlan,
  ReleaseTargetConfig,
  SemverAnalysis,
  SemverLevel,
} from "../types.js";

export function getGeminiApiKey(): string | undefined {
  return process.env.GEMINI_API_KEY || process.env.NEXT_PUBLIC_GEMINI_API_KEY;
}

export async function fetchAvailableGeminiModels(apiKey: string): Promise<string[]> {
  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models", {
    headers: { "x-goog-api-key": apiKey },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Gemini API HTTP ${res.status}`);
  const data = (await res.json()) as {
    models?: Array<{ name: string; supportedGenerationMethods?: string[] }>;
  };
  return (data.models ?? [])
    .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
    .map((m) => m.name.replace(/^models\//, ""));
}

export function buildSemverPromptContext(params: {
  projectName: string;
  targets: Array<{
    target: ReleaseTargetConfig;
    currentVersion: string;
    changed: boolean;
    analysis: SemverAnalysis;
  }>;
  allowReadmePatch: boolean;
  diff: string;
}): string {
  const cleanDiff =
    params.diff.length > 30000
      ? `${params.diff.substring(0, 30000)}\n... (diff truncated)`
      : params.diff;

  const targetContext = params.targets
    .map((t) => {
      const lines = [
        `- Target "${t.target.id}" (${t.target.name}) | current: ${t.currentVersion} | changed: ${t.changed}`,
        `  Static SemVer analysis: ${t.analysis.summary}`,
      ];
      if (t.analysis.breakingSignals.length > 0) {
        lines.push(
          `  Breaking signals: ${t.analysis.breakingSignals.map((s) => s.reason).join("; ")}`,
        );
      }
      if (t.analysis.minorSignals.length > 0) {
        lines.push(`  Minor signals: ${t.analysis.minorSignals.map((s) => s.reason).join("; ")}`);
      }
      return lines.join("\n");
    })
    .join("\n");

  const readmeRule = params.allowReadmePatch
    ? `7. OPTIONAL "readmeBlocks": ONLY if README.md needs updating for new/removed features, CLI flags, or architecture, emit SEARCH/REPLACE blocks targeting README.md ONLY:
   --- README.md
   <<<<<<< SEARCH
   (exact verbatim current lines)
   =======
   (replacement lines)
   >>>>>>> REPLACE
   NEVER edit the Version badge (synced automatically). Return "" if no README update is needed.`
    : `7. Set "readmeBlocks" to "".`;

  return `You are a Principal Release Engineer for "${params.projectName}".
Analyze the git diff and static SemVer evidence below, then decide precise Semantic Versions (MAJOR.MINOR.PATCH) and generate release artifacts.

## Strict Semantic Versioning 2.0.0 Rubric (DO NOT blindly bump patch!)
- MAJOR (a+1.0.0): Breaking changes to public APIs, removed/renamed exports, incompatible CLI flag or behavior changes, dropped runtime versions, breaking schema/config format changes, or explicit BREAKING CHANGE markers.
- MINOR (a.b+1.0): Backward-compatible new features, new CLI commands/flags, new exported functions/types/endpoints, new integrations or workflows.
- PATCH (a.b.c+1): Backward-compatible bug fixes, performance/memory optimizations, internal refactors without public API changes, CI/docs/dependency patch tweaks.
- NONE (keep current version): Target had NO changed files in its tracked paths.

## Targets & Static Evidence
${targetContext}

## Output Requirements
1. Decide each target's next version strictly following the SemVer rubric above and explain WHY in "reason".
2. "commitMessage": Expressive Conventional Commit (e.g. "feat(release): add SemVer analyzer", "fix(verify): handle Windows quoting", or "feat!: drop legacy config" for MAJOR).
3. "changelog": Detailed "Keep a Changelog" version block (starting with "## [x.y.z] - ${new Date().toISOString().split("T")[0]}", NO "# Changelog" title).
   - Group cleanly under emoji headings: "### 💥 Breaking Changes", "### ✨ Added", "### 🔧 Changed", "### 🐛 Fixed", "### ⚡ Performance", "### 🔒 Security" (include only relevant sections).
   - Write thorough, clear engineering review bullets mentioning impacted areas/modules and behavior.
   - Keep inline code references brief (symbol/flag names only) — NEVER dump raw diffs or multi-line code blocks.
4. "releaseNotes": SHORT, scannable GitHub Release highlights (distinct from changelog! Max 4-6 crisp bullets + breaking/upgrade callout if MAJOR). Do NOT copy-paste the full changelog verbatim.
${readmeRule}

Respond ONLY with a valid JSON object matching:
{
  "targets": {
    "<targetId>": { "version": "x.y.z", "bump": "major|minor|patch|none", "reason": "concise SemVer justification" }
  },
  "commitMessage": "conventional commit message",
  "changelog": "## [x.y.z] - YYYY-MM-DD\\n\\n### ✨ Added\\n- ...",
  "releaseNotes": "### Highlights\\n- ...",
  "readmeBlocks": ""
}

Git Diff:
${cleanDiff}`;
}

async function callGeminiJson(apiKey: string, model: string, prompt: string): Promise<string> {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json" },
      }),
      signal: AbortSignal.timeout(30_000),
    },
  );
  const data = (await res.json()) as {
    error?: { message?: string };
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  if (data.error) throw new Error(data.error.message || "Gemini API error");
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) throw new Error("Gemini did not return valid JSON");
  return match[0];
}

export function buildLocalReleasePlan(params: {
  projectName: string;
  targets: Array<{
    target: ReleaseTargetConfig;
    currentVersion: string;
    changed: boolean;
    analysis: SemverAnalysis;
  }>;
  overallAnalysis: SemverAnalysis;
  bumpOverride?: Exclude<SemverLevel, "none">;
}): AiReleasePlan {
  const targetPlans: AiReleasePlan["targets"] = {};
  let primaryVer = "0.0.0";
  let primaryBump: SemverLevel = "patch";

  for (const item of params.targets) {
    const bump: SemverLevel = !item.changed
      ? "none"
      : (params.bumpOverride ??
        (item.analysis.recommendedBump === "none" ? "patch" : item.analysis.recommendedBump));
    const nextVer = bumpSemver(item.currentVersion, bump);
    targetPlans[item.target.id] = {
      version: nextVer,
      bump,
      reason: item.changed ? item.analysis.summary : "No changes in target paths",
    };
    if (primaryVer === "0.0.0") {
      primaryVer = nextVer;
      primaryBump = bump;
    }
  }

  const prefix = primaryBump === "major" ? "feat!" : primaryBump === "minor" ? "feat" : "fix";
  const commitMessage = `${prefix}: release v${primaryVer} (${params.overallAnalysis.changedFiles.length} file(s) updated)`;

  return {
    targets: targetPlans,
    commitMessage,
    changelog: buildFallbackChangelog(primaryVer, params.overallAnalysis),
    releaseNotes: buildFallbackReleaseNotes(params.projectName, primaryVer, params.overallAnalysis),
    readmeBlocks: "",
    source: "local-semver",
  };
}

export async function generateAiReleasePlan(params: {
  apiKey: string;
  model: string;
  projectName: string;
  targets: Array<{
    target: ReleaseTargetConfig;
    currentVersion: string;
    changed: boolean;
    analysis: SemverAnalysis;
  }>;
  allowReadmePatch: boolean;
  diff: string;
}): Promise<AiReleasePlan> {
  const prompt = buildSemverPromptContext(params);
  const rawJson = await callGeminiJson(params.apiKey, params.model, prompt);
  const parsed = JSON.parse(rawJson) as {
    targets?: Record<string, { version?: string; bump?: SemverLevel; reason?: string }>;
    commitMessage?: string;
    changelog?: string;
    releaseNotes?: string;
    readmeBlocks?: string;
  };

  if (!parsed.commitMessage || !parsed.changelog) {
    throw new Error("AI response missing required fields (commitMessage/changelog)");
  }

  const normalizedTargets: AiReleasePlan["targets"] = {};
  for (const item of params.targets) {
    const aiEntry = parsed.targets?.[item.target.id];
    if (!item.changed) {
      normalizedTargets[item.target.id] = {
        version: item.currentVersion,
        bump: "none",
        reason: "Unchanged",
      };
      continue;
    }
    let nextVer =
      aiEntry?.version && parseSemver(aiEntry.version)
        ? aiEntry.version
        : bumpSemver(
            item.currentVersion,
            item.analysis.recommendedBump === "none" ? "patch" : item.analysis.recommendedBump,
          );
    if (nextVer === item.currentVersion) {
      const fallbackLevel =
        item.analysis.recommendedBump === "none" ? "patch" : item.analysis.recommendedBump;
      nextVer = bumpSemver(item.currentVersion, fallbackLevel);
    }
    normalizedTargets[item.target.id] = {
      version: nextVer,
      bump: aiEntry?.bump ?? classifyBumpBetween(item.currentVersion, nextVer),
      reason: aiEntry?.reason || item.analysis.summary,
    };
  }

  return {
    targets: normalizedTargets,
    commitMessage: parsed.commitMessage.trim(),
    changelog: parsed.changelog.trim(),
    releaseNotes: (parsed.releaseNotes || parsed.changelog).trim(),
    readmeBlocks: typeof parsed.readmeBlocks === "string" ? parsed.readmeBlocks.trim() : "",
    source: "gemini",
  };
}

export async function generatePrPlan(params: {
  apiKey?: string;
  model: string;
  projectName: string;
  branch: string;
  baseBranch: string;
  diff: string;
  analysis: SemverAnalysis;
}): Promise<AiPrPlan> {
  if (!params.apiKey) {
    const prefix =
      params.analysis.recommendedBump === "major"
        ? "feat!"
        : params.analysis.recommendedBump === "minor"
          ? "feat"
          : "fix";
    const title = `${prefix}: ${params.branch.replace(/[-_/]+/g, " ")}`;
    const body = [
      "## Summary",
      `- SemVer impact: **${params.analysis.recommendedBump.toUpperCase()}**`,
      `- Changed files: ${params.analysis.changedFiles.length}`,
      "",
      "## Key Signals",
      ...[
        ...params.analysis.breakingSignals,
        ...params.analysis.minorSignals,
        ...params.analysis.patchSignals,
      ]
        .slice(0, 6)
        .map((s) => `- ${s.reason}`),
      "",
      "## Checklist",
      "- [ ] `bun fmt --check` passes",
      "- [ ] `bun check` passes",
      "- [ ] `bun test --parallel` passes",
    ].join("\n");
    return {
      title,
      body,
      semverImpact: params.analysis.recommendedBump,
      labels: params.analysis.recommendedBump === "major" ? ["breaking"] : [],
      source: "local-semver",
    };
  }

  const cleanDiff =
    params.diff.length > 24000
      ? `${params.diff.substring(0, 24000)}\n... (diff truncated)`
      : params.diff;
  const prompt = `You are a Staff Engineer opening a Pull Request for "${params.projectName}" (${params.branch} -> ${params.baseBranch}).
Static SemVer impact: ${params.analysis.summary}

Create a crisp, reviewer-friendly PR title (Conventional Commit style) and concise Markdown PR body (Summary, SemVer Impact, Highlights — no raw diff dumps, Verification Checklist).
Respond ONLY with JSON:
{"title": "...", "body": "## Summary\\n...", "semverImpact": "major|minor|patch|none", "labels": ["enhancement"]}

Diff:
${cleanDiff}`;

  const rawJson = await callGeminiJson(params.apiKey, params.model, prompt);
  const parsed = JSON.parse(rawJson) as Partial<AiPrPlan>;
  return {
    title: (parsed.title || `chore: merge ${params.branch}`).trim(),
    body: (parsed.body || params.analysis.summary).trim(),
    semverImpact: parsed.semverImpact ?? params.analysis.recommendedBump,
    labels: Array.isArray(parsed.labels) ? parsed.labels.map(String) : [],
    source: "gemini",
  };
}
