# `@ekwo-ai/invoice-formats/ksef-fa3`

Poland's **structured invoice** — the XML file in the logical structure
**FA(3)** that the national e-invoicing system, KSeF (*Krajowy System
e-Faktur*), receives, checks and numbers — in TypeScript, with no
dependencies. Since 1 February 2026 a structured invoice is issued through the
system, and FA(3) is its only structure.

Give it a posted invoice or credit note as the books hold it and it gives you
the file and every rule of the structure the file breaks, by the element it is
about.

```ts
import { KSEF_FA3 } from '@ekwo-ai/invoice-formats/ksef-fa3';

const { content, filename, rodzajFaktury, violations } = KSEF_FA3.write({
  header,             // one row of document_header
  lines,              // the rows of document_line_items
  taxes,              // the rows of document_tax_summary, each with its tax_treatment
  generatedAt: new Date().toISOString(),
  preceding,          // for a credit note: the invoice it corrects, and its KSeF number
});
```

The row shapes (`DocumentHeaderRow`, `DocumentLineRow`, `DocumentTaxRow`) are
those of the views of [Ekwo OS](https://github.com/Ekwo-ai/ekwo-os), declared
here so that nothing is imported from it. Any book-keeping system that can
produce those columns can use it.

It signs nothing, opens no session and sends nothing: authenticating with the
system, sending the file and keeping the KSeF number it returns belong to the
host.

## What it writes

| The books | The file |
|---|---|
| A sale invoice | `RodzajFaktury` `VAT` |
| A sale credit note | `RodzajFaktury` `KOR`, by the difference: every amount with the sign of a reduction, and `DaneFaKorygowanej` naming the invoice it corrects — with its KSeF number (`NrKSeFFaKorygowanej`) where the system gave one, `NrKSeFN` otherwise |
| The company | `Podmiot1`, by its NIP |
| The customer | `Podmiot2`, by its NIP; by `KodUE` and `NrVatUE` where it is identified in another Member State; by `KodKraju` and `NrID` elsewhere; `BrakID` where the books hold no identifier |
| Each line | `FaWiersz`: name, own code, unit, quantity, net unit price, net value, rate code `P_12` |
| Each tax | its group of totals, `P_13_x` and `P_14_x`; `P_14_xW` in the currency of the books for an invoice in another currency |

The rate code of a line follows the **treatment** of its tax:

| Treatment | `P_12` | Totals |
|---|---|---|
| `domestic`, at 23 or 22 % | `23`, `22` | `P_13_1`, `P_14_1` |
| `domestic`, at 8 or 7 % | `8`, `7` | `P_13_2`, `P_14_2` |
| `domestic`, at 5 % | `5` | `P_13_3`, `P_14_3` |
| `domestic`, at 0 % | `0 KR` | `P_13_6_1` |
| `intracom_goods` | `0 WDT` | `P_13_6_2` |
| `export` | `0 EX` | `P_13_6_3` |
| `exempt` | `zw`, and the provision of the tax in `P_19A` | `P_13_7` |
| `not_subject` | `np I` | `P_13_8` |
| `intracom_services` | `np II`, reverse charged (`P_18`) | `P_13_9` |
| `domestic_reverse_charge` | `oo`, reverse charged (`P_18`) | `P_13_10` |

A row without a treatment is read by its UNCL 5305 category, except `K`: an
intra-Community supply of the European Union is goods or services, the category does not say which,
and the file reports it rather than guess.

The annotations the books do not record — cash accounting (`P_16`), split
payment (`P_18A`), a subordinate unit of a local government (`JST`), a member
of a VAT group (`GV`) — are "no" unless the caller passes them in `flags`.

## What it reports

Each violation names the element: `NIP` (missing, or a check digit that is
wrong), `NrVatUE` (an intra-Community supply to a customer without a VAT
number of another Member State), `P_12` (a rate or a treatment the structure
has no code for), `P_19A` (an exempt supply whose tax names no provision),
`P_15` (a total that is not the bases and taxes of the groups), `P_9A` (a
price keyed with its tax in it), `DaneFaKorygowanej` (a credit note linked to
no invoice), `DataWytworzeniaFa`, and the lengths and patterns of the schema.

## What it does not do yet

Advance invoices (`ZAL`, `ROZ`), the simplified invoice (`UPR`), the margin
schemes, new means of transport, the taxi flat rate and the OSS procedure
(`P_13_4`, `P_13_5`, `P_13_11`), third parties (`Podmiot3`), attachments, and
the GTU and procedure markings of a line. Signing, the session with the system
and the numbers it returns are the host's.

## Sources

- **The structure.** *Struktura logiczna FA(3)*, `kodSystemowy` "FA (3)",
  `wersjaSchemy` "1-0E", pattern 2025/06/25/13775 of the Central Repository
  of Electronic Document Patterns (CRWDE):
  `http://crd.gov.pl/wzor/2025/06/25/13775/schemat.xsd`, with the shared types
  it imports. Kept unmodified under `test/xsd/`, with their SHA-256; every
  file of the tests is validated against them.
- **Its documentation.** The page of the structure on the KSeF portal of the
  Ministry of Finance,
  `https://ksef.podatki.gov.pl/informacje-ogolne-ksef-20/struktura-logiczna-fa-3/`,
  and the *Broszura informacyjna dotycząca struktury logicznej FA(3)*
  (Warsaw, July 2025), in English as the *Information sheet on the FA(3)
  logical structure*,
  `https://ksef.podatki.gov.pl/media/f2hnwjk2/information-sheet-on-the-fa-3-logical-structure.pdf`.
  The rules this package applies are those the schema's own annotations state
  for each element.
- **The law.** *Ustawa z dnia 11 marca 2004 r. o podatku od towarów i usług*,
  art. 106a to 106q, as amended by the act of 16 June 2023 (Dz. U. 2023 poz.
  1598), which introduced mandatory invoicing through KSeF, and by the act of 5
  August 2025 (Dz. U. 2025 poz. 1203), which set its calendar: from 1 February
  2026 for the largest taxpayers and every recipient, from 1 April 2026 for
  the others.

MIT — see [`LICENSE`](../LICENSE).
