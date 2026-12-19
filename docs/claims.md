# Evidence and limits

Run `npm test` from a development checkout. Each link points to the executable tests for that claim.

| Claim | Local evidence | Boundary |
| --- | --- | --- |
| Eleven rules and refactor suppression | [Engine tests](../tests/engine.test.mjs), DV001 through DV011 | Lexical patterns and changed files only |
| Patch coverage and failure modes | [Patch tests](../tests/engine.test.mjs) and [CLI tests](../tests/cli.test.mjs) | No inference of unseen file content |
| Git driver isolation and index preservation | [Git integration](../tests/git.test.mjs), external drivers, untracked paths, symlinks, merge-base | Synthetic local repositories, trusted installed Git, no concurrent writer |
| Hook loop guard and internal errors | [Claude Stop test](../tests/git.test.mjs) | Spawned local adapter with synthetic stdin events |
| MCP framing and caller data only | [Stdio tests](../tests/mcp.test.mjs) | Spawned Node process with file access limited to dist and no child-process permission |
| Report fields and SARIF output | [CLI tests](../tests/cli.test.mjs) and [engine tests](../tests/engine.test.mjs) | Assertions on the emitted subset of the [SARIF 2.1.0 schema](https://json.schemastore.org/sarif-2.1.0.json) |
| Offline demo, install and import | [CLI tests](../tests/cli.test.mjs), demo parity and packed consumer | Local archive, empty npm cache, offline install |
| Zero error findings on 71 benign examples | [Corpus methodology](fp-corpus.md) | Synthetic fixture result only |
| Pure patch timings | [Benchmark script](../bench/run.mjs) and [measured run](../README.md#operational-limits-and-measurements) | Machine-specific timing excludes Git and process startup |

The gate supplements a test suite. A pass can coexist with unavailable checks or findings below the configured threshold.
