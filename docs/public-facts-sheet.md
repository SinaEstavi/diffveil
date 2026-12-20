# diffveil 0.1.1

Sina Estavi's MIT-licensed pre-completion gate compares code and text configuration without network or model calls. It targets Node.js ≥22.13.0 and ships ESM, TypeScript declarations and zero runtime npm dependencies.

- **Inputs** — Git working tree, index or explicit refs, complete before/after text pairs, or unified patch text.
- **Outputs** — Human-readable findings, versioned JSON or SARIF 2.1.0. Eleven rule IDs span exported symbols, routes, styles, configuration, suppressions, scope, deletions and test changes.
- **Interfaces** — CLI, synchronous Node library, Claude Code Stop hook and stdio MCP with two caller-data-only tools.
- **Limits** — Lexical code heuristics, JSON and JSONC syntax checks, TOML subset and YAML lint-lite. Partial patches lack whole-file evidence. Git checks report skipped symlinks, submodules, nested repositories and binary or invalid UTF-8 files in `coverage.unavailable`. The Stop adapter warns and allows completion on internal errors.
- **Measurement** — [71 benign snapshot pairs](fp-corpus.md), 0 pairs triggering an error. The [benchmark](../bench/run.mjs) measures only synthetic patch processing.

[Source repository](https://github.com/SinaEstavi/diffveil) · [Test evidence](claims.md) · [Sina Estavi](https://sinaestavi.com)
