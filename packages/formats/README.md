# Format libraries

Write and read the files your administration, your bank and your customers
expect, from any book-keeping system. You get one module per file format,
organised **by format and never by country**. Factur-X is French and German,
UBL is universal, camt.053 is European, so each format stands on its own. A
country's pack says which formats it uses — its e-invoicing profile, its bank
statement formats, its declaration.

The formats are released in **three family packages**, and you import each
format on its own, from its subpath, so your code loads only the format it
uses:

| Package | What it holds |
|---|---|
| [`@ekwo-ai/invoice-formats`](invoice-formats/) | Electronic invoices written and read, cleared, recorded or reported, and the visual PDF of an invoice |
| [`@ekwo-ai/bank-statement-formats`](bank-statement-formats/) | Bank statements read |
| [`@ekwo-ai/ledger-formats`](ledger-formats/) | Files written from the ledger — declarations, audit files, accounting exports — and books kept elsewhere, read into it |

```ts
import { generatePeppolUbl } from '@ekwo-ai/invoice-formats/peppol-ubl';
import { readCamt053 } from '@ekwo-ai/bank-statement-formats/camt053';
import { generateFec } from '@ekwo-ai/ledger-formats/fec';
```

Each format here:

- is **MIT**, through the `LICENSE` file of its family, so you can use it
  anywhere, including inside other software;
- **stands alone**: it imports nothing from the core — not `@ekwo-ai/core`,
  not the schema, not another format — except, for a format that extends
  another of its family, that format's folder (`aeat-ubl` is EN 16931 in UBL
  with what a Spanish order adds, and builds on `peppol-ubl` rather than copy
  it);
- declares the **flat row shapes** it reads or returns in its own types, so any
  book-keeping system that can produce those columns can use it;
- reports what does not add up in `violations[]`, and leaves the correction to
  you.

## What is here

**Written from the ledger.** They read the rows the core's reports return —
`financial_statement()`, `tax_return()`, `ec_sales_list()`, `fec_lines()`, the
`document_*` views — and produce the bytes and the file name an administration
expects:

| Module | Format |
|---|---|
| [`ledger-formats/fec`](ledger-formats/fec/) | The French *fichier des écritures comptables* |
| [`ledger-formats/suenlace`](ledger-formats/suenlace/) | SUENLACE.DAT, the input link file of an accounting application: accounts, entries and invoices with VAT as records of 256 bytes |
| [`ledger-formats/xbrl-cbso`](ledger-formats/xbrl-cbso/) | XBRL annual accounts, NBB / CBSO taxonomy |
| [`ledger-formats/vat-consignment`](ledger-formats/vat-consignment/) | A periodic VAT return, written from the figures it was filed with |
| [`ledger-formats/intra-consignment`](ledger-formats/intra-consignment/), [`ledger-formats/des`](ledger-formats/des/), [`ledger-formats/ecdf`](ledger-formats/ecdf/), [`ledger-formats/vd`](ledger-formats/vd/) | Four recapitulative statements of European Union supplies, from the same rows of `ec_sales_list()` |

**Electronic invoices, written and read.** Each writes the file of a posted
invoice and lists every published rule it breaks by its identifier; each also
reads a received invoice into the same `ReceivedInvoice` shape — parties,
dates, lines, VAT breakdown, totals as exact decimal text, attachments — so a
received invoice becomes a purchase draft the same way whichever syntax carried
it.

| Module | Format |
|---|---|
| [`invoice-formats/peppol-ubl`](invoice-formats/peppol-ubl/) | Peppol BIS Billing 3.0 (UBL 2.1), with participant identifiers checked offline |
| [`invoice-formats/peppol-self-billing`](invoice-formats/peppol-self-billing/) | Peppol BIS Self-Billing 3.0, the invoice a buyer issues in the name of its supplier, in UBL: written from a purchase, not read; every rule by its identifier, built on `peppol-ubl` |
| [`invoice-formats/aeat-ubl`](invoice-formats/aeat-ubl/) | The Spanish B2B invoice of the AEAT public solution (Orden HAC/1028/2026, annex I): EN 16931 in UBL, built on `peppol-ubl` |
| [`invoice-formats/xrechnung`](invoice-formats/xrechnung/) | XRechnung 3.0, the German specification of EN 16931, in UBL: invoices and credit notes, every `BR-DE-*` rule by its identifier, built on `peppol-ubl` |
| [`invoice-formats/pint-ae`](invoice-formats/pint-ae/) | PINT AE Billing 1.0, the Peppol International invoice of the United Arab Emirates, in UBL: written, not read; every rule by its identifier, built on `peppol-ubl` |
| [`invoice-formats/pint-aunz`](invoice-formats/pint-aunz/) | PINT A-NZ Billing 1.1, the Peppol International invoice of Australia and New Zealand, in UBL: written, not read; every rule by its identifier, built on `peppol-ubl` |
| [`invoice-formats/pint-jp`](invoice-formats/pint-jp/) | JP PINT 1.1.3, the Peppol International invoice of Japan, in UBL: written, not read; every rule by its identifier, built on `peppol-ubl` |
| [`invoice-formats/pint-sg`](invoice-formats/pint-sg/) | PINT SG Billing 1.4, the Peppol International invoice of Singapore (InvoiceNow), in UBL: written, not read; every rule by its identifier, built on `peppol-ubl` |
| [`invoice-formats/eslog`](invoice-formats/eslog/) | e-SLOG 2.0, the Slovenian invoice: the model of EN 16931 in the XML of UN/EDIFACT INVOIC; written, not read; the rules and the model are `peppol-ubl`'s |
| [`invoice-formats/factur-x`](invoice-formats/factur-x/) | Factur-X and ZUGFeRD: EN 16931 CII XML, embedded in and extracted from a PDF/A-3 |

**Electronic invoices cleared before they are issued.** An administration that
validates every invoice before it is the taxpayer's gets the document from the
same rows; signing it, submitting it and keeping the identifier the
administration returns belong to the host:

| Module | Format |
|---|---|
| [`invoice-formats/myinvois`](invoice-formats/myinvois/) | The Malaysian MyInvois e-Invoice of LHDNM (UBL 2.1, JSON or XML): invoices, credit, debit and refund notes, the supplier's or self-billed |
| [`invoice-formats/fatturapa`](invoice-formats/fatturapa/) | The Italian FatturaPA (schema 1.2.4, specifications 1.5) the Sistema di Interscambio clears: invoices and credit notes, FPR12 or FPA12, named under the SdI convention, with every check of the SdI's list (2.1) the file breaks by its error code |
| [`invoice-formats/ksef-fa3`](invoice-formats/ksef-fa3/) | The Polish structured invoice in the logical structure FA(3) (schema 1-0E) the national system KSeF receives, checks and numbers: invoices and corrections, the rate code of each line read from the treatment of its tax |

**Invoicing records, written.** An administration that wants every invoice
recorded as it is issued, chained to the one before, gets the record from the
same rows; keeping the chain and sending the record belong to the host:

| Module | Format |
|---|---|
| [`invoice-formats/verifactu`](invoice-formats/verifactu/) | The Spanish VERI\*FACTU *registro de facturación*, with its chained SHA-256 fingerprint and the URL of its QR code |

**Reports of a period, written.** An administration that wants the data of a
period reported — the operations that are not domestic electronic invoices,
and the payments received — gets the files of the period from the same rows;
choosing the period and sending the files belong to the host:

| Module | Format |
|---|---|
| [`invoice-formats/fr-ereporting`](invoice-formats/fr-ereporting/) | The French e-reporting, flow 10 of the DGFiP external specifications v3.2: transaction data and payment data, every business rule of Annexe 7 by its code |

**Bank statements, read.** They return statements and lines under the same
field names, which is what `import_bank_statement()` takes:

| Module | Format |
|---|---|
| [`bank-statement-formats/camt053`](bank-statement-formats/camt053/) | ISO 20022 camt.053 |
| [`bank-statement-formats/coda`](bank-statement-formats/coda/) | CODA |
| [`bank-statement-formats/cfonb120`](bank-statement-formats/cfonb120/) | CFONB 120 |
| [`bank-statement-formats/csv-statement`](bank-statement-formats/csv-statement/) | CSV, described by a column profile the caller gives: a bank, a payment service, a card |
| [`bank-statement-formats/ponto-transactions`](bank-statement-formats/ponto-transactions/) | What the Ponto account information API answers for one account: the account and its transactions |
| [`bank-statement-formats/qonto-transactions`](bank-statement-formats/qonto-transactions/) | What the Qonto API answers for one bank account, read with the company's own key |

**Books kept elsewhere, read.** They return accounts, parties, entries and an
opening balance under the same names, which is what `import_books()` takes once
the codes are translated into a company's chart. They are named after the file,
never after the software that writes it:

| Module | Format |
|---|---|
| [`ledger-formats/trial-balance`](ledger-formats/trial-balance/) | A trial balance as CSV, and the open items beside it |
| [`ledger-formats/journal-items`](ledger-formats/journal-items/) | The lines of every entry, exported as CSV from a ledger kept as a table of lines |
| [`ledger-formats/journal-report`](ledger-formats/journal-report/) | A journal report or general ledger detail saved as CSV |
| [`ledger-formats/transaction-journal`](ledger-formats/transaction-journal/) | A transaction journal saved as CSV |
| [`ledger-formats/xaf`](ledger-formats/xaf/) | XML Audit File Financial, versions 3.2 and 4.0 |
| [`ledger-formats/fec`](ledger-formats/fec/) | The FEC, read back with `readFec()` |

Every file from outside is read safely: the XML readers refuse DTDs and
external entities and bound size and depth, and the fixed-width and CSV readers
use the encoding they are told and never guess it.

## Why no shared abstraction

Each format gets its own module, written to its own specification, with no
`Filing` interface, plugin registry or common `xml` package between them. Two
formats that look alike still differ: the four recapitulative statements read
the same rows and disagree on lines, columns, number formats and how a VAT
number is written. Each format says, in its README, which official pages the
format was read from.

**Invoices, drawn.** It renders the visual PDF of a sale invoice or credit note
from the rows of the `document_*` views, PDF/A-3b, with no country in its
layout. A Factur-X PDF is made by handing it `embedFacturX`:

| Module | Format |
|---|---|
| [`invoice-formats/invoice-pdf`](invoice-formats/invoice-pdf/) | The PDF of an invoice or credit note, self-billed ones included, or the purchase note of a supplier who issues no invoice, PDF/A-3b, fonts embedded |

## Layout, and adding a format

```
packages/formats/
  invoice-formats/            one npm package: @ekwo-ai/invoice-formats
    package.json              one "exports" line per format
    LICENSE  README.md  tsconfig.json  tsconfig.build.json  vitest.config.ts
    peppol-ubl/               one format: src/, test/, README.md, CHANGELOG.md
    factur-x/
    …
  bank-statement-formats/     @ekwo-ai/bank-statement-formats, the same shape
  ledger-formats/             @ekwo-ai/ledger-formats, the same shape
  deprecated/                 the former one-package-per-format names
```

A family is built by one `tsc` program into `dist/<format>/src/`, so the
subpath `@ekwo-ai/<family>/<format>` resolves to
`dist/<format>/src/index.js` and loads that format's files and nothing else.

**A new format is a folder in the family it belongs to**, with nothing to
declare on npm — the family is already published, and its next release
carries the format:

1. **A folder** `packages/formats/<family>/<format>/` with `src/index.ts`, its
   tests under `test/`, and a `README.md` that names the official pages the
   format was read from.
2. **An export line** in the family's `package.json`:
   `"./<format>": { "types": "./dist/<format>/src/index.d.ts", "import": "./dist/<format>/src/index.js" }`.
3. **A test**, and a line in `ALLOWED_IMPORTS` of `tests/formats.test.ts`
   saying what the format may import — usually nothing.

The root `tsconfig.json` and `vitest.config.ts` resolve
`@ekwo-ai/<family>/<format>` to the format's source by a pattern, so neither
needs a line. Only a second entry point of a format (`factur-x/pdf`,
`xbrl-cbso/pcmn`) is written out in each, and in the family's exports.

**A heavy dependency stays with the format that needs it.** A family
declares no runtime dependency. A package only one format imports — `pdf-lib`
for `factur-x/pdf` and `invoice-pdf`, `@pdf-lib/fontkit` for `invoice-pdf` —
is an **optional peer dependency** of the family: whoever imports that format
installs it, and a consumer of `peppol-ubl` neither installs nor loads it.
Validators and schemas are development dependencies and test fixtures, never
shipped.

`npm test` in a family's directory runs the tests of its formats;
`npx vitest run <format>` runs one. From the repository root, `npm test` runs
them all with the core.

## Former package names

Until 0.38.0 each format was its own package — `@ekwo-ai/peppol-ubl`,
`@ekwo-ai/fec`, and so on. Every one of those names that was published stays,
under [`deprecated/`](deprecated/), as a package that only re-exports the
subpath of its family, for at least one minor release (see the changelog,
*Deprecated*). Import the new subpath: `@ekwo-ai/<name>` becomes
`@ekwo-ai/<family>/<name>`, and `@ekwo-ai/factur-x/pdf` becomes
`@ekwo-ai/invoice-formats/factur-x/pdf`.

`tests/formats.test.ts` enforces the licence, the isolation, the exports and
the dependencies of every family and format in this directory, and that a
former name does nothing but re-export, and `tests/` carries an end-to-end
test per format, from a country pack's year of books through the real engine
into the file.
