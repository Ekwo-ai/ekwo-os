# `@ekwo-ai/ponto-transactions` — deprecated

This format now lives in [`@ekwo-ai/bank-statement-formats`](../../bank-statement-formats/README.md), one
module per format, all released together. This package re-exports the new
module unchanged, so existing code keeps working; it is kept for at least one
minor release and then removed (see the changelog, *Deprecated*).

| Former import | Import instead |
|---|---|
| `@ekwo-ai/ponto-transactions` | `@ekwo-ai/bank-statement-formats/ponto-transactions` |

```sh
npm install @ekwo-ai/bank-statement-formats
```

The format itself, its sources and its rules:
[`ponto-transactions/README.md`](../../bank-statement-formats/ponto-transactions/README.md). MIT.
