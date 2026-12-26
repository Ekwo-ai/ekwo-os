# @ekwo-ai/invoice-formats/pint-ae

A sales invoice or credit note as **PINT AE Billing 1.0**, the Peppol
International (PINT) specification of the United Arab Emirates, in UBL 2.1:
written from a posted document, with every published rule the file breaks named
by its identifier.

```ts
import { generatePintAe } from '@ekwo-ai/invoice-formats/pint-ae';

const { file, filename, violations } = generatePintAe(
  { header, lines, taxes },
  { sellerRegistration: { type: 'TL', id: '000001', issuer: 'The licensing authority' } },
);
if (violations.length > 0) {
  // Fix the books — an emirate, a licence, a reason for a credit — and write it again.
}
```

The three rows are the columns of `document_header`, `document_line_items` and
`document_tax_summary` of [Ekwo OS](https://github.com/Ekwo-ai/ekwo-os),
declared in the types of this package: any invoicing system that can produce
them can use it. It reads no database and sends nothing: in the Emirates the
file goes through an Accredited Service Provider, which the company appoints.

## Built on `@ekwo-ai/invoice-formats/peppol-ubl`

How the books become the model of an invoice and the order of the elements of
the schema are that package's. This one is what PINT AE adds:

| What PINT AE asks | What this package does |
|---|---|
| Five tax categories of its own meaning (S, Z, E, O, AE) | An export (`G`) is written `Z`; a category the list does not hold is reported |
| The type of a document wholly exempt or outside the scope: 480, or 81 for a credit note | Worked out from the lines |
| Eight flags of the transaction (BTAE-02) | The export flag, where a line is an export and the goods or services go to another country. The other seven are written 0: see below |
| An electronic address of both parties | The registered one — `0235` and the first ten digits of the tax registration number, for a party of the Emirates — reported when absent, never derived. A foreign buyer of an export on no network gets the predefined address `9900000099` |
| The registration number of a party, its type and who issued it (BTAE-15, BTAE-12 and their pairs) | `options.sellerRegistration` and `options.buyerRegistration`: a licence (`TL`), an Emirates ID (`EID`), a passport (`PAS`) or a Cabinet decision (`CD`) |
| An emirate, by its code (`AUH`, `DXB`, …) | The region of the address, by its name, its ISO 3166-2 code or that code |
| On a line, a description, the tax and the total in dirhams | Worked out from the amounts and the rate of the books |
| On an exempt line, the clause it is exempt under (IBT-186) | `tax_exemption_code`, a code of the list (`DL8.46.1` to `DL8.46.4`) |
| On a line under the reverse charge, a GTIN and the kind of goods (IBT-157, BTAE-09) | `gtin` and `reverse_charge_goods` of the line |
| On a credit note, the invoice it credits and why (IBG-03, BTAE-03) | `options.precedingInvoice`, and the `credit_reason` of the lines or `options.creditReasons`; a volume discount (`VD`) names no invoice |
| For another currency than the dirham, the rate and the total tax in dirhams | `options.accounting`, as posted |

## What it does not write

- **Seven of the eight flags of BTAE-02**: a free zone, a deemed supply, the
  margin scheme, a summary invoice, continuous supplies, a disclosed agent, and
  electronic commerce. The rows do not say that a sale is one of them, so the
  flag is 0 **and no violation tells you**. Do not issue such an invoice with
  this package.
- **The details of a card or of a direct debit**, allowances and charges on the
  document, an invoicing period, attachments, a payee other than the seller.
- **The self-billing profile** of PINT AE, and the tax data an Accredited
  Service Provider reports to the administration.
- The emirate of a delivery address in another city than the buyer's: the rows
  do not hold it, and the file is reported.

## How it is checked

- Every committed file under `test/fixtures/` is validated against the UBL 2.1
  schemas of OASIS, on every run.
- The same files were **played against the two Schematrons OpenPeppol
  publishes** for PINT AE Billing 1.0.4, by hand, with
  `scripts/play-schematron.mjs`, which checks the SHA-256 of what it downloads.
  What it said is `test/fixtures/verdicts.json`, and the tests hold the package
  to it: the files meant to be right are right, and each of the others breaks
  the rules reported.
- Two rules are reported here that the published Schematron does not play:
  `ibr-128-ae`, which an earlier rule of its pattern hides, and `ibr-cl-16`,
  which accepts every payment means of UNTDID 4461 where the code list of
  PINT AE keeps a few.

What that proves is that the two agree on those files. Before relying on an
empty `violations` for another kind of invoice, validate one.

## Sources

Read on 26 December 2026:

- [PINT AE Billing 1.0.4](https://docs.peppol.eu/poac/ae/pint-ae/), OpenPeppol:
  the specification, its code lists and its Schematrons.

[MIT](../LICENSE) © Ekwo AI. Part of [Ekwo OS](https://github.com/Ekwo-ai/ekwo-os).
