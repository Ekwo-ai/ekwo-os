# `@ekwo-ai/cfonb120` — deprecated

This format now lives in [`@ekwo-ai/bank-statement-formats`](../../bank-statement-formats/README.md), one
module per format, all released together. This package re-exports the new
module unchanged, so existing code keeps working; it is kept for at least one
minor release and then removed (see the changelog, *Deprecated*).

| Former import | Import instead |
|---|---|
| `@ekwo-ai/cfonb120` | `@ekwo-ai/bank-statement-formats/cfonb120` |

```sh
npm install @ekwo-ai/bank-statement-formats
```

The format itself, its sources and its rules:
[`cfonb120/README.md`](../../bank-statement-formats/cfonb120/README.md). MIT.
