# Belgium

The format is [`docs/packs.md`](../../docs/packs.md). This file records what the
pack deliberately leaves out, and why, so that a Belgian accountant can
disagree with one line rather than with the whole pack.

**Status: `proven`.** The figures are replayed against a year of books by
`tests/golden.test.ts`, which proves the pack is coherent. On the 2025 books of a Belgian SA, imported from another system, the pack
reproduces to the euro every line of the income statement it filed with the
National Bank of Belgium (abridged model), and 25 of the 34 non-empty lines of
its balance sheet; the nine others carry one reclassification the accountant
made by hand. Its VAT returns were not tested: those books carry no VAT code.
`certification.evidence` in [`pack.json`](pack.json) says it scope by scope.
It proves the cases that company uses, not every regime of the country, and
no accountant has reviewed the pack.

## The VAT return: a purchase is printed by its nature and by who owes the tax

Grids 81, 82 and 83 hold every purchase by its nature — *le montant (TVA
déductible non comprise) des achats* — wherever the supplier is; grids 86, 87
and 88 say, besides, that the declarant owes the tax (Intervat help, cadre
III). An intra-Community acquisition of goods is therefore printed in 86 and
81, and a service received from another Member State in 88 and 82: since pack
1.17.1, `BE-P-ICG-21` and `BE-P-ICS-21` name both boxes on their base.

| Not carried | Why |
|---|---|
| The second grid of `BE-P-CC-21` and `BE-P-IMP-21` (87) | Works and imports may be goods, services or investment: the code does not say which of 81, 82 or 83, and a code per nature is not written yet. |
| An acquisition of investment goods or of goods for 82 | `BE-P-ICG-21` prints in 81, the grid of goods bought for resale or production. |
| The credit notes of 86 and 88 in 85 | The help gives 84 to them and 85 to *the other* operations of the frame: they stay in 84 only. |

## Sales without Belgian VAT, and the grids they report to

The pack carries five sale codes that charge no Belgian VAT, the fourth since 1.25.0.
Each is a different operation in the Code and lands on its own grid of the
periodic return (form 625), with its credit notes in 48 or 49:

| Code | Operation | Article | Grid, credit notes | Category, reason |
|---|---|---|---|---|
| `BE-S-CC` | domestic supply whose VAT the customer owes | AR n° 1, art. 20 | `45`, `49` | `AE`, `VATEX-EU-AE` |
| `BE-S-ICG` | delivery of goods to a taxable person in another Member State of the European Union | Code, art. 39bis | `46`, `48` | `K`, `VATEX-EU-IC` |
| `BE-S-ICS` | service to a taxable person established in another Member State of the European Union | Code, art. 21, § 2 | `44`, `48` | `K`, `VATEX-EU-IC` |
| `BE-S-PS-HUE` | service to a taxable person established **outside the European Union** | Code, art. 21, § 2 | `47`, `49` | `O`, `VATEX-EU-O` |
| `BE-S-EXP` | export of goods outside the European Union | Code, art. 39 | `47`, `49` | `G`, `VATEX-EU-G` |

**`BE-S-PS-HUE`, the service to a business outside the European Union.**
Article 21, § 2 of the Code places a service supplied to a taxable person
acting as such "à l'endroit où cet assujetti a établi le siège de son activité
économique", or at the fixed establishment it is supplied to. The paragraph was
read in the law of 26 November 2009 that wrote it (`loi-2009-11-26`, Moniteur
belge of 4 December 2009, p. 75124); the amendment list of the consolidated
Code on Justel names only two later laws touching article 21, of 29 December
2010 and 19 December 2025, and both were opened: each rewrites a point of § 3.
The consolidated text itself did not display to an automated read on
6 November 2026, which is why the source is the publication of the law. A
service to a taxable person established outside the European Union, outside
the exceptions of article 21, § 3 and article 21ter, is therefore not located
in Belgium. The notice of the return (625.2, 2019, `notice-625-2019`) gives
grid 44 to the services that article 21, § 2 locates in another Member State
of the European Union, and grid 47 to "des opérations réalisées à l'étranger
qui ouvrent un droit à déduction de la taxe belge en amont, à l'exception des
services intracommunautaires repris en grille [44]"; its credit notes go to
grid 49, which takes those of "the other operations of frame II". The
customer is in no recapitulative statement. Both texts were opened on
6 November 2026.

What this code does **not** say:

- **A service that would be exempt in Belgium.** Grid 47 takes the
  operations abroad that open a right to deduct; the same notice puts in
  grid 00 the operations "effectuées dans un pays tiers et qui n'ouvrent pas
  de droit à déduction de la taxe belge en amont". Which services of
  article 44 open that right when the customer is outside the European Union
  is article 45 of the Code, which the pack does not read: such a service is a
  question for an accountant, and the code is not written for it.
- **The sentence on the invoice.** The pack's mentions are chosen by
  `applies_when`, and that vocabulary has no condition for an operation
  outside the scope (`not_subject`). An invoice with this code prints no
  sentence of the pack; the e-invoice carries category `O` and the reason
  `VATEX-EU-O`, as the French (`FR-S-PS-HUE`), German (`DE-S-NSTB`) and
  Spanish (`ES-S-NS`) packs do. Giving `not_subject` a condition is a change of
  the core. Rule BR-O-02 of EN 16931 refuses the VAT identifiers of both
  parties on such an invoice: the structured file is written without them and
  names the seller by its registration number, which the published rules of
  Peppol accept (`family-o-vat-numbers` in
  [`@ekwo-ai/peppol-ubl`](../../packages/formats/invoice-formats/peppol-ubl/README.md)). The
  printed invoice keeps both numbers.

**Supplies for vessels and aircraft** (Code, art. 42) carry no code. The
notice names articles 39 to 42 for grid 47, so the grid is known; the article
itself was not read on the day this section was written, and the pack does not
write a code from the notice alone.

## Corporate income tax: what `corporate_tax.json` leaves out

The section rests on the edition of the Income Tax Code 1992 for assessment
year 2026, the explanatory notes of return 275.1, the circular on the greening
of mobility, the prepayments page of SPF Finances and two laws in the Moniteur
belge, and nothing else. **Its figures are dated from assessment year 2026**,
written `"valid_from": "2025-12-31", "valid_on": "period_end"`: most of them
applied earlier, but earlier editions are not carried. A financial year before that is estimated at the ordinary rate, with
no reduced rate and no adjustment.

| Not carried | Why |
|---|---|
| The reduced rate and the disallowed expenses before assessment year 2026 | The start of each is not established from an official source. The 25 % rate is carried from the financial years opened on 1 January 2020, which the administration states. |
| The minimum director remuneration from assessment year 2027 | The law of 15 July 2026 replaces the 45 000 EUR of article 215, al. 3, 4° by an amount indexed every year, and the indexed figure is not carried. The company declares whether the condition is met (`director_remuneration_condition_met`) and the pack carries no amount. |
| The basket of article 207 beyond losses | The limit of 1 000 000 EUR plus 70 % applies to the total of several carried-forward deductions; only earlier losses are computed. The exception for small companies in their first four periods (al. 6) is not applied. The 70 % is carried for assessment year 2026 and left open-ended; it should be checked for 2027. |
| Car costs of a vehicle with no CO2 figure, the recalculated emission of a plug-in hybrid and the 50 % cap on its fuel | The company states the emission to use; the rest is not computed. |
| The declining deduction of zero-emission vehicles bought from 2027 (95 %, 90 %, 82,5 %, 75 %, 67,5 %) | Stated in the circular, and not written yet: no financial year it applies to is open. |
| The prepayment rates of assessment years 2024, 2025 and 2026 | Only those of assessment year 2027 are carried, from the administration's page. The due dates are the statutory ones of a company whose year is the calendar year; another year is not covered. |
| The separate assessments (article 219 and following, and article 219septies from assessment year 2027) | The section has no shape for one yet. |
| Meal vouchers, gifts to approved institutions, the non-deductible annual taxes of banks and insurers | Each needs a count or a ceiling the vocabulary of a rule does not carry. |
| Tax credits and withholding taxes set against the tax | `credits` is empty: the shape is published and no credit was cited. |

Nothing names the account `615200`, which holds restaurants (31 % refused) and
receptions (50 %) together, nor `664100`, which holds fines beside interest on
late payment: a company says which amount, or which account of its own, falls
under which rule.

## The annual accounts of an association: the chart `asbl`

Since 1.26.0 the chart of associations and foundations reports on its own
scheme: annex 7 of the royal decree of 29 April 2019 (`comptes-annuels`),
"associations et fondations — comptes annuels selon le schéma abrégé ou le
microschéma", in three statements — `BE-ASBL-ABBR-BS`, `BE-ASBL-ABBR-IS` and
`BE-ASBL-ABBR-AF`. A company created on the chart `asbl` is offered these as
its own, and the generic framework beside them. The French and Dutch labels
are those of the decree; German and English are translations.

The assets, the debts and the operating lines of the income statement are
those of the abbreviated scheme of companies, line for line. What differs:

| Rubric | What the chart `asbl` puts there |
|---|---|
| 10/15 Fonds social | I. Fonds de l'association ou de la fondation (10: the starting patrimony and the permanent means), III. Plus-values de réévaluation (12), IV. Fonds affectés et autres réserves (13), V. Bénéfice (perte) reporté(e) (14, where the result of the year in progress is shown until the close), VI. Subsides en capital (15) |
| Income statement | The same lines; the gross operating margin takes 70 to 74 less 60 and 61, so the contributions, gifts, legacies and subsidies of 73 are in it, as rubric I. D. of the decree says |
| Affectations et prélèvements | A.2 the result brought forward (790), B. the drawings on the funds (791/2), C. the allocations to the allocated funds (691, 692, and 694 below), D. the result to carry forward (693, 793) |

| Choice | Why |
|---|---|
| Rubric VII is one line, 16 | As in the abbreviated scheme of companies of this pack: the chart carries 160 to 163, and none of the accounts of VII.B (subsidies and legacies to repay) or VII.C (deferred taxes). |
| Account 694, "Affectation au patrimoine", is printed under C | The scheme has no rubric for an allocation to the fund of the association; C is the one rubric of annex 7 that carries the result to the fonds social. |
| No `xbrl` keys | The filing of associations with the National Bank uses models of its own, which no format library of this repository writes yet. |
| Annex 8 is not carried | The statement of receipts and expenses of an association that keeps simplified accounts is not double entry; the chart `asbl` is. |

The chart's certification stays `community`: nobody has compared these
statements with the accounts an association filed.

## The analysis: what `analysis.json` reads

Since 1.20.0 the pack says which of its accounts make the aggregates of an
analysis ([`docs/analysis.md`](../../docs/analysis.md)). The balance-sheet
aggregates take exactly the accounts of the same rubrics of the abbreviated
model: `total_assets` is rubric 20/58, `equity` 10/15, `cash` 54/58,
`trade_receivables` 40 less 406, `trade_payables` 44, `long_term_debt` 17, and
`current_liabilities` 42/48 with 492/3.

| Choice | Why |
|---|---|
| `trade_receivables` leaves out 406, the advances paid on orders | The rubric prints 406 among the trade receivables, but an advance is owed to the company by a supplier, not by a customer: what customers owe, and the days of sales outstanding worked out from it, read 400 to 404 and 407 to 409, as the French pack reads 411 to 418 without 409. 406 stays in `current_assets` and `total_assets`. |
| `current_assets` leaves out rubric 29, the receivables due after more than a year | The schema prints 29 among the current assets; a current ratio asks what turns into cash within the year, and 29 does not. Everything else of 29/58 is taken: 3, 40/41, 50/53, 54/58, 490/1. |
| `net_result` is rubric 9904, classes 60 to 67 and 70 to 77 | The transfers to and from untaxed reserves (68, 78) and the appropriations (69, 79) move a result that is already made; they are not part of what the year earned. |
| `financial_result` is 75/76 less 65/66 | The two rubrics the income statement of the pack prints as financial. |
| Only the `default` chart | The chart of associations has accounts of its own, and nobody has written its analysis yet. |

## Fiscalisation / e-reporting

Belgium has one obligation in force on invoices between businesses, one
announced, and one distinct regime for cash registers. None of them asks for
a hash, a chain or a QR code on an invoice.

| Obligation | Text | Who, and from when | Channel |
|---|---|---|---|
| **B2B structured e-invoice** | Loi du 6 février 2024, Code de la TVA art. 53, § 2bis (`facturation-electronique`) | Taxable persons established in Belgium, between each other, since **1 January 2026** | Peppol BIS 3 over the Peppol network, the pack's `einvoicing` profile `peppol-bis-3`; another EN 16931 format by agreement of the parties |
| **E-reporting of invoice data** — *announced, no text in force* | None in force on 18 October 2026. The Council of Ministers approved a preliminary draft law amending the VAT Code on 18 July 2026, on the proposal of the Minister of Finance; the minister's answer quoted in avis n° 123/2025 of the Data Protection Authority, point 29 (`apd-avis-123-2025`), sets out the plan; the e-invoicing FAQ (`e-reporting-faq`) says it « doit encore être transposée en droit belge » | Announced from **1 January 2028**, for operations in Belgium between taxable persons subject to the e-invoicing obligation, reported by the supplier and by the customer (announcement of 18 July 2026). It transmits the mandatory data of the structured invoice — art. 5 of arrêté royal n° 1 (`ar-1`) — and replaces the annual customer listing of art. 53quinquies of the Code (`code-tva`). It needs a derogation of the Council of the EU under art. 395 of the VAT Directive (same avis) | « Near real-time » (FAQ). No published text names the channel; the structured Peppol invoice is the announced technical basis (same avis). The five-corner model, with the administration as the fifth corner, appears in professional commentary and in no official text read |
| **Intra-Community reporting (ViDA)** | The ViDA directive, as summarised by the FAQ and the same avis | Intra-Community operations, by **1 July 2030** at the latest | Not specified yet |
| **Certified cash register (SCE / GKS)** — *a distinct fiscalisation* | Arrêté royal du 30 décembre 2009, as amended by the arrêté royal du 25 mai 2026 (`ar-caisse-horeca-2026`), on VAT Code art. 53octies | Horeca establishments the regime covers. SCE 2.0 from **1 July 2026** for newly obliged establishments; systems registered 2014–2017 by 1 July 2027, 2018–2021 by 1 July 2028, 2022 to 30 June 2026 by 1 January 2029 (art. 5) | A fiscal data module and a VAT signing card sign every till receipt, and the data go to SPF Finances. A cash register is a device on the counter, outside what a ledger issues: the pack names the regime and does not carry it |

**What the pack declares.** `einvoicing.fiscalisation` is a reporting
regime: format `be-ereporting` (Peppol UBL is the announced basis; no brick
writes it yet, and the core refuses a report by name, `format_without_brick`),
`submission.mode` `batch`, and one scope reported, `invoices_between_taxable_persons`,
by the supplier and by the customer. The obligation is **announced, not in
force**: `announced_from` 2028-01-01, `announced_by` the Council of Ministers
on the proposal of the Minister of Finance, `announced_on` 2026-07-18, and no
`mandatory_from` until a law is published in the Moniteur belge — so
`ekwo einvoice fiscalisation` counts no sale as missing a report. The press
release of 18 July 2026 answered 403 and was not read; its date is the one
reported by professional bodies, and the plan itself is read in avis
n° 123/2025, point 29. **It declares no hash, no QR code and no mention.** The
law of 6 February 2024 and article 5 of arrêté royal n° 1, which lists what an
invoice carries, require none, and the announced reporting transmits data the
invoice already carries. The digital signature of a till receipt belongs to
the cash register regime above, and stays there.

## VAT schemes: what `vat_schemes.json` does not declare yet

The pack declares no VAT scheme, so a Belgian company files exactly as it did
before schemes existed. Two schemes of the Code are not declared yet:

- **The franchise of small enterprises (art. 56bis).** The legal mention is
  already in `pack.json` (`small_business`); what is missing is the scheme
  itself — no periodic return, no VAT charged — and its turnover ceiling,
  which has to be read on the article in force, on the SPF Finances site or in
  the Moniteur belge. The SPF Finances page did not answer without a human
  check on the day this was written, and no figure is carried without its text.
- **The annual customer listing (art. 53quinquies)** is declared as an
  obligation of every company identified for VAT (below); the pack has no scheme yet to say a
  franchise company files it without a periodic return.

A pack that declares the franchise also declares the normal scheme filing
`BE-VAT-PERIODIC`, so that the periodic return is filed under a scheme that
names it and refused under the franchise.

## The obligations of the year: what `tax_report.json` declares beside the return

Two forms of `tax_report.json` have the role `obligation`: the calendar lists
them with no cadence to record, and neither has boxes — they are filed on the
portal of the Banque nationale and on Intervat.

Who files each, as far as what a company records can tell:

| Form | Filed by | What the calendar reads |
|---|---|---|
| `BE-ANNUAL-ACCOUNTS` | the companies and the legal persons the Code des sociétés et des associations names, art. 3:10 and 3:12; associations and foundations under art. 3:47 and 3:51 above their thresholds (`csa-depot`) | nothing: every Belgian company is listed, because a company records its legal form as free text and no size |
| `BE-VAT-CLIENT-LISTING` | the taxable person identified for VAT, Code de la TVA art. 53quinquies and arrêté royal n° 23 (`ar-23-listing`) | `filed_by: vat_identified` — a company that records a VAT number; one that records none does not see it |

| Form | Period | Due | Source |
|---|---|---|---|
| `BE-ANNUAL-ACCOUNTS`, the deposit of the annual accounts | the company's financial year | the last day of the seventh month after its close (`months: 6`) | Code des sociétés et des associations, art. 3:1, 3:10 and 3:12 (`csa-depot`); the National Bank's « When to file? » (`bnb-delai-depot`) |
| `BE-VAT-CLIENT-LISTING`, the annual customer listing | the calendar year (`period_anchor_month: 1`) | 31 March of the next year (`months: 2`) | Code de la TVA, art. 53quinquies; arrêté royal n° 23 du 9 décembre 2009 (`ar-23-listing`) |

| Not carried | Why |
|---|---|
| The deposit within thirty days of the approval, when that comes before the seventh month | It depends on the date of the general meeting, a fact of each company; the calendar shows the outer limit. |
| Who deposits the annual accounts | Every company of the pack is listed. The legal forms that deposit, and the thresholds above which an association or a foundation does (art. 3:47 and 3:51), are facts a company does not record in a form the calendar can read: its legal form is free text and its size is not recorded. A sole trader, or an association below the thresholds, sees a deposit it does not owe, and its accountant answers for it. |
| Who among the companies identified for VAT is dispensed from the listing | The calendar reads the VAT number and nothing more: a company identified for VAT whose supplies the Code dispenses from the listing is still listed. |
| A postponement the administration grants for a given year (the listing of 2025 was moved to 30 April 2026) | A decision of one year, not a rule; the calendar keeps the legal date. |
| The listing's replacement by e-reporting from 2028 | No text in force yet (section *Fiscalisation / e-reporting*); the form gets a `valid_to` when one is published. |
| The corporate income tax return (model 275.1) | Its date is fixed every year by the administration's notice — the last day of the seventh month after the close for most financial years, a set day in October for a year closed on 31 December — and no stable rule of law was read to carry. |
| The confirmation of the register of beneficial owners (UBO) | Its date counts from a fact of each company, the anniversary of its last confirmation, which no form of a pack can carry. |

