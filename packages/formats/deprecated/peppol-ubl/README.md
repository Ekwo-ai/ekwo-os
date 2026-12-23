# `@ekwo-ai/peppol-ubl` — deprecated

This format now lives in [`@ekwo-ai/invoice-formats`](../../invoice-formats/README.md), one
module per format, all released together. This package re-exports the new
module unchanged, so existing code keeps working; it is kept for at least one
minor release and then removed (see the changelog, *Deprecated*).

| Former import | Import instead |
|---|---|
| `@ekwo-ai/peppol-ubl` | `@ekwo-ai/invoice-formats/peppol-ubl` |

```sh
npm install @ekwo-ai/invoice-formats
```

The format itself, its sources and its rules:
[`peppol-ubl/README.md`](../../invoice-formats/peppol-ubl/README.md). MIT.
