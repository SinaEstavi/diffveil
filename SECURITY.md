# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.1.x` (latest) | Yes |
| Earlier snapshots | No — upgrade to latest release |

## Reporting a Vulnerability

**Do NOT open a public GitHub issue, PR, or discussion for suspected security vulnerabilities.**

1. Preferred: use **GitHub Private Vulnerability Reporting** via the repository's **Security → Advisories → Report a vulnerability** tab.
2. Fallback: email `hello@sinaestavi.com` with subject `[SECURITY] diffveil` containing only a minimal synthetic reproduction (never real credentials, private repositories, or customer data).

We acknowledge reports within `72` hours and coordinate disclosure before publishing a fix and regression test.

## Security Guarantees & Trust Boundary

- **Offline by default:** zero telemetry, zero update pings, zero network calls (`protocol.allow=never` and `--no-lazy-fetch` passed to Git subprocesses). The stdio MCP server accepts only caller-supplied patch/snapshot text and exposes no Git, filesystem, or network tools.
- **Git & filesystem isolation:** Git invocations disable external diff drivers, textconv, fsmonitor, clean filters, hooks (`core.hooksPath=/dev/null` or `NUL`), and submodule recursion, and skip tracked/untracked symlinks, submodules, and nested repositories rather than following them. Symlinks in parent directories or policy config paths fail closed.
- **Fail-closed CLI vs loop-safe Stop hook:** `diffveil check` fails closed (exit `2`) on unsupported Git builds (`<2.44`), malformed evidence, path traversal, or budget exhaustion; `diffveil hook claude-stop` intentionally allows Stop with a stderr warning on repeat `stop_hook_active` or internal errors to avoid trapping an agent loop. Always run `diffveil check` (or the GitHub Action) with a trusted policy file outside the PR diff for mandatory CI enforcement.
- **Lexical boundary:** `diffveil` is a lexical pre-completion gate, not a full parser or semantic verifier. Treat source snippets as untrusted data and pass `--no-snippets` in sensitive CI logs. See [`README.md`](README.md#operational-limits-and-measurements) and [`docs/claims.md`](docs/claims.md).
