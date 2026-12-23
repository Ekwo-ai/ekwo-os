# `@ekwo-ai/ledger-formats` — Ledger files

Files written from the ledger — periodic returns, recapitulative statements, annual accounts, audit files, accounting exports — and books kept elsewhere, read into it — one module per format, with no runtime dependency. You import each format
from its own subpath, and your code loads that format and nothing else.

```sh
npm install @ekwo-ai/ledger-formats
```

The modules, each described in the README of its folder:

- [`@ekwo-ai/ledger-formats/des`](des/README.md)
- [`@ekwo-ai/ledger-formats/ecdf`](ecdf/README.md)
- [`@ekwo-ai/ledger-formats/fec`](fec/README.md)
- [`@ekwo-ai/ledger-formats/intra-consignment`](intra-consignment/README.md)
- [`@ekwo-ai/ledger-formats/journal-items`](journal-items/README.md)
- [`@ekwo-ai/ledger-formats/journal-report`](journal-report/README.md)
- [`@ekwo-ai/ledger-formats/suenlace`](suenlace/README.md)
- [`@ekwo-ai/ledger-formats/transaction-journal`](transaction-journal/README.md)
- [`@ekwo-ai/ledger-formats/trial-balance`](trial-balance/README.md)
- [`@ekwo-ai/ledger-formats/vat-consignment`](vat-consignment/README.md)
- [`@ekwo-ai/ledger-formats/vd`](vd/README.md)
- [`@ekwo-ai/ledger-formats/xaf`](xaf/README.md)
- [`@ekwo-ai/ledger-formats/xbrl-cbso`](xbrl-cbso/README.md)
- [`@ekwo-ai/ledger-formats/xbrl-cbso/pcmn`](xbrl-cbso/README.md)

Each format has its README in its folder, with the official pages it was read
from, and its tests beside it. Every module reads or returns flat rows
declared in its own types, imports nothing from Ekwo OS, and reports what does
not add up in `violations[]`.

A new format is a folder here, an export line in `package.json` and a test:
see [the format libraries](../README.md#layout-and-adding-a-format). `npm
test` in this directory runs the tests of every format of the family.

[MIT](LICENSE) © Ekwo AI. Part of [Ekwo OS](https://github.com/Ekwo-ai/ekwo-os).
