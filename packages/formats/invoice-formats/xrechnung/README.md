# @ekwo-ai/invoice-formats/xrechnung

A sales invoice or credit note as **XRechnung 3.0**, the German specification
(CIUS) of the European standard EN 16931, in UBL 2.1: written from a posted
document, with every published rule the file breaks named by its identifier.

```ts
import { generateXRechnung } from '@ekwo-ai/invoice-formats/xrechnung';

const { file, filename, violations } = generateXRechnung({ header, lines, taxes });
if (violations.length > 0) {
  // Fix the books — a buyer reference, a telephone number, a city — and write it again.
}
```

The three rows are the columns of `document_header`, `document_line_items` and
`document_tax_summary` of [Ekwo OS](https://github.com/Ekwo-ai/ekwo-os),
declared in the types of `@ekwo-ai/invoice-formats/peppol-ubl`: any invoicing
system that can produce them can use this package. It reads no database,
computes no total, and sends nothing.

## Built on `@ekwo-ai/invoice-formats/peppol-ubl`

How the books become the model of the standard, the order of the elements of
the schema and the rules of EN 16931 are that package's. This one is what
XRechnung adds:

| What XRechnung asks | What this package does |
|---|---|
| BT-24 `urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0` | Writes it; BT-23 is the process of Peppol BIS Billing 3.0 |
| A buyer reference (BT-10, BR-DE-15): the Leitweg-ID of a public buyer, otherwise the reference the buyer asked for | `header.buyer_reference`; reported when absent, never invented |
| A contact of the seller with a name, a telephone number and an e-mail address (BG-6, BR-DE-2, 5 to 7) | `seller_phone` and `seller_email`; the contact point (BT-41) is the name of the seller. `options.sellerContact` names another |
| An electronic address of both parties (BT-34, BT-49) | The registered one, else the e-mail address of the party, under the scheme `EM` — which EN 16931 and XRechnung accept and Peppol does not deliver to |
| The VAT identifier or the tax number of the seller (BT-31, BT-32, BR-DE-16) | `seller_vat_number`, and `options.sellerTaxNumber` for the *Steuernummer*, under the tax scheme `FC`. A supply to another Member State or an export wants the first (BR-IC-02, BR-G-02) |
| A rate on every group of the VAT breakdown (BR-DE-14) | A group outside the scope of VAT is written at 0; its lines carry no rate (BR-O-05) |
| A discount for early payment as `#SKONTO#TAGE=14#PROZENT=2.00#` on a line of the payment terms, closed by a line break (BR-DE-18) | Written as given, with the line break; a line that starts with `#` and is not one is reported |

## What it does not write

- **A card (BG-18) or a direct debit (BG-19).** Payment means 48, 54, 55, 49
  and 59 ask for one, so the file is reported (BR-DE-24-a, BR-DE-25-a,
  PEPPOL-EN16931-R061).
- **The XRechnung extension**, the CIUS XRechnung CVD, and XRechnung in the
  CII syntax.
- Whatever `peppol-ubl` does not write: allowances and charges, an invoicing
  period, attachments, a payee other than the seller.

## How it is checked

- Every committed file under `test/fixtures/` is validated against the UBL 2.1
  schemas of OASIS, on every run.
- The same files were **played against the two Schematrons of the validator**
  KoSIT publishes: the validator configuration of 31 August 2026 for XRechnung
  3.0.2 (EN 16931 rules 1.3.16, XRechnung Schematron 2.6.0), by hand, with
  `scripts/play-schematron.mjs`, which checks the SHA-256 of what it downloads.
  What it said is `test/fixtures/verdicts.json`, and the tests hold the package
  to it: the rules reported are exactly the fatal ones, and the ten files meant
  to be right are right without a warning. The processor is SaxonJS, which
  computes `mod 97` in floating point: its warning on an IBAN (BR-DE-19) means
  nothing for most real accounts.

What that proves is that the two agree on those files. Before relying on an
empty `violations` for another kind of invoice, validate one.

**Not reported**, though a validator may say it:

- the **warnings**, among them the format of the telephone number and the
  e-mail address (BR-DE-27, BR-DE-28), the check digits of the IBAN of a SEPA
  transfer (BR-DE-19), and a line whose amount is not its quantity times its
  price (PEPPOL-EN16931-R120, fatal in Peppol);
- a code the lists of EN 16931 gained after version 1.3.15, whose lists are
  those of `peppol-ubl`: it is reported here (`BR-CL-*`) and is not wrong.

## Sources

Read on 25 December 2026:

- [XRechnung, versions and bundles](https://xeinkauf.de/xrechnung/versionen-und-bundles/), KoSIT;
- [XRechnung Schematron 2.6.0](https://github.com/itplr-kosit/xrechnung-schematron/releases/tag/v2.6.0);
- [Validator configuration for XRechnung, 2026-08-31](https://github.com/itplr-kosit/validator-configuration-xrechnung/releases/tag/v2026-08-31);
- [XRechnung test suite, 2026-08-31](https://github.com/itplr-kosit/xrechnung-testsuite/releases/tag/v2026-08-31).

[MIT](../LICENSE) © Ekwo AI. Part of [Ekwo OS](https://github.com/Ekwo-ai/ekwo-os).
