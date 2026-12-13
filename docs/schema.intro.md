# Schema

This page shows you how your company's data is laid out in the database, and
the rules the database itself enforces on it. The reference half is generated
from the migrations, so it always matches what the database holds. Regenerate
it with `node scripts/generate-schema-doc.mjs`.

## Shape

One installation belongs to one customer. The instance is the tenant, so
tables carry no `tenant_id`, and `instance` records the tenant in a single row
written by the installer.

```
instance                                 one row: who installed it, where, which edition
instance_admins                          instance administrators
companies ─┬─ company_members            who may read or write, in four presets
           ├─ fiscal_years               periods, open or closed
           ├─ accounts                   chart of accounts, eighteen types
           ├─ journals ── journal_sequences
           ├─ contacts                   customers, suppliers, employees
           ├─ taxes ── tax_postings      ledger account and VAT box, per tax
           ├─ entries ── entry_lines     the ledger; the lines carry the truth
           ├─ documents ── document_lines invoices, credit notes, quotes
           ├─ payments                   money in and out
           ├─ reconciliations            bilateral matching, by amount
           ├─ bank_accounts ── bank_statements ── bank_transactions
           ├─ analytic_axes ── analytic_values ── entry_line_analytics
           └─ attachments                files; an invoice's piece on its document
```

Reference data sits outside any company: `currencies`, the instance-wide
rows of `currency_rates` (those with no `company_id`; a row that names a
company is that company's own rate, read by its ledger's readers), and the
four template tables plus `country_defaults` that
`install_country_template()` copies into a new company.

## Six rules the schema enforces

1. **Amounts are positive.** `entry_lines` refuses a negative debit or credit
   and refuses a line carrying both. A reversal flips the side.
2. **A posted entry balances.** A check constraint on `entries`, with
   `total_debit` and `total_credit` maintained from the lines by trigger.
3. **Totals are derived.** `document_lines.amount_untaxed` is generated;
   document and entry totals are maintained by trigger; `documents.amount_paid`
   is recomputed from the matching on the third-party lines. You key in none
   of them.
4. **A locked period refuses writes.** Triggers on `entries` and
   `entry_lines` consult `companies.lock_date`, `companies.tax_lock_date` and
   `fiscal_years.is_closed`. Matching stays allowed. A closed year is
   reopened by `reopen_fiscal_year()`; a year under a final close
   (`fiscal_years.finally_closed_at`) is never reopened or changed, by anybody.
5. **A third-party account is reconcilable.** A check constraint refuses an
   `asset_receivable` or `liability_payable` account that is not.
6. **Every table has row level security.** At instance level, a row in
   `instance_admins` creates companies and invites members. Per company, `company_members` gives `viewer` read, `client`
   read and the right to hand a piece over, `accountant` write, and `owner`
   administration of the company and its members. An
   instance administrator can see the list of companies and invite people
   into them; they cannot read a ledger they were not invited to.
7. **The instance row is a singleton.** A primary key of `1` and a check
   constraint make a second row impossible.
8. **A piece goes on its document.** An invoice, a credit note or a receipt
   is attached to the document (`attachments.entity_type = 'document'`). An
   entry that a document posted refuses a file and names the document to use;
   an entry no document posted keeps its own piece (decision 0069).
9. **A tax lands by its code.** A document line carries its
   base and names its tax (`document_lines.tax_id`); the posting writes the
   tax on the account the tax points to (`tax_postings`). A line put on such
   an account is refused (`tax_account_on_a_line`), with the taxes that land
   there named; the credit note of a document that already carries one copies
   it, so the document can still be undone (decision 0083).

## Registration is opt-in

`instance.contact_email` and `instance.registered_at` are empty on a fresh
install. Only `register_instance()`, called by the operator, writes them;
`unregister_instance()` empties them again, and no code in this repository
reads them. Community works unregistered, forever. `instance.edition` records
whether Ekwo operates the installation; it gates nothing here.

## Account types

Eighteen values, grouped by the prefix before the first underscore, which is
what `internal_group` derives:

| Group | Types |
|---|---|
| `asset` | `asset_receivable`, `asset_cash`, `asset_current`, `asset_prepayments`, `asset_fixed`, `asset_non_current` |
| `liability` | `liability_payable`, `liability_credit_card`, `liability_current`, `liability_non_current` |
| `equity` | `equity`, `equity_retained` |
| `income` | `income`, `income_other` |
| `expense` | `expense`, `expense_direct_cost`, `expense_depreciation` |
| `off_balance` | `off_balance` |

`carries_forward` is generated too: true for everything except the income and
expense types.

## How a tax lands

A tax says how much. Its postings say where.

For each tax and each document kind (`invoice` or `credit_note`), `tax_postings`
holds at most one `base` posting and any number of `tax` postings. Each one
carries a `factor_percent`, a ledger account (for tax postings) and a
`declaration_box` with its own `box_factor_percent` — and, beside it,
`declaration_boxes`, every box the form prints that one amount in. It is almost
always the single box `declaration_box` names, and it is longer on a form that
shows one figure in boxes that are not sums of one another.

`post_document()` applies them:

- the base amount goes to the account of the document line, and picks up the
  box of the base posting — one line and one box, whatever the form does with
  the figure afterwards: `tax_return()` is what reads the list and sums the
  line into each box of it;
- for each tax posting, `round(tax x |factor| / 100, 2)` goes to that
  posting's account — on the same side as the base when `factor_percent` is
  positive, on the opposite side when it is negative;
- the declaration box receives `round(tax x box_factor / 100, 2)`,
  independently of which side the ledger amount landed on.

A Belgian purchase of goods from another Member State of the European Union at 21 % is therefore four rows:

| kind | type | factor | account | box | box factor |
|---|---|---|---|---|---|
| invoice | base | 100 | — | 86 | 100 |
| invoice | tax | 100 | 411000 recoverable | 59 | 100 |
| invoice | tax | −100 | 451000 payable | 55 | 100 |

which books `604 debit 1000 / 411 debit 210 / 451 credit 210 / 440 credit 1000`,
fills boxes 86, 59 and 55, and leaves the supplier owed 1 000. The ledger and
the return say the same thing, because they are the same rows.

## Posting a document

`post_document(document_id)` in order:

1. refuses a document that is already posted, cancelled, empty, or a quote;
2. refuses a tax that is not in force on the accounting date, or a
   fixed-amount tax;
3. checks the period is open;
4. writes one base line per `(account, tax)` pair;
5. writes the tax lines, grouping the basis per tax and rounding once;
6. writes the third-party counterpart as the difference of everything above,
   with `date_maturity` from the due date or the contact's payment terms;
7. raises if that counterpart disagrees with the document total by more than
   half a cent — the ledger is right by construction, so the header is what is
   wrong;
8. numbers and posts the entry, and points the document at it.

## Settling a statement line

`settle_from_bank_statement(transaction, line_ids, amounts, extra_lines)` books a
bank statement line as the payment it is and matches it against the open
items named, in one entry. `amounts` says how much settles each item, in the
order named; left out, the items are settled oldest first — in full when
there are extra lines. `extra_lines` are
what the money is net of or carries besides — the fee a payment provider kept
from a payout, the charges of a bank, a small difference — as
`{account, amount, tax?, description?}`, by code, a positive amount a charge
(debited), a tax inside the amount and booked from the postings of a purchase
invoice. The line balances to the cent: money in is the items less the extra
lines, money out the items plus them, and `settlement_unbalanced` names the
difference otherwise. A payout of 97.00 for an invoice of 100.00 is

| account | debit | credit |
|---|---|---|
| bank | 97.00 | |
| customer | | 100.00 |
| fee | 3.00 | |

with the customer line matched against the invoice. Extra lines alone settle a
bank charge that pays no item.

