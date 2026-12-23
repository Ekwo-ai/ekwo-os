# `@ekwo-ai/journal-items` — deprecated

This format now lives in [`@ekwo-ai/ledger-formats`](../../ledger-formats/README.md), one
module per format, all released together. This package re-exports the new
module unchanged, so existing code keeps working; it is kept for at least one
minor release and then removed (see the changelog, *Deprecated*).

| Former import | Import instead |
|---|---|
| `@ekwo-ai/journal-items` | `@ekwo-ai/ledger-formats/journal-items` |

```sh
npm install @ekwo-ai/ledger-formats
```

The format itself, its sources and its rules:
[`journal-items/README.md`](../../ledger-formats/journal-items/README.md). MIT.
