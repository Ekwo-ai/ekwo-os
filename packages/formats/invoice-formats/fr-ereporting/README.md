# `@ekwo-ai/invoice-formats/fr-ereporting`

France's **e-reporting** — the data a taxable person transmits to the tax
administration, through its accredited platform (*plateforme agréée*), for
what is not a domestic electronic invoice between two taxable persons — in
TypeScript, with no dependencies: the XML of **flow 10** of the DGFiP's
external specifications, its transaction data and its payment data, with
every business rule of the specification the file breaks, named by the
rule's own code.

Give it the posted documents or the payments of one period as the books hold
them, the transmission and the platform that sends it, and it gives you the
files of the period, the rules each breaks, and the documents it left out with
the reason.

```ts
import { FR_EREPORTING } from '@ekwo-ai/invoice-formats/fr-ereporting';

const { files, skipped } = FR_EREPORTING.report({
  data: 'transactions',                       // or 'payments'
  period: { start: '2026-09-01', end: '2026-09-10' },
  transmissionId: 'TR-20260901-20260910',
  generatedAt: '2026-09-11T08:30:00+02:00',
  platform: { id: 'PA01', name: 'Plateforme Exemple' },
  documents,                                  // [{ header, lines, taxes, accounting? }]
  payments: [],                               // [{ document, paidOn, amount }]
});
for (const { filename, content, role, violations } of files) { /* … */ }
```

`header`, `lines` and `taxes` are one row of `document_header`, the rows of
`document_line_items` and the rows of `document_tax_summary` in
[Ekwo OS](https://github.com/Ekwo-ai/ekwo-os), with three columns its core
adds: the supplier's own number of a purchase (`supplier_reference`), whether
a tax falls due on receipt (`cash_basis`), and, where the country pack says
it, the category of transactions of a tax (`ereporting_category`). They are
declared in this package's own types, so any invoicing system that can
produce the same rows can use it.

Writing the files is all it does. **It keeps nothing and reads no database**:
which documents and payments belong to the period is the caller's to say.
**It sends nothing**: the transmission to the accredited platform, and the
platform's transmission to the public invoicing portal (PPF), belong to a
transport. The same split as `@ekwo-ai/invoice-formats/verifactu` and `@ekwo-ai/invoice-formats/peppol-ubl`.

## What goes where

The Dossier général v3.2, § 3.7.3 to 3.7.6, and CGI art. 290 and 290 A:

| The books hold | It becomes | Flow | Declarant role (TT-15) |
|---|---|---|---|
| A sale or credit note to a person who is **not taxable** — no VAT number and no identifier of rule G2.19 — wherever that person lives | one total per **day, currency and category** of transactions (`TLB1` goods, `TPS1` services, `TNT1` not taxed in France, `TMA1` margin scheme), with its breakdown by rate (TG-31); a credit note counts against its day | 10.3 | `SE` |
| A sale or credit note to a **taxable person of another country** | one invoice (TG-8): its number, date, type (380, 381), the invoice a credit note credits, seller and buyer, totals and VAT breakdown | 10.1 | `SE` |
| A purchase or credit note from a **supplier of another country** | one invoice (TG-8), the supplier as seller and the company as buyer, under the supplier's own number | 10.1 | `BY` |
| A sale or a purchase between two taxable persons of the **company's own country** | nothing: it is an electronic invoice (flow 1). Named in `skipped` | — | — |
| A **payment received** on a sale whose taxes fall due on receipt, to a taxable person of another country | one invoice and payment (TG-34), the amount received per rate | 10.2 | `SE` |
| The same, from a person who is not taxable | one total per day (TG-37), per rate | 10.4 | `SE` |
| A payment on a sale whose taxes all fall due on invoicing, a payment made to a supplier, a refund | nothing. Named in `skipped` | — | — |

Transaction data and payment data are **two transmissions** (rule G6.29), so
`data` asks for one or the other. The role of the declarant is one per
transmission, so the transactions of a period come as up to **two files**, as
seller and as buyer; the second takes the identifier of the transmission with
`-BY` appended, the first with `-SE` (rule G8.05: unique per period and
declarant). A period with nothing to report gives **no file**: there is no
obligation to send an empty one (Dossier général v3.2, « Absence d'obligation
d'effectuer un e-reporting à blanc »).

What a payment settled is spread over the rates of its invoice by what each
rate weighs in the total, tax included, and only the share of the taxes due
on receipt is reported. Every split of an amount gives each cent to somebody:
the shares are truncated to the cent, and what is left goes to the largest.

The **periods and their due dates** — every ten days, monthly, every two
months, by VAT regime — are not here: they are the `cadence` of the country
pack, read by the host that decides which period to report.

## The interface

```ts
interface ReportInput {
  data: 'transactions' | 'payments';
  period: { start: string; end: string };        // TT-17 / TT-18, TT-89 / TT-90
  transmissionId: string;                        // TT-1, the role appended
  kind?: 'initial' | 'corrective';               // TT-4: IN, or RE (replaces the period whole)
  generatedAt: string;                           // TT-3, ISO 8601 with its offset
  platform: { id: string; name: string } | null; // TG-3: the platform's four-character number
  documents: { header; lines; taxes; accounting? }[];
  payments: { document; paidOn: string; amount: string | number }[];
}

interface ReportingFormat {
  format: 'fr-ereporting'; brick: '@ekwo-ai/invoice-formats/fr-ereporting'; specification: string;
  report(input): { files: WrittenReport[]; skipped: { document; reason }[] };
}

interface WrittenReport {
  content: string; filename: string; mediaType: 'application/xml';
  data; role: 'SE' | 'BY'; invoices: number; totals: number;
  violations: { code: string; message: string; document?: string }[];
}
```

`report` throws an `EreportingError` for what makes a file absurd: data that
is neither transactions nor payments, an amount that is not a number.
Everything else comes back in `violations`, beside a file that says what it
was given. A file is sendable when its list is empty, and only then.

## What is checked

Each violation carries the code of the rule in Annexe 7 v1.9, `xsd:<term>`
for a term the schema makes mandatory, or `input:<column>` for what the books
do not hold before it is missing from the file. One test per rule breaks it
alone (`test/rules.test.ts`).

| Code | What it checks |
|---|---|
| `G6.22` | A platform is named, by a four-character registration number (TT-8, scheme `0238`, role `WK`). |
| `G6.26` | The declarant is identified by its SIREN, nine digits (TT-13, scheme `0002`): the company's identifier `0002`, else the first nine digits of its SIRET (`0009` or registration number). |
| `G1.104` | The transmission identifier: 50 characters, letters, digits, space, `-` `+` `_` `/`. |
| `G7.53`, `G7.43` | The creation time is a date and time, written AAAAMMJJHHMMSS, after the end of the period. |
| `G6.25` | The period ends after its first day. |
| `G1.09`, `G1.36` | Every date written AAAAMMJJ, between 2000 and 2099. |
| `G1.05`, `input:number`, `input:supplier_reference` | An invoice number, 35 characters, the same characters as above; a purchase is known by its supplier's number. |
| `G1.32` | A credit note names the invoice it credits and its date (TT-30, TT-31). |
| `G6.28`, `G6.08`, `G2.19` | Seller and buyer of an invoice have an identifier in the scheme rule G2.19 gives their country: `0002` SIREN for the company's country, `0223` the VAT number for another Member State of the European Union, `0227` the country and the first 16 characters of the name outside it; `0228` RIDET and `0229` TAHITI where the party holds one. |
| `G2.33` | A party under `0002` or `0223` carries its VAT number. |
| `G6.08`, `G2.01` | The seller's country is given, every country is ISO 3166 alpha-2. |
| `G1.10` | Every currency is ISO 4217. |
| `G1.24` | Every rate is one of the list of the rule. |
| `G2.31` | Every VAT category is one of `S`, `E`, `AE`, `K`, `G`, `O`, `Z`. |
| `G1.40`, `G1.102` | An exemption carries its code and its reason, and the seller's VAT number. |
| `G6.21` | `VATEX-FR-CNWVAT` only on a credit note. |
| `G1.53` | The header's totals are the sums of the VAT breakdown, within a cent. |
| `G1.14`, `G7.07` | Amounts of 19 digits at most, 2 decimals. |
| `G6.23`, `G6.27` | The tax and the amounts received are in euros: a document in another currency gives its tax in euros from the entry that posted it (`accounting`), or is reported. |
| `G1.68` | A category of transactions the pack gives is one of the four. |
| `input:product_kind` | Goods or services decides the category of a sale to a person who is not taxable, and the billing framework B1, S1 or M1 (TT-28): a line that names no product is reported, never guessed. |
| `xsd:TG-23`, `xsd:TT-14` | An invoice has at least one VAT breakdown; the company has a name. |

Every file the tests write is also validated against the five published XSD
of flow 10, unmodified (`test/schema.test.ts`), and a fictitious period is
kept byte for byte under `test/golden/`.

## What is not checked, or not written

- **Against the outside world.** That a SIREN is known to INSEE (G1.65,
  G1.66, G6.26), that a transmission identifier is not reused for the period
  (G8.05), that an invoice number was not already reported by the seller
  (G1.42): only the platform and the portal can tell.
- **What the books do not record.** The option for VAT on debits (TT-24,
  TT-80, rules G1.44 and G1.67) is not recorded, so neither term is written;
  a company that opted books its services on taxes due on invoicing, so none
  of its payments is reported. Business frameworks other than B1, S1 and M1
  (paid already, after a down payment, subcontracting — rule G1.02) are not
  recorded either. Allowances and charges at document level (TG-20, TG-21),
  delivery (TG-17), invoice period (TG-18), the lines of a flow 10.1 invoice
  (TG-24) and the notes (TG-9) are optional and not written.
- **Which operations are in scope.** Exempt operations of CGI art. 261 to
  261 E are outside e-reporting (BOI-TVA-DECLA-20-30-50); the books tell an
  exemption by its VAT category, not by its article, so an exempt sale is
  reported as the books hold it. Overseas departments are reported as their
  contacts' countries say.
- **Payments in another currency** are reported as a violation (G6.27): their
  conversion to euros is not done here.
- **AFNOR XP Z12-012** (December 2026) carries the formats and profiles of
  flows 1 and 6 between platforms; flow 10 is the DGFiP's own, and that
  standard was not read for this package.
- **The transmission.** Neither the API of a platform (AFNOR XP Z12-013) nor
  the PPF's flow control is here.

## Sources

Direction générale des Finances publiques, « Dossier de spécifications
externes de la facturation électronique », **version 3.2 of 30 April 2026**,
linked from <https://www.impots.gouv.fr/specifications-externes-b2b>
(archive
<https://www.impots.gouv.fr/sites/default/files/media/1_metier/2_professionnel/EV/2_gestion/290_facturation_electronique/specification_externes_b2b/specifications-externes-v3.2.zip>,
read on 2026-12-11):

- *Dossier général* v3.2, § 3.7 « Les données de transaction et de
  paiement » — which flow carries which operation, one occurrence per invoice,
  per day, per currency and per category;
- *Annexe 6 — Format sémantique FE e-reporting*, **v1.10** — the terms TT-n
  and groups TG-n, their cardinalities, lengths and rules;
- *Annexe 7 — Règles de gestion*, **v1.9** — the rules G-n, P-n, S-n quoted by
  code above;
- the XSD of flow 10, `ereporting.xsd`, `report.xsd`, `transaction.xsd`,
  `payment.xsd`, `parametre.xsd` (`3- XSD_v3.2/1 - E-reporting/`), kept in
  `test/xsd/` with their SHA-256.

The law: CGI, art. 290 (transaction data) and 290 A (payment data); annexe II,
art. 242 nonies M, O and P; annexe IV, art. 41 septies D, L, M and P;
BOI-TVA-DECLA-20-30-50 and BOI-TVA-DECLA-20-30-60. The Member States of
scheme `0223`: Treaty on European Union, art. 52.

## Licence

MIT. The files under `test/xsd/` are the DGFiP's, kept as published, are
fixtures of the tests, and are not part of the published package.
