export type SemverLevel = "major" | "minor" | "patch" | "none";
export type TargetKind = "package.json" | "cargo";
export type EolStyle = "lf" | "crlf";
export type InitPreset = "bun-pkg" | "nextjs" | "hybrid-rust" | "all";

export interface SemverVersion {
  major: number;
  minor: number;
  patch: number;
  prerelease?: string;
}

export interface ReleaseTargetConfig {
  id: string;
  name: string;
  kind: TargetKind;
  manifestPath: string;
  /** Path prefixes (POSIX) that count as changes for this target. */
  paths: string[];
  /** Tag format using `{{version}}`, e.g. `v{{version}}` or `web-v{{version}}`. */
  tagTemplate: string;
  /** Mark GitHub Release for this target as Latest (default: true). */
  makeLatest?: boolean;
  /** Whether to create/push a local git tag on release (default: true). */
  createTag?: boolean;
  /** Optional binary build config attached to this target. */
  binary?: BinaryBuildConfig;
}

export interface BinaryBuildConfig {
  kind: "bun" | "cargo";
  entrypoint?: string;
  manifestPath?: string;
  outfile: string;
  target?: string;
  bytecode?: boolean;
  jobs?: number;
}

export interface VersionFileExport {
  constName: string;
  targetId: string;
}

export interface VersionSyncConfig {
  file: string;
  eol?: EolStyle;
  includeBuildDate?: boolean;
  exports: VersionFileExport[];
  headerComment?: string;
}

export interface EnvVarSchemaItem {
  key: string;
  desc: string;
  required: boolean;
  default?: string;
  sameAs?: string;
}

export interface EnvVarSchemaGroup {
  category: string;
  items: EnvVarSchemaItem[];
}

export interface PublishConfig {
  npm?: boolean;
  githubPackages?: boolean;
  githubRelease?: boolean;
  registryScope?: string;
}

export interface NotificationConfig {
  enabled?: boolean;
  appName?: string;
  icon?: string;
  launchUrl?: string;
}

export interface ShipConfig {
  projectName?: string;
  branch?: string;
  repoUrl?: string;
  changelogPath?: string;
  releaseNotesPath?: string;
  readmePath?: string;
  readmeBadgePattern?: string;
  readmeBadgeTemplate?: string;
  ai?: {
    defaultModel?: string;
    allowReadmePatch?: boolean;
  };
  verify?: {
    build?: boolean;
    test?: boolean;
    rust?: boolean;
    buildScript?: string;
  };
  targets?: ReleaseTargetConfig[];
  versionSync?: VersionSyncConfig;
  binaries?: BinaryBuildConfig[];
  publish?: PublishConfig;
  notify?: NotificationConfig;
  envSchema?: EnvVarSchemaGroup[];
}

export interface ResolvedShipConfig {
  projectName: string;
  branch: string;
  repoUrl?: string;
  changelogPath: string;
  releaseNotesPath: string;
  readmePath: string;
  readmeBadgePattern: string;
  readmeBadgeTemplate: string;
  ai: {
    defaultModel: string;
    allowReadmePatch: boolean;
  };
  verify: {
    build: boolean;
    test: boolean;
    rust: boolean;
    buildScript: string;
  };
  targets: ReleaseTargetConfig[];
  versionSync?: VersionSyncConfig;
  binaries: BinaryBuildConfig[];
  publish: Required<Pick<PublishConfig, "npm" | "githubPackages" | "githubRelease">> & {
    registryScope?: string;
  };
  notify: NotificationConfig;
  envSchema?: EnvVarSchemaGroup[];
}

export interface UserPreferences {
  defaultModel?: string;
}

export interface SemverSignal {
  level: Exclude<SemverLevel, "none">;
  reason: string;
  file?: string;
}

export interface SemverAnalysis {
  recommendedBump: SemverLevel;
  confidence: "high" | "medium" | "low";
  changedFiles: string[];
  addedFiles: string[];
  deletedFiles: string[];
  breakingSignals: SemverSignal[];
  minorSignals: SemverSignal[];
  patchSignals: SemverSignal[];
  summary: string;
}

export interface TargetVersionPlan {
  id: string;
  name: string;
  oldVersion: string;
  newVersion: string;
  bump: SemverLevel;
  reason: string;
  changed: boolean;
  tag?: string;
  makeLatest: boolean;
}

export interface AiReleasePlan {
  targets: Record<
    string,
    {
      version: string;
      bump: SemverLevel;
      reason: string;
    }
  >;
  commitMessage: string;
  changelog: string;
  releaseNotes: string;
  readmeBlocks: string;
  source: "gemini" | "local-semver";
}

export interface AiPrPlan {
  title: string;
  body: string;
  semverImpact: SemverLevel;
  labels: string[];
  source: "gemini" | "local-semver";
}

export interface BinaryArtifact {
  path: string;
  checksumPath: string;
  sha256: string;
  sizeBytes: number;
  kind: "bun" | "cargo";
}

export interface VerifyOptions {
  cwd?: string;
  build?: boolean;
  test?: boolean;
  rust?: boolean;
  staged?: boolean;
  skeleton?: boolean;
  copySkeleton?: boolean;
  json?: boolean;
}

export interface VerifyStageResult {
  name: string;
  ok: boolean;
  skipped?: boolean;
  durationMs: number;
  output?: string;
}

export interface VerifyResult {
  ok: boolean;
  failedAt: string | null;
  stages: VerifyStageResult[];
  recoverySkeleton?: string;
}

export interface ReleaseFlags {
  cwd: string;
  yes: boolean;
  agent: boolean;
  json: boolean;
  dryRun: boolean;
  noAi: boolean;
  noPush: boolean;
  noVerify: boolean;
  build: boolean;
  test: boolean;
  rustBuild: boolean;
  npm: boolean;
  ghPackages: boolean;
  ghRelease: boolean;
  latest?: boolean;
  bumpOverride?: Exclude<SemverLevel, "none">;
  model?: string;
  notify: boolean;
}
