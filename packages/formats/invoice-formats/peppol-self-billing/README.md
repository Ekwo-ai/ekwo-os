# @ekwo-ai/invoice-formats/peppol-self-billing

The invoice or credit note a **buyer issues in the name of its supplier**, as
**Peppol BIS Self-Billing 3.0** carries it, in UBL 2.1: written from a posted
purchase, with every published rule the file breaks named by its identifier.

```ts
import { generateSelfBilling } from '@ekwo-ai/invoice-formats/peppol-self-billing';

const { file, filename, violations } = generateSelfBilling(
  { header, lines, taxes },
  { supplierAccount: { account: 'BE68539007547034' } },
);
```

The three rows are the columns of `document_header`, `document_line_items` and
`document_tax_summary` of [Ekwo OS](https://github.com/Ekwo-ai/ekwo-os),
declared in this package's types: any system that can produce them can use it.
It reads no database, computes no total, and sends nothing.

## Built on `@ekwo-ai/invoice-formats/peppol-ubl`

How the books become the model of the standard, the order of the elements of
the schema and the rules of EN 16931 are that package's, and so is
[what it does not write](../peppol-ubl/README.md#what-it-does-not-write). This
one is what self-billing changes:

| | Billing 3.0 | Self-Billing 3.0 |
|---|---|---|
| The document of the books | a sale | a purchase: `purchase_invoice`, `purchase_credit_note` |
| Who issues it, and who receives it | the seller, the buyer | the buyer, the seller |
| Type (BT-3) | `380`, `381` | `389`, `261` |
| BT-24 | `…:poacc:billing:3.0` | `…:poacc:selfbilling:3.0` |
| BT-23 | `…:poacc:billing:01:1.0` | `…:poacc:selfbilling:01:1.0` |
| An amount due with neither a date nor terms | refused (BR-CO-25) | accepted: EN 16931 withdrew the rule |

**The parties change places.** In the views `seller_*` is always the company
whose books they are and `buyer_*` its contact. On a purchase the contact is
the supplier, written as `AccountingSupplierParty`, and the company the
customer. The options name them as the file does: `supplierEndpoint`,
`buyerEndpoint`.

**The account is given, never read.** Where a document names no account,
`document_header` gives the company's own, which on a purchase is the account
of the party that pays. So the account of the header is never written: pass the
supplier's as `supplierAccount`. A credit transfer without one is reported
(BR-61).

**The number is the buyer's.** `number` is written as BT-1, and
`supplier_reference`, the number a supplier gave an invoice of its own, is not
read: a purchase the supplier has already invoiced is not one to invoice again.

## What it does not check

- **Whether the buyer may issue it.** In the European Union, article 224 of
  Directive 2006/112/EC asks for a prior agreement between the two parties and a
  procedure by which the supplier accepts each invoice; a country may ask for
  more. No file shows either, and this package does not ask. The `einvoicing`
  module of Ekwo OS holds a purchase to an agreement recorded on the contact;
  the acceptance of each invoice stays with the two parties.
- **Whether the supplier is one who invoices.** A private person who sells a
  surplus is not a taxable person: what the buyer hands over then is not an
  invoice, and not this file.
- **Whether the supplier can receive it.** Being registered to receive an
  invoice on the network is not being registered to receive a self-billed one.
- **The national rules.** The specification has none: it left out those of
  Peppol BIS Billing 3.0.

## How it is checked

- Every committed file under `test/fixtures/` is validated against the UBL 2.1
  schemas of OASIS, on every run.
- The same files were **played against the two Schematrons** OpenPeppol
  publishes for version 3.0.2 (May 2026, EN 16931 rules 1.3.16), by hand, with
  `scripts/play-schematron.mjs`, which checks the SHA-256 of what it downloads.
  What they said is `test/fixtures/verdicts.json`, and the tests hold the
  package to it: the rules reported are exactly the fatal ones, and the ten
  files meant to be right are right without a warning.
- That release is later than the one `peppol-ubl` follows, and its code lists
  moved: 14 electronic address schemes are no longer delivered to, and a few
  codes are new. `src/rules.ts` holds the difference, the script works it out of
  the published files, and a test compares the two.

What that proves is that the two agree on those files. Before relying on an
empty `violations` for another kind of invoice, validate one.

**Not reported**, though a validator may say it: the check digits of the
identifier schemes `peppol-ubl` does not read, and the warnings, among them the
format of the Dutch identifiers (PEPPOL-COMMON-R054 to R057).

## Sources

Read on 30 December 2026:

- [Peppol BIS Self-Billing 3.0](https://docs.peppol.eu/poacc/self-billing/3.0/),
  its [specification](https://docs.peppol.eu/poacc/self-billing/3.0/bis-sb/),
  its [release notes](https://docs.peppol.eu/poacc/self-billing/3.0/release-notes/)
  and the Schematrons it publishes;
- [Directive 2006/112/EC](https://eur-lex.europa.eu/eli/dir/2006/112/oj), article 224.

[MIT](../LICENSE) © Ekwo AI. Part of [Ekwo OS](https://github.com/Ekwo-ai/ekwo-os).
