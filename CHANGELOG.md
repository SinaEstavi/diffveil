# Changelog

All notable changes to `diffveil` are documented in this file.

## [Unreleased]

### Packaging, GitHub Action & Release Infrastructure
- Excluded `docs/architecture-blueprint.webp` from the published npm tarball (`package.json` `"files"` now lists explicit text docs `docs/claims.md`, `docs/fp-corpus.md`, and `docs/public-facts-sheet.md` plus `SECURITY.md`), cutting packed tarball size by >80%.
- Added composite GitHub Action (`action.yml`) with Marketplace `branding`, injection-safe `env:` argument handling, and optional SARIF 2.1.0 file emission.
- Added `.github/workflows/release.yml` for npm OIDC Trusted Publishing (`--provenance`), tag-version validation, `<120 KB` tarball & binary-asset guard, and automated GitHub Releases.
- Added `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `.github/ISSUE_TEMPLATE/`, `.github/dependabot.yml`, and `.github/FUNDING.yml`.
- Updated `README.md` with badges, first-screen demo & 3-line Claude Code `Stop` hook, `npx` quickstart, Git `>=2.44` compatibility & patch-stdin fallback note, `notarefactor` cross-link, and refreshed live benchmark measurements.

## [0.1.1]

- Git checks report skipped symlinks, submodules, nested repositories and binary or invalid UTF-8 files in `coverage.unavailable`. Other changes still receive checks.
- Worktree checks use Git index metadata to avoid reading and hashing unchanged files.
- DV004 now checks configuration under generated and vendor paths. Lockfile pruning remains exempt and JSON syntax and duplicate keys are still checked.
- The Stop hook warns on a repeat Stop even with no findings. The MCP server ignores blank lines.

## [0.1.0]

- Added deterministic Git, snapshot and patch checks with explicit coverage and eleven rules.
- Added CLI text, JSON and SARIF output, a typed ESM library, a Claude Code Stop adapter and caller-data-only stdio MCP tools.
- Included the offline demo, synthetic refactor corpus, patch benchmark and agent discovery files.
