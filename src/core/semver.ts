import type { SemverAnalysis, SemverLevel, SemverSignal, SemverVersion } from "../types.js";

const RE_SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(raw: string): SemverVersion | null {
  const m = RE_SEMVER.exec(raw.trim());
  if (!m) return null;
  return {
    major: Number.parseInt(m[1], 10),
    minor: Number.parseInt(m[2], 10),
    patch: Number.parseInt(m[3], 10),
    prerelease: m[4] || undefined,
  };
}

export function formatSemver(v: SemverVersion): string {
  const core = `${v.major}.${v.minor}.${v.patch}`;
  return v.prerelease ? `${core}-${v.prerelease}` : core;
}

export function compareSemver(a: string, b: string): number {
  const va = parseSemver(a);
  const vb = parseSemver(b);
  if (!va || !vb) return a.localeCompare(b);
  if (va.major !== vb.major) return va.major - vb.major;
  if (va.minor !== vb.minor) return va.minor - vb.minor;
  if (va.patch !== vb.patch) return va.patch - vb.patch;
  if (va.prerelease && !vb.prerelease) return -1;
  if (!va.prerelease && vb.prerelease) return 1;
  return (va.prerelease ?? "").localeCompare(vb.prerelease ?? "");
}

export function bumpSemver(current: string, level: SemverLevel): string {
  if (level === "none") return current;
  const v = parseSemver(current);
  if (!v) return current;
  if (level === "major") return `${v.major + 1}.0.0`;
  if (level === "minor") return `${v.major}.${v.minor + 1}.0`;
  return `${v.major}.${v.minor}.${v.patch + 1}`;
}

export function classifyBumpBetween(oldVer: string, newVer: string): SemverLevel {
  const a = parseSemver(oldVer);
  const b = parseSemver(newVer);
  if (!a || !b) return "none";
  if (b.major > a.major) return "major";
  if (b.major === a.major && b.minor > a.minor) return "minor";
  if (b.major === a.major && b.minor === a.minor && b.patch > a.patch) return "patch";
  return "none";
}

export function extractDiffFiles(diff: string): {
  changedFiles: string[];
  addedFiles: string[];
  deletedFiles: string[];
} {
  const changed = new Set<string>();
  const added = new Set<string>();
  const deleted = new Set<string>();
  let currentFile: string | null = null;

  for (const line of diff.replace(/\r/g, "").split("\n")) {
    const hdr = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (hdr) {
      currentFile = hdr[2];
      changed.add(currentFile);
      continue;
    }
    if (currentFile && line.startsWith("new file mode ")) added.add(currentFile);
    if (currentFile && line.startsWith("deleted file mode ")) deleted.add(currentFile);
  }

  return {
    changedFiles: [...changed],
    addedFiles: [...added],
    deletedFiles: [...deleted],
  };
}

export function filterDiffByPaths(diff: string, pathPrefixes: string[]): string {
  if (pathPrefixes.length === 0) return diff;
  const blocks = diff.split(/(?=^diff --git )/m);
  const kept = blocks.filter((block) => {
    const hdr = /^diff --git a\/(.+?) b\/(.+)$/m.exec(block);
    if (!hdr) return false;
    const aPath = hdr[1];
    const bPath = hdr[2];
    return pathPrefixes.some(
      (prefix) =>
        aPath === prefix ||
        bPath === prefix ||
        aPath.startsWith(prefix) ||
        bPath.startsWith(prefix),
    );
  });
  return kept.join("\n").trim();
}

const RE_EXPORT_DECL =
  /^([+-])export\s+(?:async\s+)?(?:function|class|interface|type|const|enum)\s+([A-Za-z0-9_]+)/;
const RE_RUST_PUB = /^([+-])\s*pub\s+(?:async\s+)?(?:fn|struct|enum|trait|type)\s+([A-Za-z0-9_]+)/;

function isIgnoredPath(file: string): boolean {
  const norm = file.replace(/\\/g, "/");
  return (
    norm.startsWith(".") ||
    norm.includes("/.") ||
    norm.startsWith("generated/") ||
    norm.includes("/generated/") ||
    norm.endsWith(".tmp") ||
    norm.endsWith(".tar.gz")
  );
}

// Deterministic SemVer 2.0.0 diff + commit analyzer so both offline releases and
// AI prompts have concrete evidence for MAJOR vs MINOR vs PATCH decisions.
export function analyzeDiffForSemver(diff: string, recentCommits: string[] = []): SemverAnalysis {
  const { changedFiles, addedFiles, deletedFiles } = extractDiffFiles(diff);
  const breakingSignals: SemverSignal[] = [];
  const minorSignals: SemverSignal[] = [];
  const patchSignals: SemverSignal[] = [];

  for (const msg of recentCommits) {
    if (/^(?:feat|fix|chore)(?:\(release\))?:\s*(?:initial\s+)?release\s+v?\d+/i.test(msg)) {
      continue;
    }
    if (/^[a-z]+(?:\([^)]+\))?!:/.test(msg) || /\bBREAKING CHANGE\b/i.test(msg)) {
      breakingSignals.push({ level: "major", reason: `Breaking commit marker: "${msg}"` });
    } else if (/^feat(?:\([^)]+\))?:/.test(msg)) {
      minorSignals.push({ level: "minor", reason: `Feature commit: "${msg}"` });
    } else if (/^(?:fix|perf|refactor|chore|docs|ci|test)(?:\([^)]+\))?:/.test(msg)) {
      patchSignals.push({ level: "patch", reason: `Maintenance/fix commit: "${msg}"` });
    }
  }

  for (const file of deletedFiles) {
    if (isIgnoredPath(file)) continue;
    if (/^(?:src|lib|bin)\//.test(file) && !file.includes(".test.")) {
      breakingSignals.push({
        level: "major",
        file,
        reason: `Deleted source/public module: ${file}`,
      });
    }
  }

  for (const file of addedFiles) {
    if (isIgnoredPath(file)) continue;
    if (/^(?:src|lib|bin|app)\//.test(file) && !file.includes(".test.")) {
      minorSignals.push({
        level: "minor",
        file,
        reason: `Added new module/feature file: ${file}`,
      });
    }
  }

  let currentFile = "";
  const removedExports = new Map<string, Set<string>>();
  const addedExports = new Map<string, Set<string>>();

  for (const line of diff.replace(/\r/g, "").split("\n")) {
    const hdr = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (hdr) {
      currentFile = hdr[2];
      continue;
    }
    if (
      !currentFile ||
      isIgnoredPath(currentFile) ||
      currentFile.includes(".test.") ||
      currentFile.startsWith("tests/")
    ) {
      continue;
    }
    if (currentFile === "package.json") {
      if (/^-\s*"(?:bin|exports|engines)"/.test(line)) {
        breakingSignals.push({
          level: "major",
          file: currentFile,
          reason: "Removed/altered package entrypoints or engine requirements in package.json",
        });
      }
      continue;
    }
    const exp = RE_EXPORT_DECL.exec(line) ?? RE_RUST_PUB.exec(line);
    if (!exp) continue;
    const sign = exp[1];
    const sym = exp[2];
    const bucket = sign === "-" ? removedExports : addedExports;
    const set = bucket.get(currentFile) ?? new Set<string>();
    set.add(sym);
    bucket.set(currentFile, set);
  }

  for (const [file, removed] of removedExports) {
    const added = addedExports.get(file) ?? new Set<string>();
    for (const sym of removed) {
      if (!added.has(sym)) {
        breakingSignals.push({
          level: "major",
          file,
          reason: `Removed or renamed public export \`${sym}\` in ${file}`,
        });
      }
    }
  }

  for (const [file, added] of addedExports) {
    const removed = removedExports.get(file) ?? new Set<string>();
    for (const sym of added) {
      if (!removed.has(sym)) {
        minorSignals.push({
          level: "minor",
          file,
          reason: `Added new public export \`${sym}\` in ${file}`,
        });
      }
    }
  }

  if (changedFiles.length > 0 && breakingSignals.length === 0 && minorSignals.length === 0) {
    patchSignals.push({
      level: "patch",
      reason: `Modified ${changedFiles.length} file(s) without public API additions or removals`,
    });
  }

  const recommendedBump: SemverLevel =
    changedFiles.length === 0
      ? "none"
      : breakingSignals.length > 0
        ? "major"
        : minorSignals.length > 0
          ? "minor"
          : "patch";

  const confidence: SemverAnalysis["confidence"] =
    breakingSignals.length > 0 || minorSignals.length > 0 ? "high" : "medium";

  const topReason =
    breakingSignals[0]?.reason ??
    minorSignals[0]?.reason ??
    patchSignals[0]?.reason ??
    "No tracked changes detected";

  return {
    recommendedBump,
    confidence,
    changedFiles,
    addedFiles,
    deletedFiles,
    breakingSignals,
    minorSignals,
    patchSignals,
    summary: `${recommendedBump.toUpperCase()} (${confidence} confidence): ${topReason}`,
  };
}
