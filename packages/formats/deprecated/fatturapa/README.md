# `@ekwo-ai/fatturapa` — deprecated

This format now lives in [`@ekwo-ai/invoice-formats`](../../invoice-formats/README.md), one
module per format, all released together. This package re-exports the new
module unchanged, so existing code keeps working; it is kept for at least one
minor release and then removed (see the changelog, *Deprecated*).

| Former import | Import instead |
|---|---|
| `@ekwo-ai/fatturapa` | `@ekwo-ai/invoice-formats/fatturapa` |

```sh
npm install @ekwo-ai/invoice-formats
```

The format itself, its sources and its rules:
[`fatturapa/README.md`](../../invoice-formats/fatturapa/README.md). MIT.
