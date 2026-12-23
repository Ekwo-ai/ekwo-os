# `@ekwo-ai/bank-statement-formats` — Bank statements

Bank statements read into the same statements and lines whatever format carried them — one module per format, with no runtime dependency. You import each format
from its own subpath, and your code loads that format and nothing else.

```sh
npm install @ekwo-ai/bank-statement-formats
```

The modules, each described in the README of its folder:

- [`@ekwo-ai/bank-statement-formats/camt053`](camt053/README.md)
- [`@ekwo-ai/bank-statement-formats/cfonb120`](cfonb120/README.md)
- [`@ekwo-ai/bank-statement-formats/coda`](coda/README.md)
- [`@ekwo-ai/bank-statement-formats/csv-statement`](csv-statement/README.md)
- [`@ekwo-ai/bank-statement-formats/ponto-transactions`](ponto-transactions/README.md)
- [`@ekwo-ai/bank-statement-formats/qonto-transactions`](qonto-transactions/README.md)

Each format has its README in its folder, with the official pages it was read
from, and its tests beside it. Every module reads or returns flat rows
declared in its own types, imports nothing from Ekwo OS, and reports what does
not add up in `violations[]`.

A new format is a folder here, an export line in `package.json` and a test:
see [the format libraries](../README.md#layout-and-adding-a-format). `npm
test` in this directory runs the tests of every format of the family.

[MIT](LICENSE) © Ekwo AI. Part of [Ekwo OS](https://github.com/Ekwo-ai/ekwo-os).
