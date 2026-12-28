# @ekwo-ai/invoice-formats/pint-sg

A sales invoice or credit note as **PINT SG Billing 1.4**, the Peppol
International (PINT) specification of Singapore and the format of InvoiceNow,
in UBL 2.1: written from a posted document, with every published rule the file
breaks named by its identifier.

```ts
import { generatePintSg } from '@ekwo-ai/invoice-formats/pint-sg';

const { file, filename, violations } = generatePintSg({ header, lines, taxes });
if (violations.length > 0) {
  // Fix the books — a registration number, a buyer reference — and write it again.
}
```

The three rows are the columns of `document_header`, `document_line_items` and
`document_tax_summary` of [Ekwo OS](https://github.com/Ekwo-ai/ekwo-os),
declared in the types of `peppol-ubl`: any invoicing system that can produce
them can use it. It reads no database and sends nothing: the file travels
through a Peppol access point, and so does what InvoiceNow transmits to the tax
administration.

## Built on `@ekwo-ai/invoice-formats/peppol-ubl`

How the books become the model of an invoice, the order of the elements of the
schema and the rules every PINT shares are that package's. This one is what
PINT SG adds:

| What PINT SG asks | What this package does |
|---|---|
| GST categories of its own | Worked out from the letter of the books: `S` is SR, `Z` and `G` are ZR, `AE` is SRCA-S (customer accounting, by the supplier), `O` is OS. A category of the format given as such is kept |
| Two exempt categories, ES33 (regulation 33) and ESN33 (another) | The letter `E` does not say which: it is read in the exemption code of the line and of the tax, and reported where there is none |
| NG, alone and without a rate, for a business that is not registered for GST, and no GST number on either party | Written where the seller has no GST registration number and no line is taxed, zero-rated or under customer accounting |
| A UUID of the document (BT-SG-003) | `document_id` of the header |
| The seller's UEN, both streets and both postal codes, on a supply of a registered business | Read in the header, and reported when missing |
| In another currency than the Singapore dollar, the GST and the two totals in it | `options.accounting`: the GST as posted, the total without GST at the rate of the document, and their sum |
| A tax less than two dollars from its base times its rate | The published tolerance |
| On a credit note, the invoice it credits (IBG-03) and the reason for it, in its note | `options.precedingInvoice`, and the note of the header |

## What it does not write

- **A price keyed with GST in it** (a retail sale) without the net price beside
  it: `net_unit_price` of the line, which the views of Ekwo OS do not give. It
  is reported (`ibr-026`) and not worked out, because dividing it is a rounding
  the books have not made.
- **The details of a card or of a direct debit, the QR code of a PayNow
  payment**, allowances and charges on the document, a rounding of the amount
  due, an invoicing period, attachments, a tax representative, a payee other
  than the seller.

## How it is checked

- Every committed file under `test/fixtures/` is validated against the UBL 2.1
  schemas of OASIS, on every run.
- The same files were **played against the two Schematrons OpenPeppol
  publishes** for PINT SG Billing 1.4.1, by hand, with
  `scripts/play-schematron.mjs`, which checks the SHA-256 of what it downloads.
  What it said is `test/fixtures/verdicts.json`, and the tests hold the package
  to it: the files meant to be right are right, and each of the others breaks
  exactly the rules reported.
- **The published rule on the reason for a credit note (BR-111-GST-SG) never
  fires**: its test looks for the credit note below the tax category it is read
  on. A credit note without a note is therefore not reported here either. The
  specification asks for the reason; give it.
- The subject code a note may start with (`#AAA#`) and the check digits of the
  Swedish, Norwegian, Danish and Italian numbers a foreign party may be
  addressed by are not re-read here.

What that proves is that the two agree on those files. Before relying on an
empty `violations` for another kind of invoice, validate one.

## Sources

Read on 28 December 2026:

- [PINT SG Billing 1.4.1](https://docs.peppol.eu/poac/sg/pint-sg/), 25 May
  2026, OpenPeppol with IMDA, the Singapore Peppol Authority: the
  specification, its code lists and its Schematrons.

[MIT](../LICENSE) © Ekwo AI. Part of [Ekwo OS](https://github.com/Ekwo-ai/ekwo-os).
