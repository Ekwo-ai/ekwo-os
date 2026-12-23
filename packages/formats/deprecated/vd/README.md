# `@ekwo-ai/vd` — deprecated

This format now lives in [`@ekwo-ai/ledger-formats`](../../ledger-formats/README.md), one
module per format, all released together. This package re-exports the new
module unchanged, so existing code keeps working; it is kept for at least one
minor release and then removed (see the changelog, *Deprecated*).

| Former import | Import instead |
|---|---|
| `@ekwo-ai/vd` | `@ekwo-ai/ledger-formats/vd` |

```sh
npm install @ekwo-ai/ledger-formats
```

The format itself, its sources and its rules:
[`vd/README.md`](../../ledger-formats/vd/README.md). MIT.
