# diffveil

[![CI](https://github.com/SinaEstavi/diffveil/actions/workflows/ci.yml/badge.svg)](https://github.com/SinaEstavi/diffveil/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/diffveil.svg)](https://www.npmjs.com/package/diffveil)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/runtime_deps-0-brightgreen.svg)](package.json)

**A green test run can hide a removed export, a deleted HTTP route, or a newly added `test.skip`. `diffveil` catches silent deletions before a coding agent finishes.**

Deterministic, offline lexical diff gate for Node.js ≥22.13.0 with **zero runtime dependencies** and **no model calls** (`1.130 ms` median / `1.798 ms` p95 on a 1,000-line patch; **`0/71`** error-level false positives on the [benign refactor corpus](docs/fp-corpus.md)). Run it as a CLI, a GitHub Action with SARIF 2.1.0 upload, a Claude Code `Stop` hook, a synchronous ESM library, or a caller-data-only stdio MCP server.

> **Pair with behavioral Python verification:** `diffveil` is a fast multi-language lexical gate across JS/TS, Python, CSS, JSON/JSONC, YAML, and TOML. When you want to prove whether a Python "refactor" silently changed runtime behavior with a shrunk counterexample input, pair it with [`notarefactor`](https://github.com/SinaEstavi/notarefactor).

## Quickstart & live demo output

Once published to npm, run with `npx`:

```sh
# Post-publish (npm)
npx diffveil demo
npx diffveil check --base main
```

From a source checkout right now (Node.js ≥22.13.0):

```sh
git clone https://github.com/SinaEstavi/diffveil.git && cd diffveil
npm ci --ignore-scripts && npm run build
node --permission --allow-fs-read=./dist dist/cli.js demo
node dist/cli.js check --base main
```

Exact output of `diffveil demo` (synthetic snapshot sample — intentionally shows findings and exits `0`):

```text
diffveil FAIL (snapshot) · 3 files · 2 error · 1 warn · 0 info
src/cart.ts:1 error DV001 Export removed — total
  export function total() { return 42 }
tests/cart.test.ts:1 error DV005 New test modifier or suppression — test.skip
  test.skip('checkout', runCheckout)
theme.css:1 warn DV003 Style declaration removed — --accent
  :root { --accent: blue; }
```

### 3-line Claude Code `Stop` hook

Block Claude Code before it finishes on silent deletions or skipped tests (add to `.claude/settings.json`; install `diffveil` globally or substitute the path to `dist/cli.js` for zero-lookup offline execution):

```json
{
  "hooks": {
    "Stop": [{"hooks":[{"type":"command","command":"diffveil hook claude-stop --base HEAD --fail-on error"}]}]
  }
}
```

### Git `>=2.44` compatibility note

Git mode (`diffveil check --base ...`) requires **Git `>=2.44`** for `--no-lazy-fetch` support and fails closed (exit `2`) on older Git builds (such as stock Ubuntu 22.04 Git `2.34`). On older Git installations where upgrading Git is not possible, pipe a unified diff over stdin or pass full file pairs via `--snapshots`:

```sh
git diff origin/main...HEAD | diffveil check --diff-file -
```

*(Note: patch mode checks only supplied hunks and marks whole-file rules in `coverage.unavailable`; see [Choose the evidence](#choose-the-evidence) below.)*

## Choose the evidence

| Command | What gets checked |
| --- | --- |
| `diffveil check --base main` | Merge-base of main and HEAD against the current working tree, including staged, unstaged and untracked non-ignored files |
| `diffveil check --base HEAD --staged` | Index contents only, relative to HEAD |
| `diffveil check --base main --head feature` | Merge-base against the specified commit, independent of working edits |
| `diffveil check --snapshots changes.json` | Full before and after texts. Use `null` for the missing side |
| `diffveil check --diff-file -` | Unified diff from stdin. Use a filename in place of `-` for a saved patch |

Git mode tries `origin/HEAD`, `main`, then `master` when no base is supplied. Specify the base explicitly in CI and fetch enough history for a merge-base. Git `>=2.44` with `--no-lazy-fetch` support is required. Unsupported Git builds fail closed.

A patch contains only the supplied hunks. Diffveil reports `whole-file-delete-ratio` as unavailable, plus `whole-file-syntax` for partial files and `config-keys` for partial config changes. Conflict markers are still checked on visible lines. New files with complete hunks receive syntax checks. Use `--require-full` to exit 2 on incomplete evidence, including patch mode. Combined diffs and opaque binary patches are unsupported.

```json
[
  {"beforePath":"src/math.ts","afterPath":"src/calc.ts","before":"export const pi = 3.14","after":"export const pi = Math.PI"},
  {"beforePath":null,"afterPath":"src/math.test.ts","before":null,"after":"test('rounding', verify)"}
]
```

### Interpret a result

`check` exits **0** below the severity threshold, **1** when a finding meets it, **2** for usage, configuration, evidence, input or Git errors. Default threshold is `error`. Use `--fail-on warn` or `--fail-on info` to tighten it.

`--format json` or `--json` writes one document with `schemaVersion`, `tool`, `version`, `status`, `coverage`, `summary` and `findings`. Check `coverage.mode`, `checked` and `unavailable` before interpreting a pass. `--format sarif` produces SARIF 2.1.0. Diagnostics go to stderr. Snippets are capped at 160 characters. `--no-snippets` omits source previews. Paths and symbol names still appear.

| Rule | Signal | Level |
| --- | --- | --- |
| DV001 | Removed JS/TS export, CommonJS property or public Python function/class | error |
| DV002 | Removed literal HTTP method and path or Next.js file route | error |
| DV003 | Lost CSS keyframes, font-face or root custom property | warn |
| DV004 | Lost JSON/JSONC object key, shorter array or lost TOML key | error for object keys, otherwise warn |
| DV005 | Net increase per file and pattern in test skips, focus, or suppressions | error, warn for `@ts-expect-error` |
| DV006 | Net new console logging, debugger or TODO/FIXME/XXX | info |
| DV007 | Changed path violates scope, including either side of a rename | error |
| DV008 | More than 35% of nonblank lines deleted from a file with ≥40 nonblank lines | error, excludes renames |
| DV009 | File deleted | warn, error at ≥200 lines |
| DV010 | Invalid JSON/JSONC, duplicate key, conflict marker, TOML or YAML lint | error for JSON and conflicts, warn for lint, info for unsupported TOML |
| DV011 | Test file deleted or fewer test cases across the change | error |

DV001–DV003 suppress matching re-additions across the change and ignore generated or vendor paths. Executable modifiers, suppressions and debug signals are skipped in Markdown, reStructuredText and AsciiDoc prose. These are lexical checks. An unrelated export with the same name can mask a deletion. Computed routes, multiline code, ambiguous comments, regexes and templates can escape detection. Tests that move between files can preserve the case count without preserving behavior. Run the project's tests too.

**Configuration syntax.** DV004 checks configuration even under `dist/`, `build/`, `vendor/` and `node_modules/`. Only lockfiles are exempt from key comparisons. JSON syntax and duplicate-key checks still apply to `package-lock.json` and `npm-shrinkwrap.json`. JSON uses `JSON.parse` with a string-aware duplicate-key scan. JSONC additionally accepts comments and trailing commas in `*.jsonc`, `tsconfig*.json`, `.vscode/*.json` and `.claude/settings*.json`.

TOML lint covers simple tables, bare dotted keys, one-line strings, decimal numbers, booleans, arrays and inline tables. Constructs such as arrays of tables, multiline strings and dates get an informational `not-validated` result. YAML lint-lite skips generated and vendor paths, including `pnpm-lock.yaml`. It checks indentation tabs and step changes, duplicate sibling keys and unclosed scalar quotes on a line. It does not resolve schemas, anchors or aliases. Neither lint is a full parser.

### Set boundaries

```sh
diffveil check --base HEAD --allow 'src/**' --allow 'tests/**' --deny 'src/private/**' \
  --min-lines 40 --max-delete-ratio 0.35 --fail-on error --no-snippets
```

Globs are root-relative, case-sensitive and dotfile-aware. `*` and `?` stay in a path component, `**` crosses directories, and `{js,ts}` expands alternatives. With an allowlist, workflows, `.claude`, `.codex`, `.gemini`, `.mcp.json` and `.env*` are also denied. `--allow-sensitive` lifts this implicit restriction. Explicit deny patterns always win.

Optional `.diffveil.json` at the Git root or current directory for file input can set policy. CLI settings replace corresponding fields. Acceptances match an exact rule and path plus an optional exact symbol. Every exception needs a nonblank reason.

```json
{
  "allow": ["src/**", "tests/**"],
  "deny": ["src/private/**"],
  "maxDeleteRatio": 0.35,
  "minLines": 40,
  "failOn": "error",
  "accept": [
    {"rule":"DV001","path":"src/cart.ts","symbol":"total","reason":"Removed after all clients migrated to cartTotal in release 4"}
  ]
}
```

## GitHub Action, CI & Claude Code

Use the bundled composite GitHub Action (`action.yml`) with a full-history checkout (`fetch-depth: 0`) and a trusted policy file outside the proposed PR change:

```yaml
- uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2
  with:
    fetch-depth: 0

- name: Check silent regressions
  id: diffveil
  uses: SinaEstavi/diffveil@v0.1.1
  with:
    base: ${{ github.event.pull_request.base.sha }}
    head: ${{ github.event.pull_request.head.sha }}
    fail-on: error
    require-full: "true"
    no-snippets: "true"
    sarif-file: diffveil.sarif

- name: Upload SARIF
  if: always() && steps.diffveil.outputs.sarif-file != ''
  uses: github/codeql-action/upload-sarif@v3
  with:
    sarif_file: ${{ steps.diffveil.outputs.sarif-file }}
```

Or invoke the CLI directly in CI with pinned commits and a trusted policy path:

```yaml
- name: Check code regressions
  run: diffveil check --base "$BASE_SHA" --head "$HEAD_SHA" --require-full --config "$TRUSTED_POLICY" --no-snippets
```

The Claude Code `Stop` hook reads the event's `cwd` and `stop_hook_active`. The first blocking report goes to stderr with exit 2. A repeat Stop with the loop guard set warns on stderr and exits 0, even with no findings. Internal errors also allow Stop with a warning. Use `check` (or the GitHub Action) for mandatory CI enforcement.

## Library and MCP

```js
import { checkSnapshots, formatSarif, matchGlob } from "diffveil";

const report = checkSnapshots([
  { beforePath: "lib.ts", afterPath: "lib.ts", before: "export const ready = true", after: "" }
], { failOn: "warn" });
if (report.status === "fail") process.exitCode = 1;
const sarif = formatSarif(report);
const inScope = matchGlob("src/lib.ts", "src/**/*.{js,ts}");
```

The synchronous API also exports `checkRepo(root, options)`, `checkPatch(text, options)`, `parseUnifiedDiff(text)`, `RULES`, `formatText`, `DiffveilError` and declaration types. Invalid evidence throws. Snapshot and patch library calls take their options directly and skip filesystem config.

Run `diffveil --mcp` for newline-delimited JSON-RPC on stdin/stdout. Initialize with protocol `2025-11-25` and call `tools/list`. `diffveil_check_patch` takes `patch` and optional `requireFull`. `diffveil_check_snapshots` takes `files` and optional `minLines` and `maxDeleteRatio`. Both accept `allow`, `deny`, `failOn` and `noSnippets`. Send the actual text. File paths are labels only. The server has no Git, filesystem lookup or URL tools. Frames over 8 MiB are rejected. Policy failures return a report with `status: "fail"`. Execution errors use `isError: true`.

## Operational limits and measurements

Git checks inspect regular UTF-8 text. Worktree mode skips tracked and untracked symlinks without following them, skips submodules and untracked nested repositories, and continues checking other files. Changed or added entries appear by type in `coverage.unavailable` as `symlink`, `submodule` or `nested-repo`. All Git modes report `binary` when either side contains NUL bytes or invalid UTF-8. Scope rules still apply to skipped paths. Use `--require-full` to reject incomplete coverage. A symlink in a parent directory or in place of the default policy file remains an error.

Worktree mode leaves the index untouched. It scans tracked metadata and uses cached index information to limit content reads and hashing to **O(changed files)** on the fast path. New files and uncertain metadata, including timestamps too close to the index write, require a content check. Diffveil hashes raw working bytes in Node to avoid running clean filters. Line endings and filter transformations can affect comparisons.

Git compares trees and the index using `-M50%`. For unstaged moves to untracked paths Diffveil pairs matching content or at least 50% line overlap. This approximation can differ from Git. Use a stable checkout with trusted Git and PATH. Concurrent changes can invalidate any scan. Git subprocesses have a 15 second timeout and 64 MiB buffer. Input and comparison budgets fail closed when exceeded.

`npm run bench` (or `node bench/run.mjs`) measured **1.130 ms median, 1.798 ms p95** on Node `v26.7.0`, `darwin/arm64`, for one synthetic pure patch with 1,000 changed lines (500 removed and 500 added), 10 warmups and 100 timed samples. Git mode is dominated by Git subprocess cost and is outside that measurement. [The benign corpus](docs/fp-corpus.md) (`fixtures/benign-corpus.json`, 71 synthetic pairs: 50 edits, 14 moves/renames, 7 additions) measured **0/71 error-level false positives** in isolation and as one combined diff. See [claim coverage](docs/claims.md) for test boundaries.

[Claim evidence](docs/claims.md) · [Benign corpus](docs/fp-corpus.md) · [Facts sheet](docs/public-facts-sheet.md) · [Agent skill](SKILL.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [MIT](LICENSE)

---

## Companion Lab, Browser Tool & Podcast

![diffveil architecture blueprint](docs/architecture-blueprint.webp)

- **7-Asset Learning Hub (video explainer, 13-slide deck, quiz, flashcards & study guide):** [sinaestavi.com/lab/diffveil/](https://sinaestavi.com/lab/diffveil/)
- **Zero-Backend Browser Tool (pre-completion diff & silent-regression gate, strict `connect-src 'none'`):** [sinaestavi.com/lab/tools/diff-gate/](https://sinaestavi.com/lab/tools/diff-gate/)
- **Engineering Monograph (Paper #14):** [English](https://sinaestavi.com/lab/research/deterministic-pre-completion-diff-gate-for-agents/) · [Persian (فارسی)](https://sinaestavi.com/lab/fa/research/deterministic-pre-completion-diff-gate-for-agents/)
- **Podcast Deep Dive:** [English Episode #9](https://sinaestavi.com/podcast/deterministic-pre-completion-diff-gate-for-agents/)
- **Standalone Agent Skill:** [sinaestavi.com/lab/skills/diffveil.md](https://sinaestavi.com/lab/skills/diffveil.md)

*by Sina Estavi · [sinaestavi.com](https://sinaestavi.com/)*
