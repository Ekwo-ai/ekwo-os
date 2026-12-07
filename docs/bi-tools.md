# Read the books from a BI tool

A controller who builds dashboards in a BI tool or a spreadsheet can plug it
straight into the books: the tool's own PostgreSQL connector, a login of its
own, and a handful of views that hold one row per fact with columns named for
a person. Nothing is exported and nothing is copied; the dashboard reads the
same rows the reports read.

The views are read-only, and the login that reads them reads nothing else: no
table, no function of the books, and only the company it was given.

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
| `reporting_analytic_shares`, per value of one axis | `analytic_report()` — `ekwo analytic report` |
| `budgets.reporting_lines` joined to `reporting_entry_lines` as below | `budgets.variance()` |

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

## Create the login and give it a company

Three steps, by somebody who administers the company and holds the database
password of the project.

**1. A read-only key of the company.** A login reads the company of the
machine key it holds, with that key's capabilities: `entries.read` and
`settings.read` for the lines, the analytic shares and the dimensions,
`contacts.read` for the contacts' names, `budgets.read` for the budget lines.

```sh
ekwo use "<company>"
ekwo key create "BI tool" --capability entries.read --capability settings.read \
  --capability contacts.read --capability budgets.read
```

Note the key's prefix (`ekwo key list` shows it again); the secret is not
needed for what follows.

**2. The login.** In the SQL editor of the project, or `psql` connected as
`postgres`:

```sql
create role bi_reader login password '<a long random password>' in role ekwo_reporting;
alter role bi_reader set default_transaction_read_only = on;

do $$
begin
  execute format('alter role bi_reader set ekwo.api_key = %L',
                 (select key_hash from ekwo.api_keys where prefix = '<the key prefix>'));
end;
$$;
```

`ekwo_reporting` is the role the views are granted to, and the only thing the
login is a member of. The last statement makes every session of the login
present the key, by its stored hash; the hash is not the secret, and the
secret is never typed here.

**3. Check it.** Connected as `bi_reader`:

```sql
select company_name, count(*) from ekwo.reporting_entry_lines group by 1;
```

One company, the one of the key. A login with no key, or whose key was
withdrawn or has expired, reads empty views: it sees nothing rather than
everything.

**Take it back** by withdrawing the key (`revoke_api_key()`), which empties
the views for that login at once, or with `drop role bi_reader`.

### What today's grant does not do

- **One company per login.** A key belongs to one company, so a login reads
  one company. A controller of several companies uses one login for each.
- **The hash is visible to other logins of the same database.** Role settings
  are readable by every role, and a login that knows a key's hash can present
  it in its own session. Give the BI logins of one installation the same
  trust, or keep to one.
- **The key's issuer bounds it.** A key never reads more than the person who
  issued it holds today; if that person leaves the company, the login reads
  nothing until a new key is issued.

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
   to `reporting_entry_lines`, `value_id` to `reporting_analytic_values`.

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
