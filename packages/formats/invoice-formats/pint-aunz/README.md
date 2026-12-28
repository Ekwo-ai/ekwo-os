# @ekwo-ai/invoice-formats/pint-aunz

A sales invoice or credit note as **PINT A-NZ Billing 1.1**, the Peppol
International (PINT) specification Australia and New Zealand share, in UBL 2.1:
written from a posted document, with every published rule the file breaks named
by its identifier.

```ts
import { generatePintAunz } from '@ekwo-ai/invoice-formats/pint-aunz';

const { file, filename, violations } = generatePintAunz({ header, lines, taxes });
if (violations.length > 0) {
  // Fix the books — a business number, a buyer reference — and write it again.
}
```

The three rows are the columns of `document_header`, `document_line_items` and
`document_tax_summary` of [Ekwo OS](https://github.com/Ekwo-ai/ekwo-os),
declared in the types of `peppol-ubl`: any invoicing system that can produce
them can use it. It reads no database and sends nothing: the file travels
through a Peppol access point.

## Built on `@ekwo-ai/invoice-formats/peppol-ubl`

How the books become the model of an invoice and the order of the elements of
the schema are that package's. This one is what PINT A-NZ adds:

| What PINT A-NZ asks | What this package does |
|---|---|
| Both parties named by the business number of their country (IBT-030, IBT-047): the ABN in Australia (scheme `0151`), the NZBN in New Zealand (scheme `0088`) | `options.sellerNumbers` and `options.buyerNumbers` first, then the registration number of the header where it has the shape of one, then, in Australia, the first eleven digits of the GST registration number, which are the ABN. Reported when there is none |
| A GST registration number without a country prefix: the ABN, or fourteen digits for a GST branch, and nine digits in New Zealand | The prefix, the spaces and the dashes are left out, and a New Zealand number of eight digits is written with a zero before it |
| The tax called `GST` on the parties, the groups and the lines | Written so; the number of a party of a third country stands under `VAT` |
| Five tax categories (S, Z, E, G, O) | Written as the books hold them; another is reported |
| A tax within one dollar of its base times its rate, that dollar included | The published tolerance, which is wider by that dollar than the one of EN 16931 |
| A BSB and an account number, each in its place | An account the books hold under the scheme `bsb-account` is written as the two |
| For another currency than that of the books, the total tax in it (IBT-006, IBT-111) | `options.accounting`, as posted. The specification makes it optional and has no term for the rate |
| On a credit note, the invoice it credits (IBG-03) | `options.precedingInvoice` |

A document wholly outside the scope of GST keeps the GST number of a seller
that has one: the rule of EN 16931 against it is not one of this format.

## What it does not write

- **Wine equalisation tax and luxury car tax**, which the two authorities
  describe in a guidance note of their own. The rows do not say that a sale
  bears one, so **no violation tells you**: do not issue such an invoice with
  this package.
- **A price keyed with GST in it** (a retail sale) without the net price beside
  it: `net_unit_price` of the line, which the views of Ekwo OS do not give. It
  is reported (`ibr-026`) and not worked out, because dividing it is a
  rounding the books have not made.
- **The self-billing profile** (a recipient created tax invoice), and an
  invoice of negative amounts instead of a credit note: a credit note is
  written as one.
- **The details of a card or of a direct debit**, allowances and charges on the
  document, a rounding of the amount due, an invoicing period, attachments, a
  payee other than the seller.

Whether the document is a tax invoice, or taxable supply information, is a
question of law the format does not answer: the specification says so itself.

## How it is checked

- Every committed file under `test/fixtures/` is validated against the UBL 2.1
  schemas of OASIS, on every run.
- The same files were **played against the two Schematrons OpenPeppol
  publishes** for PINT A-NZ Billing 1.1.3, by hand, with
  `scripts/play-schematron.mjs`, which checks the SHA-256 of what it downloads.
  What it said is `test/fixtures/verdicts.json`, and the tests hold the package
  to it: the files meant to be right are right, and each of the others breaks
  exactly the rules reported.
- The check digits of the Swedish, Norwegian, Danish and Italian numbers a
  party of a third country may be addressed by are rules of the shared
  Schematron that are not re-read here.

What that proves is that the two agree on those files. Before relying on an
empty `violations` for another kind of invoice, validate one.

## Sources

Read on 28 December 2026:

- [PINT A-NZ Billing 1.1.3](https://docs.peppol.eu/poac/aunz/pint-aunz/bis/),
  8 June 2026, OpenPeppol with the Australian and the New Zealand Peppol
  Authorities: the specification, its code lists and its Schematrons.

[MIT](../LICENSE) © Ekwo AI. Part of [Ekwo OS](https://github.com/Ekwo-ai/ekwo-os).
