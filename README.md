# @rilaptra/ship (`rship`)

Bun-first (`>=1.4.5`) DevOps CLI & library — professional **SemVer 2.0.0** AI release automation, separate detailed `CHANGELOG.md` vs concise GitHub Release notes, multi-target tags (`--latest` / `--no-latest`), PR generator, standalone binary compiler + `Bun.SHA256` checksums, code verification (`--skeleton` via `@rilaptra/patch`), `.env.example` setup wizard, and CI/CD + Dependabot scaffolder.

## Features

- **True SemVer 2.0.0 Intelligence (`MAJOR.MINOR.PATCH`)**
  - Combines deterministic static diff/export analysis (`analyzeDiffForSemver`) with Gemini AI so releases accurately distinguish breaking `MAJOR`, feature `MINOR`, and fix `PATCH` bumps (even offline with `--no-ai`).
- **Detailed Changelog vs Concise Release Notes**
  - `CHANGELOG.md` gets structured, reviewer-friendly engineering details (no raw diff bloat).
  - `.rship/release-notes.md` gets crisp, scannable highlights published directly to GitHub Releases.
- **Multi-Target Tags, Binaries & Publishing**
  - Manage multiple manifests (e.g. `package.json` + Rust `Cargo.toml`) with per-target tag templates (`v{{version}}`, `web-v{{version}}`, `ghost-v{{version}}`) and per-target `makeLatest` flags.
  - Built-in `bun build --compile` & low-RAM `cargo build --release -j 2` binary builder with `Bun.SHA256` `.sha256` checksums.
  - Direct publishing to **npmjs.org**, **GitHub Packages**, and **GitHub Releases** (`gh release create`).
- **Complete Daily DevOps Suite**
  - `rship verify` — `bun fmt` (`--staged`), `bun check`, `--test`, `--build`, `--rust`, plus `--skeleton --copy` via `@rilaptra/patch`.
  - `rship pr` — AI Conventional Commit PR title, SemVer impact badge, and body via `gh pr create`.
  - `rship sync` — Sync versions across manifests, `version.ts`, and README badges.
  - `rship setup` — Interactive `.env` wizard auto-parsed from `.env.example` via `@rilaptra/tui`.
  - `rship init` — Scaffold `ship.config.json`, `bunfig.toml`, CI, PR Gate, Release, Binary, and Dependabot workflows.

## Install

```bash
bun add -g @rilaptra/ship
# or project-local
bun add -d @rilaptra/ship
```

## Quick Usage

```bash
# Launch interactive @rilaptra/tui dashboard
rship

# Preview next SemVer bump, commit message, changelog & release notes (no writes)
rship release --dry-run

# Run full AI SemVer release + GitHub Release + OS notification
rship release --gh-release --notify

# Headless AI-agent release (JSON stdout)
rship release --agent --no-push

# Verify code & auto-copy rpatch recovery skeleton if typecheck fails
rship verify --test --skeleton --copy

# Open an AI-authored Pull Request on current feature branch
rship pr

# Compile standalone binary + .sha256 checksum
rship binary --entry=./src/cli.ts --out=./dist/app --bytecode

# Scaffold CI/CD workflows & Dependabot
rship init --preset=bun-pkg
```

## Configuration (`ship.config.json` or `package.json#rship`)

```json
{
  "projectName": "my-app",
  "branch": "main",
  "targets": [
    {
      "id": "web",
      "name": "Web",
      "kind": "package.json",
      "manifestPath": "package.json",
      "paths": ["src/"],
      "tagTemplate": "web-v{{version}}",
      "makeLatest": false
    },
    {
      "id": "agent",
      "name": "Agent",
      "kind": "cargo",
      "manifestPath": "agent/Cargo.toml",
      "paths": ["agent/"],
      "tagTemplate": "agent-v{{version}}",
      "makeLatest": true
    }
  ],
  "versionSync": {
    "file": "src/lib/version.ts",
    "eol": "lf",
    "exports": [
      { "constName": "APP_VERSION", "targetId": "web" },
      { "constName": "AGENT_VERSION", "targetId": "agent" }
    ]
  }
}
```

## Development

```bash
bun install
bun run format:check
bun run typecheck
bun test --parallel
bun run build
bun run compile
```

## License

MIT © Rilaptra
