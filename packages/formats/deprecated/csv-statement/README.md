# `@ekwo-ai/csv-statement` — deprecated

This format now lives in [`@ekwo-ai/bank-statement-formats`](../../bank-statement-formats/README.md), one
module per format, all released together. This package re-exports the new
module unchanged, so existing code keeps working; it is kept for at least one
minor release and then removed (see the changelog, *Deprecated*).

| Former import | Import instead |
|---|---|
| `@ekwo-ai/csv-statement` | `@ekwo-ai/bank-statement-formats/csv-statement` |

```sh
npm install @ekwo-ai/bank-statement-formats
```

The format itself, its sources and its rules:
[`csv-statement/README.md`](../../bank-statement-formats/csv-statement/README.md). MIT.
