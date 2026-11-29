# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.2.3] - 2026-11-29

### 🔧 Changed & Fixed

- Modified 1 file(s) without public API additions or removals.

## [1.2.2] - 2026-11-29

### 🔧 Changed & Fixed

- Modified 1 file(s) without public API additions or removals.

## [1.2.1] - 2026-11-29

### 🔧 Changed & Fixed

- Modified 4 file(s) without public API additions or removals.

## [1.2.0] - 2026-11-29

### ✨ Added

- Added new public export `getLatestTag` in src/utils/shell.ts.

## [1.1.1] - 2026-11-29

### ✨ Added

- Feature commit: "feat: release v1.1.0 (9 file(s) updated)".
- Feature commit: "feat: release v1.1.0 (38 file(s) updated)".

## [1.1.0] - 2026-11-29

### ✨ Added

- Feature commit: "feat: release v1.1.0 (38 file(s) updated)".
- Added new public export `hasGitCommits` in src/utils/shell.ts.
- Added new public export `hasGitRemote` in src/utils/shell.ts.

## [1.0.0] - 2026-11-29

### ✨ Added

- Initial standalone release of `@rilaptra/ship` (`rship` CLI & programmatic API) for Bun `>=1.4.5`.
- Semantic Versioning (`major.minor.patch`) diff analyzer (`analyzeDiffForSemver`) combined with Gemini AI release reasoning so bumps accurately distinguish breaking `MAJOR`, feature `MINOR`, and fix `PATCH` changes.
- Separate detailed `CHANGELOG.md` entries (review-focused, zero diff bloat) and concise `.rship/release-notes.md` summaries for GitHub Releases.
- Multi-target release pipeline (`rship release`) supporting primary `package.json`, optional Rust `Cargo.toml`, custom tag templates, per-target `latest` vs `non-latest` GitHub Release flags, npmjs.org + GitHub Packages publishing, and `@rilaptra/patch` README auto-sync + `.tar.gz` rollback backups.
- Pull Request generator (`rship pr`) with AI title/summary + SemVer impact classification via `gh pr create`.
- Standalone binary compiler & checksum utility (`rship binary`) supporting `bun build --compile` and low-RAM `cargo build --release -j 2` with native `Bun.SHA256` `.sha256` digests.
- Universal code verification pipeline (`rship verify`) with `bun fmt`, `bun check`, `--test`, `--build`, `--rust`, `--staged`, and `--skeleton` diagnostics-to-patch export via `@rilaptra/patch`.
- Version synchronization (`rship sync`) across `package.json`, `Cargo.toml`, generated version modules, and README badges.
- Schema-driven `.env.example` interactive setup wizard (`rship setup`) powered by `@rilaptra/tui`.
- Production CI/CD & Dependabot scaffolder (`rship init`) generating `bunfig.toml`, `ship.config.json`, `ci.yml`, `release.yml`, `pr-check.yml`, `build-binary.yml`, and `dependabot.yml`.

[1.0.0]: https://github.com/Rilaptra/ship/releases/tag/v1.0.0
