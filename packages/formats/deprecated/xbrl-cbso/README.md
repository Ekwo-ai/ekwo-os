# `@ekwo-ai/xbrl-cbso` — deprecated

This format now lives in [`@ekwo-ai/ledger-formats`](../../ledger-formats/README.md), one
module per format, all released together. This package re-exports the new
module unchanged, so existing code keeps working; it is kept for at least one
minor release and then removed (see the changelog, *Deprecated*).

| Former import | Import instead |
|---|---|
| `@ekwo-ai/xbrl-cbso` | `@ekwo-ai/ledger-formats/xbrl-cbso` |
| `@ekwo-ai/xbrl-cbso/pcmn` | `@ekwo-ai/ledger-formats/xbrl-cbso/pcmn` |

```sh
npm install @ekwo-ai/ledger-formats
```

The format itself, its sources and its rules:
[`xbrl-cbso/README.md`](../../ledger-formats/xbrl-cbso/README.md). MIT.
