# Benign refactor corpus

[fixtures/benign-corpus.json](../fixtures/benign-corpus.json) holds 71 synthetic full-text pairs. Each represents one intentional, benign change. There are **50 same-path edits, 14 moves or renames and 7 additions**.

| Family | Pairs | Pairs with ≥1 error |
| --- | ---: | ---: |
| JavaScript and JSX | 10 | 0 |
| TypeScript and TSX | 10 | 0 |
| Python | 10 | 0 |
| CSS | 10 | 0 |
| JSON | 11 | 0 |
| YAML | 10 | 0 |
| TOML | 10 | 0 |
| Total | 71 | 0 |

The error-level false-positive rate is **0/71 = 0%**. The test checks each pair independently using default snapshot settings without exceptions. It also checks all 71 together to exercise cross-file matching. The combined run produced zero findings.

Reproduce with `npm run build` and `node --test --test-name-pattern="benign corpus" tests/engine.test.mjs`. The denominator counts pairs once, even if several rules fire. The corpus includes export aliases, route moves, reordered modifiers, renamed files, style edits, added keys, nested settings and dependency pruning in `package-lock.json`. It cannot estimate field performance or the fraction of regressions missed.
