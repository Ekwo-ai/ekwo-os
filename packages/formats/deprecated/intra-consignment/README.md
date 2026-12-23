# `@ekwo-ai/intra-consignment` — deprecated

This format now lives in [`@ekwo-ai/ledger-formats`](../../ledger-formats/README.md), one
module per format, all released together. This package re-exports the new
module unchanged, so existing code keeps working; it is kept for at least one
minor release and then removed (see the changelog, *Deprecated*).

| Former import | Import instead |
|---|---|
| `@ekwo-ai/intra-consignment` | `@ekwo-ai/ledger-formats/intra-consignment` |

```sh
npm install @ekwo-ai/ledger-formats
```

The format itself, its sources and its rules:
[`intra-consignment/README.md`](../../ledger-formats/intra-consignment/README.md). MIT.
