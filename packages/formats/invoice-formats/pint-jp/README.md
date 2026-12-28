# @ekwo-ai/invoice-formats/pint-jp

A sales invoice or credit note as **JP PINT**, the billing specification of
Japan in the Peppol International (PINT) family, in UBL 2.1: written from a
posted document, with every published rule the file breaks named by its
identifier. It is the file a Japanese business exchanges on the Peppol network,
and it has a place for each particular of a qualified invoice (適格請求書).

```ts
import { generatePintJp } from '@ekwo-ai/invoice-formats/pint-jp';

const { file, filename, violations } = generatePintJp({ header, lines, taxes });
if (violations.length > 0) {
  // Fix the books — a registration number, a buyer reference — and write it again.
}
```

The three rows are the columns of `document_header`, `document_line_items` and
`document_tax_summary` of [Ekwo OS](https://github.com/Ekwo-ai/ekwo-os),
declared in the types of `peppol-ubl`: any invoicing system that can produce
them can use it. It reads no database and sends nothing: the file travels
through a Peppol access point.

## Built on `@ekwo-ai/invoice-formats/peppol-ubl`

How the books become the model of an invoice, the order of the elements of the
schema and the rules every PINT shares are that package's. This one is what
JP PINT adds:

| What JP PINT asks | What this package does |
|---|---|
| The category `AA` for the reduced rate | Written for a taxed supply below 10 % from 1 October 2019, the day Japan came to have two rates; the books hold `S` for both |
| An amount in yen without a decimal part | Written so; one that has a fraction is written as it is |
| The tax of a rate between the floor and the ceiling of its base times the rate | The books' figure, held to those two bounds (`aligned-ibrp-051-jp`) |
| The registration number of an issuer of qualified invoices, T and thirteen digits, from 1 October 2023 | The seller's tax number, without the country before it, and reported when it is not one |
| A credit note as an invoice (380) with negative quantities and amounts | Written so, at the same prices, naming the invoice it corrects from `options.precedingInvoice` |
| The date or the period of the transaction | The delivery date, else the tax point, else the date of the document |
| In another currency than the yen, the tax of each rate in yen | `options.accounting`: each tax as posted in the currency of the books, by its code |
| A party named by its corporate number (法人番号, EAS 0188) | The registration number, where it has thirteen digits |

## What it does not write

- **A price keyed with the tax in it** (a retail sale) without the net price
  beside it: `net_unit_price` of the line, which the views of Ekwo OS do not
  give. It is reported and not worked out, because dividing it is a rounding the
  books have not made.
- **The two other specifications of Japan**: the invoice of a business that is
  not registered as an issuer of qualified invoices, and the self-billing
  invoice. A seller without a registration number is reported
  (`aligned-ibr-jp-04`).
- **Several deliveries in one invoice**, a period longer than a day, the details
  of a card or of a direct debit, allowances and charges on the document, a
  rounding of the amount due, attachments, a payee other than the seller.

## How it is checked

- Every committed file under `test/fixtures/` is validated against the UBL 2.1
  schemas of OASIS, on every run.
- The same files were **played against the two Schematrons OpenPeppol
  publishes** for JP PINT 1.1.3, by hand, with `scripts/play-schematron.mjs`,
  which checks the SHA-256 of what it downloads. What it said is
  `test/fixtures/verdicts.json`, and the tests hold the package to it: the files
  meant to be right are right, and each of the others breaks exactly the rules
  reported.
- **Two published rules say less than their text.** The one that asks every line
  for a category (`aligned-ibrp-050-jp`) is read on an element that does not
  exist and never fires. The one on a tax in yen with a decimal part
  (`aligned-ibr-jp-06`) reads the tax stated in yen beside a document in another
  currency, and not the tax of a document in yen. Neither is reported here where
  the Schematron does not report it. The specification asks for both.
- The check digits of the corporate number, and those of the Swedish, Norwegian,
  Danish and Italian numbers a foreign party may be addressed by, are not
  re-read here.

What that proves is that the two agree on those files. Before relying on an
empty `violations` for another kind of invoice, validate one.

## Sources

Read on 28 December 2026:

- [JP PINT 1.1.3](https://docs.peppol.eu/poac/jp/pint-jp/), 18 May 2026,
  OpenPeppol with the Digital Agency, the Japan Peppol Authority: the
  specification, its code lists and its Schematrons.

[MIT](../LICENSE) © Ekwo AI. Part of [Ekwo OS](https://github.com/Ekwo-ai/ekwo-os).
