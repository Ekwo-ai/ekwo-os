# `@ekwo-ai/fec` — deprecated

This format now lives in [`@ekwo-ai/ledger-formats`](../../ledger-formats/README.md), one
module per format, all released together. This package re-exports the new
module unchanged, so existing code keeps working; it is kept for at least one
minor release and then removed (see the changelog, *Deprecated*).

| Former import | Import instead |
|---|---|
| `@ekwo-ai/fec` | `@ekwo-ai/ledger-formats/fec` |

```sh
npm install @ekwo-ai/ledger-formats
```

The format itself, its sources and its rules:
[`fec/README.md`](../../ledger-formats/fec/README.md). MIT.
