# Changelog

## 0.1.1

- Git checks report skipped symlinks, submodules, nested repositories and binary or invalid UTF-8 files in `coverage.unavailable`. Other changes still receive checks.
- Worktree checks use Git index metadata to avoid reading and hashing unchanged files.
- DV004 now checks configuration under generated and vendor paths. Lockfile pruning remains exempt and JSON syntax and duplicate keys are still checked.
- The Stop hook warns on a repeat Stop even with no findings. The MCP server ignores blank lines.

## 0.1.0

- Added deterministic Git, snapshot and patch checks with explicit coverage and eleven rules.
- Added CLI text, JSON and SARIF output, a typed ESM library, a Claude Code Stop adapter and caller-data-only stdio MCP tools.
- Included the offline demo, synthetic refactor corpus, patch benchmark and agent discovery files.
