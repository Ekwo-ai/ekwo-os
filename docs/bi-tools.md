# Read the books from a BI tool

A controller who builds dashboards in a BI tool or a spreadsheet can plug it
straight into the books: the tool's own PostgreSQL connector, a login of its
own, and a handful of views that hold one row per fact with columns named for
a person. Nothing is exported and nothing is copied; the dashboard reads the
same rows the reports read.

The views are read-only, and the login that reads them reads nothing else: no
table, no function of the books, and only the companies it was given. They
answer that login only: a person signed in, or a machine key presented over
the API, reads nothing through them — they read the tables under their
policies, and the reports.

## What a figure read here equals

Each view reads the tables the reports read, with the same filter, so a total
read through a view is the figure the screens, the command line and the MCP
server give for the same company and period. `tests/reporting_views.test.ts`
and `modules/budgets/tests/reporting_lines.test.ts` hold each one to its
reader:

| Read through | Equals |
|---|---|
| `reporting_entry_lines`, debit and credit per account over a period | `trial_balance()` — `ekwo balance` |
| `reporting_entry_lines`, the lines of a period | `journal_book()` — `ekwo journal` |
| `reporting_entry_lines`, `amount_open` of the receivable or payable lines up to a day, by how late `due_date` is | `aged_balance()` — `ekwo aged` |
| `reporting_analytic_shares`, per value of one axis | `analytic_report()` — `ekwo analytic report` |
| `budgets.reporting_lines` joined to `reporting_entry_lines` as below | `budgets.variance()` |
| `reporting_documents`, `amount_residual` of the invoices still unpaid, per side and currency | `owed_on_documents()` — the MCP tool `owed_on_documents` |
| `reporting_bank_lines`, the lines whose `state` is `pending`, counted per company | `pending_bank_lines` of `portfolio_lines()` — the MCP tool `portfolio_lines` |
| `reporting_document_lines`, `amount_untaxed` summed per document | `amount_untaxed` of that document in `reporting_documents` |
| `reporting_document_lines`, the sales on an account, credit notes subtracted | that account in `trial_balance()`, for documents in the company's currency |

Only posted entries are there. A draft is not a line of the books until it is
posted, and a reversal is a posted entry like any other, as in every report.

## The views

All in the schema `ekwo`, except the budget lines, which belong to the
`budgets` module and live in its schema. Amounts are in the currency of the
company, given by `currency_code`. Identifiers (`…_id`) are what the views join
on; codes and names are what a person reads.

### `ekwo.reporting_entry_lines` — one row per posted line

| Column | What it holds |
|---|---|
| `entry_line_id` | The line |
| `company_id`, `company_name`, `currency_code` | The company, and the currency of `debit`, `credit` and `balance` |
| `fiscal_year_id`, `fiscal_year_name` | The financial year the entry belongs to |
| `journal_id`, `journal_code`, `journal_name` | The journal |
| `entry_id`, `entry_number`, `entry_date`, `entry_kind` | The entry; `entry_kind` is `normal`, `opening` or `closing` |
| `reference`, `entry_description`, `document_id` | The entry's reference and description, and the document it books, if any |
| `line_sequence`, `line_label` | The order of the line in its entry, and its label |
| `account_id`, `account_code`, `account_name`, `account_type`, `account_group` | The account; `account_group` is `asset`, `liability`, `equity`, `income`, `expense` or `off_balance` |
| `contact_id`, `contact_name` | The customer or supplier, when the line names one |
| `debit`, `credit` | The amounts of the line |
| `balance` | Debit minus credit: the signed amount, positive for a debit |
| `matching_number` | The matching the line is part of, if any |
| `due_date` | The day the line falls due, or the day of its entry when it names none; empty on an account whose lines are never matched |
| `amount_open` | The part of `balance` no matching has settled, signed like it; empty on an account whose lines are never matched |

The aged balance of the customers today — with the payments nobody matched yet
and the opening balances, which no invoice carries:

```sql
select contact_name,
       sum(amount_open) filter (where current_date - due_date <= 0) as not_due,
       sum(amount_open) filter (where current_date - due_date between 1 and 30) as days_1_30,
       sum(amount_open) filter (where current_date - due_date between 31 and 60) as days_31_60,
       sum(amount_open) filter (where current_date - due_date between 61 and 90) as days_61_90,
       sum(amount_open) filter (where current_date - due_date > 90) as days_over_90,
       sum(amount_open) as total
  from ekwo.reporting_entry_lines
 where account_type = 'asset_receivable' and entry_date <= current_date and amount_open <> 0
 group by 1
 order by 1;
```

For the suppliers, `account_type = 'liability_payable'` and the sign turned
around. For another day, put it in place of `current_date`: as in `ekwo aged`,
what was matched since is counted as matched.

### `ekwo.reporting_analytic_shares` — one row per share of a line on an axis

The lines the analytic report reads: income and expense outside the closing
entry, and fixed assets in ordinary entries. A line split 60 / 40 between two
projects gives two rows on the project axis. The part of a line that no value
of an axis carries is one more row of that axis, with no value and
`is_assigned` false — a line split nowhere on an axis has exactly that row, at
100 %. So the rows of one axis always add up to the lines, and *which expense
lines carry no analytic code* is a filter:

```sql
select l.entry_date, l.account_code, l.line_label, s.amount
  from ekwo.reporting_analytic_shares s
  join ekwo.reporting_entry_lines l using (entry_line_id)
 where s.axis_code = '<axis>' and s.report_group = 'expense' and not s.is_assigned;
```

| Column | What it holds |
|---|---|
| `entry_line_id`, `company_id`, `entry_date`, `fiscal_year_id`, `entry_kind` | The line, as in `reporting_entry_lines` |
| `account_id`, `account_code` | Its account |
| `report_group` | `income`, `expense` or `fixed_assets`: the column of the analytic report the line counts in |
| `axis_id`, `axis_code`, `axis_name` | The axis |
| `value_id`, `value_code`, `value_name` | The value; empty for the unassigned part |
| `percentage` | The share of the line, out of 100 |
| `amount` | The amount of the share, signed like `balance`: an income share is negative |
| `is_assigned` | False for the part no value of the axis carries |

### `ekwo.reporting_documents` — one row per posted invoice or credit note

Sales and purchases, with what each customer was invoiced, what each supplier
billed and what is still left to pay. Drafts and cancelled documents are not
there: neither is in the books. Unlike the other views, amounts are in the
currency of the **document**; `exchange_rate` turns them into the company's,
and the entry the document booked is in `reporting_entry_lines` (`entry_id`,
or `document_id` there).

What customers still owe, invoice by invoice, by how late:

```sql
select contact_name, document_number, due_date, currency_code, amount_residual,
       current_date - due_date as days_late
  from ekwo.reporting_documents
 where side = 'sale' and document_type = 'sale_invoice'
   and payment_state in ('not_paid', 'partially_paid')
 order by due_date;
```

| Column | What it holds |
|---|---|
| `document_id`, `company_id`, `company_name` | The document and its company |
| `side` | `sale` or `purchase` |
| `document_type` | `sale_invoice`, `sale_credit_note`, `purchase_invoice` or `purchase_credit_note` |
| `document_number`, `supplier_reference` | Its number, and the supplier's own reference on a purchase |
| `document_date`, `accounting_date`, `due_date` | The date it bears, the date it is booked on, the date it falls due |
| `contact_id`, `contact_name` | The customer or supplier |
| `currency_code`, `company_currency_code`, `exchange_rate` | The currency of the amounts, the company's, and the rate between them |
| `amount_untaxed`, `amount_tax`, `amount_total` | Before tax, the tax, and the total |
| `amount_paid`, `amount_residual` | What was paid against it, and what is left to pay |
| `payment_state` | `not_paid`, `partially_paid`, `paid`, `overpaid` or `reversed` |
| `credited_document_id` | On a credit note, the invoice it names |
| `entry_id` | The entry it booked |

### `ekwo.reporting_document_lines` — one row per line of an invoice or credit note

What was sold, of which product, to which customer, at which price — and the
same of what was bought. The lines of the documents `reporting_documents`
holds, and of those alone; a section or a note carries no amount and is not a
row. Amounts are in the currency of the document, as there: join on
`document_id` to read its `exchange_rate`. A credit note's lines are positive,
as the credit note is, so a figure of sales subtracts them.

Sales by product and by customer, month by month:

```sql
select date_trunc('month', document_date) as month, product_code, contact_name, currency_code,
       sum(case when document_type = 'sale_credit_note' then -amount_untaxed
                else amount_untaxed end) as sold
  from ekwo.reporting_document_lines
 where side = 'sale'
 group by 1, 2, 3, 4
 order by 1, 2, 3;
```

| Column | What it holds |
|---|---|
| `document_line_id`, `document_id`, `company_id`, `company_name` | The line, its document in `reporting_documents`, and its company |
| `side`, `document_type`, `document_number` | As on the document |
| `document_date`, `accounting_date` | The date the document bears, and the date it is booked on |
| `contact_id`, `contact_name` | The document's customer or supplier |
| `line_sequence`, `line_name` | The order of the line in its document, and its wording |
| `product_id`, `product_code`, `product_name` | The product, when the line names one |
| `quantity`, `unit_code` | How many, and of what unit (UN/ECE Recommendation 20, `C62` is one) |
| `unit_price`, `discount_percent`, `amount_untaxed` | The price of one unit, the discount off the line, and the line's amount before tax |
| `currency_code`, `company_currency_code`, `exchange_rate` | The currency of the amounts, the company's, and the rate between them |
| `account_id` | The account the line is booked on, in `reporting_accounts` |
| `tax_id`, `tax_code`, `vat_category`, `vat_rate` | The tax, and the category and rate the line was issued with |

### `ekwo.reporting_bank_lines` — one row per bank statement line

What came in and went out of each bank account, and which movements the books
have already matched. A line is there once, under the first statement that
brought it, however later statements overlap it. `amount` is signed, positive
is money in, in the line's own currency. A reconciled line names the entry that
settled it, in `reporting_entry_lines`.

The movement of each account, month by month, and what is still to match:

```sql
select bank_account_name, date_trunc('month', transaction_date) as month,
       sum(amount) as movement,
       sum(amount) filter (where state = 'pending') as still_to_match
  from ekwo.reporting_bank_lines
 group by 1, 2
 order by 1, 2;
```

| Column | What it holds |
|---|---|
| `bank_line_id`, `company_id`, `company_name` | The line and its company |
| `bank_account_id`, `bank_account_name`, `account_id` | The bank account, and its account in `reporting_accounts` |
| `statement_id`, `statement_name`, `statement_date` | The statement that brought it, when it came from one |
| `line_sequence` | Its place in that statement |
| `transaction_date`, `value_date` | The day of the movement, and its value date |
| `amount`, `currency_code`, `company_currency_code` | The signed amount, its currency, and the company's |
| `description`, `counterpart_name`, `reference`, `structured_reference` | What the bank says about it |
| `contact_id`, `contact_name` | The contact it was put on |
| `state` | `pending` (still to reconcile), `reconciled` or `ignored` |
| `entry_id` | On a reconciled line, the entry that settled it |

### The dimensions

| View | Columns |
|---|---|
| `ekwo.reporting_accounts` | `account_id`, `company_id`, `account_code`, `account_name`, `account_type`, `account_group`, `parent_account_id`, `deprecated` |
| `ekwo.reporting_fiscal_years` | `fiscal_year_id`, `company_id`, `fiscal_year_name`, `start_date`, `end_date`, `is_closed` |
| `ekwo.reporting_analytic_axes` | `axis_id`, `company_id`, `axis_code`, `axis_name`, `active` |
| `ekwo.reporting_analytic_values` | `value_id`, `company_id`, `axis_id`, `axis_code`, `value_code`, `value_name`, `parent_value_id`, `active` |

### `budgets.reporting_lines` — one row per budget line

`budget_line_id`, `company_id`, `budget_id`, `budget_code`, `budget_name`,
`budget_state` (`draft`, `approved` or `closed`), `fiscal_year_id`,
`account_id`, `account_code`, `account_name`, `account_group`,
`period_start`, `period_end`, `amount`, `note`. The amount is stated the way a
business says it: an income account's plan is positive. Present when the
company has the `budgets` module enabled.

Actual against budget is one join on the account and the period. The figure
`budgets.variance()` gives takes a budget line only when its whole period is
inside the one asked, counts ordinary entries only (`entry_kind = 'normal'`,
so the closing does not erase the year), and turns an income account's
balance around:

```sql
with planned as (
  select account_id, account_code, account_group, sum(amount) as budget
    from budgets.reporting_lines
   where budget_id = '<budget>' and period_start >= '<from>' and period_end <= '<to>'
   group by 1, 2, 3)
select p.account_code, p.budget,
       coalesce((select sum(l.balance) from ekwo.reporting_entry_lines l
                  where l.account_id = p.account_id and l.entry_kind = 'normal'
                    and l.entry_date between '<from>' and '<to>'), 0)
       * case when p.account_group = 'income' then -1 else 1 end as actual
  from planned p;
```

## Create the login and give it its companies

Three steps. The first needs the database password of the project; the second
is done by somebody who may issue keys in each company the login is to read.

**1. The login.** In the SQL editor of the project, or `psql` connected as
`postgres`:

```sql
create role bi_reader login password '<a long random password>' in role ekwo_reporting;
alter role bi_reader set default_transaction_read_only = on;
alter role bi_reader set statement_timeout = '60s';
```

`ekwo_reporting` is the role the views are granted to, and the only thing the
login is a member of. The timeout stops a report that runs away after a
minute, so a heavy dashboard never holds the database the books are kept in;
raise it for a login whose reports are known to need more.

**2. A read-only key for that login, in each company it reads.** A login reads
every company in which a live key was issued for it, with that key's
capabilities: `entries.read` and `settings.read` for the lines, the analytic
shares and the dimensions, `contacts.read` for the contacts' names,
`documents.read` for the invoices, credit notes and their lines,
`products.read` for the products' codes and names, `bank.read` for the bank
lines, `budgets.read` for the budget lines.

```sh
ekwo use "<company>"
ekwo key create "BI tool" --database-role bi_reader \
  --capability entries.read --capability settings.read \
  --capability contacts.read --capability documents.read \
  --capability products.read --capability bank.read --capability budgets.read
```

The MCP tool `create_api_key` takes the same `database_role`. Repeat it in
each company the login is to read. Nothing is stored on the login, and nothing
is to be kept: the views show a session of `bi_reader` the companies of the
live keys issued for it, from the moment it connects. The key is never
presented: `use_api_key()`, the door a key goes through over the API, refuses
it (`api_key_bound_to_login`).

The login is the one the session connected as (`session_user`), so a `set
role` to another role neither gives a company nor takes one away. The views
ask one function, `reporting_companies()`, which reads nothing a session can
write: a login that writes `request.jwt.claims` with somebody's id, or
`ekwo.api_key` with the hash of a key, reads exactly what it read before. A
key is issued only for a login that is a member of `ekwo_reporting` and may
not act as the owner of the schema (`database_role_not_reporting`), and only
by somebody who may issue that key.

**3. Check it.** Connected as `bi_reader`:

```sql
select company_name, count(*) from ekwo.reporting_entry_lines group by 1;
```

The companies of its keys, and no other. A login with no key, or whose keys
were withdrawn or have expired, reads empty views: it sees nothing rather than
everything.

**Take a company back** by withdrawing its key (`revoke_api_key()`), which
empties the views of that company for the login at once. **Take the login
back** with `drop role bi_reader`, after withdrawing its keys: a key names the
login, and a login created later under the same name would hold it.

### What the grant does not do

- **The key's issuer bounds it.** A key never reads more than the person who
  issued it holds today; if that person leaves the company, the login reads
  nothing of it until a new key is issued.
- **Its use is not stamped.** A key held by a login is resolved inside the
  read, which may run read-only, so its `last_used_at` stays empty. The
  database's own connection log says when the login connected.

## Connect the tool

The tool connects to the **session pooler** of the project, the same address
`ekwo init` asks for (Connect → Session pooler in the dashboard): a host such
as `aws-1-<region>.pooler.supabase.com`, port `5432`, database `postgres`. On
the pooler the user name carries the project: `bi_reader.<project ref>`.

### Power BI Desktop

1. **Get data → PostgreSQL database.**
2. **Server**: `aws-1-<region>.pooler.supabase.com:5432`; **Database**:
   `postgres`. Choose **Import** for a dashboard refreshed on a schedule, or
   **DirectQuery** to read the books live.
3. **Credentials**: the **Database** tab, user `bi_reader.<project ref>` and
   its password.
4. In the **Navigator**, tick the `ekwo.reporting_*` views (and
   `budgets.reporting_lines`), then **Load**. They are the only objects the
   login can read.
5. In the **Model** view, relate the lines to the dimensions by their
   identifiers: `account_id` to `reporting_accounts`, `fiscal_year_id` to
   `reporting_fiscal_years`, `entry_line_id` from `reporting_analytic_shares`
   to `reporting_entry_lines`, `value_id` to `reporting_analytic_values`,
   `entry_id` from `reporting_documents` and from `reporting_bank_lines` to
   `reporting_entry_lines`, `document_id` from `reporting_document_lines` to
   `reporting_documents`.

### Excel

On Windows, in Excel for Microsoft 365:

1. **Data → Get Data → From Database → From PostgreSQL Database.**
2. **Server**: `aws-1-<region>.pooler.supabase.com:5432`; **Database**:
   `postgres`.
3. **Database** credentials: `bi_reader.<project ref>` and its password.
4. In the **Navigator**, pick a view and **Load** it into a sheet, or
   **Transform Data** to filter a company or a period first. **Data → Refresh
   All** reads the books again.

Any other tool with a PostgreSQL connector connects the same way: host, port,
database, user and password, and the views above.
