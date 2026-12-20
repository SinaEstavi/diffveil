# diffveil

Catch silent deletions before a coding agent finishes. A green test run can hide a removed export, a missing route or a newly skipped test. Diffveil compares the evidence you provide and reports each finding with its rule, path and severity.

Offline TypeScript for Node.js ≥22.13.0. ESM, zero runtime dependencies, no model calls. Use the CLI from Claude Code, Codex CLI, Gemini CLI or Cursor, import the library, or send text to the stdio MCP server.

## Try the gate

From a checkout with development dependencies installed, run `npm run build`. For an offline install elsewhere, run `npm pack --offline` and install the resulting archive with `npm install --offline ./diffveil-0.1.1.tgz`. The examples below use the installed binary. In the checkout use `node dist/cli.js` in its place.

```sh
node --permission --allow-fs-read=./dist dist/cli.js demo
```

```text
diffveil FAIL (snapshot) · 3 files · 2 error · 1 warn · 0 info
src/cart.ts:1 error DV001 Export removed — total
  export function total() { return 42 }
tests/cart.test.ts:1 error DV005 New test modifier or suppression — test.skip
  test.skip('checkout', runCheckout)
theme.css:1 warn DV003 Style declaration removed — --accent
  :root { --accent: blue; }
```

The demo intentionally shows a failing sample and exits 0. It needs only the built modules.

## Choose the evidence

| Command | What gets checked |
| --- | --- |
| `diffveil check --base main` | Merge-base of main and HEAD against the current working tree, including staged, unstaged and untracked non-ignored files |
| `diffveil check --base HEAD --staged` | Index contents only, relative to HEAD |
| `diffveil check --base main --head feature` | Merge-base against the specified commit, independent of working edits |
| `diffveil check --snapshots changes.json` | Full before and after texts. Use null for the missing side |
| `diffveil check --diff-file -` | Unified diff from stdin. Use a filename in place of `-` for a saved patch |

Git mode tries `origin/HEAD`, `main`, then `master` when no base is supplied. Specify the base explicitly in CI and fetch enough history for a merge-base. Git ≥2.44 with `--no-lazy-fetch` support is required. Unsupported Git builds fail closed.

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

## CI and Claude Code

Use a trusted installation and a policy file outside the proposed change. Set `BASE_SHA` and `HEAD_SHA` to the pinned commits and `TRUSTED_POLICY` to the policy file path.

```yaml
- name: Check code regressions
  run: diffveil check --base "$BASE_SHA" --head "$HEAD_SHA" --require-full --config "$TRUSTED_POLICY" --no-snippets
```

For Claude Code, configure a Stop command where `diffveil` is on PATH.

```json
{
  "hooks": {
    "Stop": [
      {"hooks":[{"type":"command","command":"diffveil hook claude-stop --base HEAD --fail-on error"}]}
    ]
  }
}
```

The hook reads the event's `cwd` and `stop_hook_active`. The first blocking report goes to stderr with exit 2. A repeat Stop with the loop guard set warns on stderr and exits 0, even with no findings. Internal errors also allow Stop with a warning. Use `check` for mandatory CI enforcement.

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

`npm run bench` measured **1.122 ms median, 1.287 ms p95** on Node v26.7.0, macOS arm64, for one synthetic pure patch with 1,000 changed lines (500 removed and 500 added), 10 warmups and 100 timed samples. Git mode is dominated by Git subprocess cost and is outside that measurement. [The benign corpus](docs/fp-corpus.md) measured 0/71 error-level false positives. See [claim coverage](docs/claims.md) for test boundaries.

---

## Companion Lab, Browser Tool & Podcast

![diffveil architecture blueprint](docs/architecture-blueprint.webp)

- **7-Asset Learning Hub (video explainer, 13-slide deck, quiz, flashcards & study guide):** [sinaestavi.com/lab/diffveil/](https://sinaestavi.com/lab/diffveil/)
- **Zero-Backend Browser Tool (pre-completion diff & silent-regression gate, strict `connect-src 'none'`):** [sinaestavi.com/lab/tools/diff-gate/](https://sinaestavi.com/lab/tools/diff-gate/)
- **Engineering Monograph (Paper #14):** [English](https://sinaestavi.com/lab/research/deterministic-pre-completion-diff-gate-for-agents/) · [Persian (فارسی)](https://sinaestavi.com/lab/fa/research/deterministic-pre-completion-diff-gate-for-agents/)
- **Podcast Deep Dive:** [English Episode #9](https://sinaestavi.com/podcast/deterministic-pre-completion-diff-gate-for-agents/)
- **Standalone Agent Skill:** [sinaestavi.com/lab/skills/diffveil.md](https://sinaestavi.com/lab/skills/diffveil.md)

*by Sina Estavi · [sinaestavi.com](https://sinaestavi.com/)*
