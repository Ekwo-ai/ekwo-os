# `@ekwo-ai/invoice-formats` — Electronic invoices

Electronic invoices written and read, cleared before they are issued, recorded as they are issued or reported for a period, and the visual PDF of an invoice — one module per format. You import each format from its own subpath, and
your code loads that format and nothing else.

```sh
npm install @ekwo-ai/invoice-formats
```

`pdf-lib` and `@pdf-lib/fontkit` are **optional peer dependencies**: only
`factur-x/pdf` (pdf-lib) and `invoice-pdf` (both) load them, so install them
beside this package when you use those modules, and not otherwise. Every
other module has no runtime dependency.

```sh
npm install @ekwo-ai/invoice-formats pdf-lib @pdf-lib/fontkit
```

The modules, each described in the README of its folder:

- [`@ekwo-ai/invoice-formats/aeat-ubl`](aeat-ubl/README.md)
- [`@ekwo-ai/invoice-formats/eslog`](eslog/README.md)
- [`@ekwo-ai/invoice-formats/factur-x`](factur-x/README.md)
- [`@ekwo-ai/invoice-formats/factur-x/pdf`](factur-x/README.md)
- [`@ekwo-ai/invoice-formats/fatturapa`](fatturapa/README.md)
- [`@ekwo-ai/invoice-formats/fr-ereporting`](fr-ereporting/README.md)
- [`@ekwo-ai/invoice-formats/invoice-pdf`](invoice-pdf/README.md)
- [`@ekwo-ai/invoice-formats/myinvois`](myinvois/README.md)
- [`@ekwo-ai/invoice-formats/peppol-self-billing`](peppol-self-billing/README.md)
- [`@ekwo-ai/invoice-formats/peppol-ubl`](peppol-ubl/README.md)
- [`@ekwo-ai/invoice-formats/pint-ae`](pint-ae/README.md)
- [`@ekwo-ai/invoice-formats/pint-aunz`](pint-aunz/README.md)
- [`@ekwo-ai/invoice-formats/pint-jp`](pint-jp/README.md)
- [`@ekwo-ai/invoice-formats/pint-sg`](pint-sg/README.md)
- [`@ekwo-ai/invoice-formats/verifactu`](verifactu/README.md)
- [`@ekwo-ai/invoice-formats/xrechnung`](xrechnung/README.md)

Each format has its README in its folder, with the official pages it was read
from, and its tests beside it. Every module reads or returns flat rows
declared in its own types, imports nothing from Ekwo OS, and reports what does
not add up in `violations[]`.

A new format is a folder here, an export line in `package.json` and a test:
see [the format libraries](../README.md#layout-and-adding-a-format). `npm
test` in this directory runs the tests of every format of the family.

[MIT](LICENSE) © Ekwo AI. Part of [Ekwo OS](https://github.com/Ekwo-ai/ekwo-os).
