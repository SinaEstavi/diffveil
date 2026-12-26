# Contributing to diffveil

Thanks for helping keep `diffveil` fast, deterministic, and zero-dependency.

## Prerequisites

- Node.js `>=22.13.0`
- Git `>=2.44` (with `--no-lazy-fetch` support, required for Git integration tests)
- Zero runtime dependencies (`dependencies: {}` in `package.json` is a hard requirement)

## Local Workflow

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
npm run demo
npm run bench
```

Run the benign false-positive corpus check (`0/71` error-level false positives required):

```sh
node --test --test-name-pattern="benign corpus" tests/engine.test.mjs
```

Verify packaging stays lean (`< 60 KB` packed, zero `.webp`/`.png` files):

```sh
npm pack --dry-run --ignore-scripts --json
```

## Guidelines

- **Tests required:** Every rule change, parser edge case, or Git/MCP fix must include deterministic tests in `tests/*.test.mjs`.
- **Zero error FPs on the benign corpus:** Rule refinements must preserve `0/71` error-level findings on `fixtures/benign-corpus.json` (`docs/fp-corpus.md`).
- **Keep README demo parity:** `tests/cli.test.mjs` asserts that `README.md` includes the exact `diffveil demo` output and that version metadata stays synced across `package.json`, `package-lock.json`, `agents.json`, `CITATION.cff`, and `docs/public-facts-sheet.md`.
- **Security bugs:** Do not open a public issue or PR for security vulnerabilities; follow [`SECURITY.md`](SECURITY.md).
- **Community standards:** All participation is governed by [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).
