import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import type { SemverAnalysis } from "../types.js";

const CHANGELOG_HEADER = `# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).`;

export function prependChangelogEntry(
  changelogPath: string,
  entry: string,
  cwd = process.cwd(),
): void {
  const abs = resolve(cwd, changelogPath);
  let existing = existsSync(abs) ? readFileSync(abs, "utf-8") : "";
  existing = existing.replace(/^# Changelog[\s\S]*?(?=^## \[)/m, "").trim();
  if (existing.startsWith("# Changelog")) {
    existing = existing.replace(/^# Changelog\s*\n+/, "").trim();
  }

  const cleanEntry = entry.replace(/^# Changelog\s*\n+/gm, "").trim();
  const next = `${CHANGELOG_HEADER}\n\n${cleanEntry}\n${existing ? `\n${existing}\n` : ""}`;
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, next);
}

export function writeReleaseNotesFile(
  releaseNotesPath: string,
  notes: string,
  cwd = process.cwd(),
): string {
  const abs = resolve(cwd, releaseNotesPath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, `${notes.trim()}\n`);
  return abs;
}

export function extractChangelogSection(changelogContent: string, version: string): string | null {
  const cleanVer = version.replace(/^v/, "");
  const lines = changelogContent.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let capturing = false;

  for (const line of lines) {
    if (!capturing) {
      if (line.startsWith(`## [${cleanVer}]`) || line === `## ${cleanVer}`) {
        capturing = true;
      }
      continue;
    }
    if (/^## \[/.test(line) || /^\[[^\]]+\]:/.test(line)) break;
    out.push(line);
  }

  const text = out.join("\n").trim();
  return text || null;
}

export function buildFallbackChangelog(
  version: string,
  analysis: SemverAnalysis,
  date = new Date().toISOString().split("T")[0],
): string {
  const lines: string[] = [`## [${version}] - ${date}`, ""];

  if (analysis.breakingSignals.length > 0) {
    lines.push("### 💥 Breaking Changes", "");
    for (const s of analysis.breakingSignals.slice(0, 8)) {
      lines.push(`- ${s.reason}.`);
    }
    lines.push("");
  }
  if (analysis.minorSignals.length > 0) {
    lines.push("### ✨ Added", "");
    for (const s of analysis.minorSignals.slice(0, 10)) {
      lines.push(`- ${s.reason}.`);
    }
    lines.push("");
  }
  if (analysis.patchSignals.length > 0 || lines.length <= 2) {
    lines.push("### 🔧 Changed & Fixed", "");
    if (analysis.patchSignals.length > 0) {
      for (const s of analysis.patchSignals.slice(0, 10)) {
        lines.push(`- ${s.reason}.`);
      }
    } else {
      lines.push(`- Updated ${analysis.changedFiles.length} file(s).`);
    }
    lines.push("");
  }

  return lines.join("\n").trim();
}

export function buildFallbackReleaseNotes(
  projectName: string,
  version: string,
  analysis: SemverAnalysis,
): string {
  const highlights = [
    ...analysis.breakingSignals.slice(0, 2).map((s) => `- **Breaking:** ${s.reason}`),
    ...analysis.minorSignals.slice(0, 3).map((s) => `- **New:** ${s.reason}`),
    ...analysis.patchSignals.slice(0, 2).map((s) => `- ${s.reason}`),
  ];
  if (highlights.length === 0) {
    highlights.push(`- Maintenance update touching ${analysis.changedFiles.length} file(s).`);
  }
  return `### ${projectName} v${version}\n\n${highlights.join("\n")}\n\nSee \`CHANGELOG.md\` for full details.`;
}
