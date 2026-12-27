# @ekwo-ai/invoice-formats/eslog

A sales invoice or credit note as **e-SLOG 2.0**, the Slovenian standard of the
electronic invoice: the semantic model of EN 16931 with national extensions, in
the XML of UN/EDIFACT INVOIC D.01B. Written from a posted document, with every
rule the file breaks named.

```ts
import { generateEslog } from '@ekwo-ai/invoice-formats/eslog';

const { file, filename, violations } = generateEslog({ header, lines, taxes });
if (violations.length > 0) {
  // Fix the books — a tax number, an address too long, a reason — and write it again.
}
```

The three rows are the columns of `document_header`, `document_line_items` and
`document_tax_summary` of [Ekwo OS](https://github.com/Ekwo-ai/ekwo-os),
declared in the types of this package: any invoicing system that can produce
them can use it. It reads no database, signs nothing and sends nothing.

## Built on `@ekwo-ai/invoice-formats/peppol-ubl`

How the books become the model of an invoice and the rules of EN 16931 are that
package's. This one holds what is e-SLOG's own:

| What e-SLOG asks | What this package does |
|---|---|
| Segments and elements of EDIFACT, in the order of the schema | Writes each business term at the path of annex A of the manual |
| A party identified for VAT writes its number twice, as a VAT identifier and as a tax number; one that is not writes its tax number alone (BT-31, BT-32, BT-48, NBT-013) | From the VAT number of the row, a number without a country prefix being a tax number, or `options.sellerTaxNumber` and `options.buyerTaxNumber`. A document outside the scope of VAT carries tax numbers alone |
| The VAT identifier of a seller that supplies under VAT (BT-31), and the tax number of the buyer, always (NBT-013) | Reported when absent |
| Under the domestic reverse charge, the base and the tax the buyer owes, by rate (NBG-05) | The base from the lines and the tax worked out at their `reverse_charge_rate`; a line that says no rate is reported (`NBT-053`) |
| A structured payment reference apart from free text | `RF` and `SI` references in one place, anything else in the other |
| The total VAT in the accounting currency (BT-111) | `options.accounting`, as posted |
| Elements shorter than the books': 35 characters for a line of an address or a city, 256 for the name of an item, six decimals for a price | Writes the value as given and reports the element by its tag (`D_3042`). Nothing is cut, but the reference of the message (`D_0062`), which keeps the last 14 characters of a longer number and is no term of the invoice |

A violation is a rule of EN 16931 (`BR-*`), a business term the manual makes
mandatory (`BT-31`, `BT-120`, `NBT-013`, `NBT-053`) or an element the schema refuses
(`D_*`, `G_SG52`).

## What it does not write

- **The fiscal verification of an invoice** (NBG-02: ZOI, EOR). An invoice paid
  in cash needs one in Slovenia, **and no violation tells you**.
- **A consolidated, a proforma or a prepayment invoice** (385, 325, 386).
- The electronic signature, which the standard recommends and does not require.
- The bank account of the buyer (NBT-010), the payment method and purpose codes
  (NBG-04), and the amounts with VAT of a line (NBG-03), which are optional.
- The mandate of a direct debit, the details of a card, allowances and charges
  on the document, an invoicing period, attachments, a payee other than the
  seller, and the data of a VAT group.

## How it is checked

- The committed files under `test/fixtures/` were **validated against the
  schema the standard is published with**, by `scripts/play-schema.mjs`, which
  checks the SHA-256 of what it downloads. What the schema refused is
  `test/fixtures/verdicts.json`, and the tests hold the package to it: each
  element it refused is reported, and no other.
- e-SLOG publishes no Schematron. What a schema does not see is re-read from the
  rules of EN 16931 and from the manual, and has been played against no
  validator. The verification tools of the Slovenian e-business centre need an
  account: before relying on an empty `violations`, validate a file there.

## Sources

Read on 27 December 2026, on the site of the Slovenian e-business centre EPOS of
the Chamber of Commerce and Industry of Slovenia:

- [e-SLOG 2.0 electronic invoice](https://www.epos.si/eslog), August 2020: the
  general instructions, the document composition, the schema and its example.
- [The tax numbers of the seller and the buyer](https://www.epos.si/novice/pojasnilo-zapisa-davcnih-stevilk-prodajalca-in-kupca-v-e-slog-2-0-e-racun), 25 November 2020.
- [The tax category codes](https://epos.si/assets/images/Pojasnilo-o-uporabi-dav%C4%8Dnih-kod-v-eSLOG-2.0.pdf), December 2024, with an example of each.

[MIT](../LICENSE) © Ekwo AI. Part of [Ekwo OS](https://github.com/Ekwo-ai/ekwo-os).
