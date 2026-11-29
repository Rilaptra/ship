import { describe, expect, test } from "bun:test";

import {
  analyzeDiffForSemver,
  bumpSemver,
  classifyBumpBetween,
  compareSemver,
  filterDiffByPaths,
  parseSemver,
} from "../src/index.js";

describe("SemVer core operations", () => {
  test("parses, compares, bumps, and classifies SemVer 2.0.0 accurately", () => {
    expect(parseSemver("v2.4.9")).toEqual({ major: 2, minor: 4, patch: 9, prerelease: undefined });
    expect(bumpSemver("1.4.2", "major")).toBe("2.0.0");
    expect(bumpSemver("1.4.2", "minor")).toBe("1.5.0");
    expect(bumpSemver("1.4.2", "patch")).toBe("1.4.3");
    expect(bumpSemver("1.4.2", "none")).toBe("1.4.2");
    expect(classifyBumpBetween("1.2.3", "2.0.0")).toBe("major");
    expect(classifyBumpBetween("1.2.3", "1.3.0")).toBe("minor");
    expect(classifyBumpBetween("1.2.3", "1.2.4")).toBe("patch");
    expect(compareSemver("1.10.0", "1.2.0")).toBeGreaterThan(0);
  });
});

describe("analyzeDiffForSemver", () => {
  test("detects MAJOR breaking change when a public export is removed", () => {
    const diff = [
      "diff --git a/src/api.ts b/src/api.ts",
      "--- a/src/api.ts",
      "+++ b/src/api.ts",
      "@@ -1,2 +1,1 @@",
      "-export function legacyAuth() {}",
      " export function modernAuth() {}",
    ].join("\n");

    const res = analyzeDiffForSemver(diff);
    expect(res.recommendedBump).toBe("major");
    expect(res.breakingSignals.length).toBeGreaterThan(0);
    expect(res.breakingSignals[0]?.reason).toContain("legacyAuth");
  });

  test("detects MINOR bump when a new public export or module is added", () => {
    const diff = [
      "diff --git a/src/api.ts b/src/api.ts",
      "--- a/src/api.ts",
      "+++ b/src/api.ts",
      "@@ -1,1 +1,2 @@",
      " export function modernAuth() {}",
      "+export function refreshSession() {}",
    ].join("\n");

    const res = analyzeDiffForSemver(diff);
    expect(res.recommendedBump).toBe("minor");
    expect(res.minorSignals[0]?.reason).toContain("refreshSession");
  });

  test("detects PATCH bump for internal bug fixes with no public API change", () => {
    const diff = [
      "diff --git a/src/math.ts b/src/math.ts",
      "--- a/src/math.ts",
      "+++ b/src/math.ts",
      "@@ -1,3 +1,3 @@",
      " export function add(a: number, b: number) {",
      "-  return a - b;",
      "+  return a + b;",
      " }",
    ].join("\n");

    const res = analyzeDiffForSemver(diff, ["fix(math): add instead of subtract"]);
    expect(res.recommendedBump).toBe("patch");
    expect(res.breakingSignals).toEqual([]);
  });

  test("filters multi-target git diff by path prefixes cleanly", () => {
    const diff = [
      "diff --git a/src/web.ts b/src/web.ts",
      "+export const web = 1;",
      "diff --git a/ghost-agent/src/main.rs b/ghost-agent/src/main.rs",
      "+pub fn run() {}",
    ].join("\n");

    expect(filterDiffByPaths(diff, ["src/"])).toContain("src/web.ts");
    expect(filterDiffByPaths(diff, ["src/"])).not.toContain("ghost-agent");
    expect(filterDiffByPaths(diff, ["ghost-agent/"])).toContain("main.rs");
  });
});
