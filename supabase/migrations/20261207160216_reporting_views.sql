-- Ekwo OS — the books, as rows a reporting tool reads.
--
-- A controller builds dashboards in a BI tool or a spreadsheet, and those
-- tools connect to Postgres with a login and run SELECT. The tables of the
-- socle are internal, and their row level security asks who signed in to the
-- API, which a database login is not. This file gives such a tool a contract
-- of its own: six read-only views, one row per fact, columns named for a
-- person, and one role, `ekwo_reporting`, that may read them and nothing else.
--
-- **One question, one answer.** Every view reads the tables the reports read,
-- with the same filter:
--
-- - `reporting_entry_lines` is the journal book: the posted lines, as
--   `journal_book()` and `trial_balance()` read them (`state = 'posted'`,
--   nothing else left out — a reversal is a posted entry like any other). Its
--   debit and credit, summed over a period, are those two readers' figures;
-- - `reporting_analytic_shares` is what `analytic_report()` adds up: the
--   lines of income and expense outside the closing, and the fixed-asset
--   lines of ordinary entries, split by value — plus, per line and per axis,
--   the part no value carries, which the report calls *unassigned*. Summed
--   per axis it gives the report's total;
-- - `reporting_accounts`, `reporting_fiscal_years`, `reporting_analytic_axes`
--   and `reporting_analytic_values` are the dimensions those rows join on.
--
-- **Which companies.** A view is read with its owner's rights, so the role
-- that reads it needs no right on any table, and each view filters on the
-- companies the caller may read, with the helper the policies of the same
-- tables use: `companies_with_capability()`. Lines and analytic shares need
-- `entries.read` and `settings.read`, as `analytic_report()` does and as
-- `journal_book()` does through the policies of `accounts` and `journals`;
-- a contact's name needs `contacts.read`, as it does under the policy of
-- `contacts`; the dimensions need `settings.read`. A caller who holds nothing
-- sees no row — a login granted the role and nothing else reads empty views.
-- What makes a login hold something on a company is a machine key of that
-- company presented in its session (`ekwo.api_key`), and nothing new:
-- capabilities, withdrawal, expiry and the issuer's ceiling are the key's.
--
-- `security_barrier` keeps a condition the caller writes from being evaluated
-- before the company filter, so no function of the caller sees a row of a
-- company it was not given.
--
-- Additive: six views, one role, their grants. No table, no column, and no
-- function changes; nothing a client reads today moves. A view holds on to
-- the columns it reads: a later migration that drops or retypes one of them
-- drops these views first and creates them again after, as
-- `20261123203000` does for the document views.

-- ---------------------------------------------------------------------------
-- 1. The role a reporting tool logs in under
--
-- No login of its own: an operator creates the login a tool uses and makes it
-- a member (`create role … login … in role ekwo_reporting`). Created once per
-- cluster; a database that already has it keeps it as it is.
-- ---------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'ekwo_reporting') then
    create role ekwo_reporting nologin;
  end if;
end;
$$;

comment on role ekwo_reporting is
  'Ekwo OS: reads the reporting views (ekwo.reporting_*, budgets.reporting_lines) and nothing else. A BI login is made a member of it; which companies it sees is the key presented in its session.';

grant usage on schema ekwo to ekwo_reporting;

-- ---------------------------------------------------------------------------
-- 2. The posted lines
-- ---------------------------------------------------------------------------

create view ekwo.reporting_entry_lines
  with (security_barrier = true) as
select l.id                 as entry_line_id,
       e.company_id,
       co.name              as company_name,
       co.currency_code,
       e.fiscal_year_id,
       fy.name              as fiscal_year_name,
       e.journal_id,
       j.code               as journal_code,
       j.name               as journal_name,
       e.id                 as entry_id,
       e.number             as entry_number,
       e.entry_date,
       e.kind::text         as entry_kind,
       e.reference,
       e.description        as entry_description,
       e.document_id,
       l.sequence           as line_sequence,
       l.name               as line_label,
       l.account_id,
       a.code               as account_code,
       a.name               as account_name,
       a.account_type::text as account_type,
       a.internal_group     as account_group,
       l.contact_id,
       ct.name              as contact_name,
       l.debit,
       l.credit,
       l.balance,
       l.matching_number
  from ekwo.entries e
  join ekwo.entry_lines l on l.entry_id = e.id and l.company_id = e.company_id
  join ekwo.companies co on co.id = e.company_id
  join ekwo.journals j on j.id = e.journal_id
  join ekwo.accounts a on a.id = l.account_id
  left join ekwo.fiscal_years fy on fy.id = e.fiscal_year_id
  left join ekwo.contacts ct
         on ct.id = l.contact_id
        and ct.company_id = any ((select ekwo.companies_with_capability('contacts.read'))::uuid[])
 where e.state = 'posted'
   and e.company_id = any ((select ekwo.companies_with_capability('entries.read'))::uuid[])
   and e.company_id = any ((select ekwo.companies_with_capability('settings.read'))::uuid[]);

comment on view ekwo.reporting_entry_lines is
  'One row per line of a posted entry — the lines journal_book() and trial_balance() read, drafts left out. debit and credit are in the company''s currency (currency_code); balance is debit minus credit, the signed amount. entry_kind is normal, opening or closing. Rows of the companies where the caller holds entries.read and settings.read; contact_name needs contacts.read.';

-- ---------------------------------------------------------------------------
-- 3. The analytic shares of those lines
--
-- One row per share a line carries on an axis, and one more per line and per
-- axis for the part no value of that axis carries (`value_id` null,
-- `is_assigned` false) — a line split nowhere on an axis has exactly that
-- row, at 100 %. So the rows of one axis add up to the lines in scope,
-- whatever their split, and "which lines carry no code" is a filter.
-- ---------------------------------------------------------------------------

create view ekwo.reporting_analytic_shares
  with (security_barrier = true) as
with scope as (
  select l.id as entry_line_id, l.company_id, e.entry_date, e.fiscal_year_id,
         e.kind::text as entry_kind, l.account_id, a.code as account_code,
         -- The group analytic_report() sorts a line into.
         case when a.internal_group in ('income', 'expense') then a.internal_group
              else 'fixed_assets' end as report_group,
         l.balance
    from ekwo.entry_lines l
    join ekwo.entries e on e.id = l.entry_id
    join ekwo.accounts a on a.id = l.account_id
   where e.state = 'posted'
     and ((a.internal_group in ('income', 'expense') and e.kind <> 'closing')
          or (a.account_type = 'asset_fixed' and e.kind = 'normal'))
     and l.company_id = any ((select ekwo.companies_with_capability('entries.read'))::uuid[])
     and l.company_id = any ((select ekwo.companies_with_capability('settings.read'))::uuid[])
)
select s.entry_line_id, s.company_id, s.entry_date, s.fiscal_year_id, s.entry_kind,
       s.account_id, s.account_code, s.report_group,
       x.id as axis_id, x.code as axis_code, x.name as axis_name,
       v.id as value_id, v.code as value_code, v.name as value_name,
       sh.percentage, sh.amount,
       true as is_assigned
  from scope s
  join ekwo.entry_line_analytics sh on sh.entry_line_id = s.entry_line_id
  join ekwo.analytic_values v on v.id = sh.analytic_value_id
  join ekwo.analytic_axes x on x.id = v.axis_id
union all
select s.entry_line_id, s.company_id, s.entry_date, s.fiscal_year_id, s.entry_kind,
       s.account_id, s.account_code, s.report_group,
       x.id, x.code, x.name,
       null, null, null,
       100 - coalesce(sum(sh.percentage), 0),
       s.balance - coalesce(sum(sh.amount), 0),
       false
  from scope s
  join ekwo.analytic_axes x on x.company_id = s.company_id
  left join (ekwo.entry_line_analytics sh
             join ekwo.analytic_values v on v.id = sh.analytic_value_id)
         on sh.entry_line_id = s.entry_line_id and v.axis_id = x.id
 group by s.entry_line_id, s.company_id, s.entry_date, s.fiscal_year_id, s.entry_kind,
          s.account_id, s.account_code, s.report_group, s.balance, x.id, x.code, x.name
having coalesce(sum(sh.percentage), 0) < 100;

comment on view ekwo.reporting_analytic_shares is
  'The lines analytic_report() reads — income and expense outside the closing, fixed assets in ordinary entries — one row per share on an axis, plus one row per line and axis for the part no value carries (value_id null, is_assigned false). amount is signed like balance, debit minus credit; the rows of one axis add up to the lines. Same companies as reporting_entry_lines.';

-- ---------------------------------------------------------------------------
-- 4. The dimensions
-- ---------------------------------------------------------------------------

create view ekwo.reporting_accounts
  with (security_barrier = true) as
select a.id                 as account_id,
       a.company_id,
       a.code               as account_code,
       a.name               as account_name,
       a.account_type::text as account_type,
       a.internal_group     as account_group,
       a.parent_id          as parent_account_id,
       a.deprecated
  from ekwo.accounts a
 where a.company_id = any ((select ekwo.companies_with_capability('settings.read'))::uuid[]);

comment on view ekwo.reporting_accounts is
  'The chart of accounts of each company the caller holds settings.read on. account_group is asset, liability, equity, income, expense or off_balance, the internal_group trial_balance() reports.';

create view ekwo.reporting_fiscal_years
  with (security_barrier = true) as
select f.id         as fiscal_year_id,
       f.company_id,
       f.name       as fiscal_year_name,
       f.start_date,
       f.end_date,
       f.is_closed
  from ekwo.fiscal_years f
 where f.company_id = any ((select ekwo.companies_with_capability('settings.read'))::uuid[]);

comment on view ekwo.reporting_fiscal_years is
  'The financial years of each company the caller holds settings.read on.';

create view ekwo.reporting_analytic_axes
  with (security_barrier = true) as
select x.id   as axis_id,
       x.company_id,
       x.code as axis_code,
       x.name as axis_name,
       x.active
  from ekwo.analytic_axes x
 where x.company_id = any ((select ekwo.companies_with_capability('settings.read'))::uuid[]);

comment on view ekwo.reporting_analytic_axes is
  'The analytic axes (project, cost centre, site…) of each company the caller holds settings.read on.';

create view ekwo.reporting_analytic_values
  with (security_barrier = true) as
select v.id        as value_id,
       v.company_id,
       v.axis_id,
       x.code      as axis_code,
       v.code      as value_code,
       v.name      as value_name,
       v.parent_id as parent_value_id,
       v.active
  from ekwo.analytic_values v
  join ekwo.analytic_axes x on x.id = v.axis_id
 where v.company_id = any ((select ekwo.companies_with_capability('settings.read'))::uuid[]);

comment on view ekwo.reporting_analytic_values is
  'The values of each analytic axis, with the value above them when the axis is a tree, of each company the caller holds settings.read on.';

-- ---------------------------------------------------------------------------
-- 5. Grants
--
-- To the reporting role only. A person reads the tables, under their
-- policies, and the reports; `anon`, `authenticated` and `service_role` get
-- nothing here. Functions called by a view are checked against the reader,
-- so the role is given the one helper the views call.
-- ---------------------------------------------------------------------------

revoke all on table ekwo.reporting_entry_lines     from public, anon, authenticated, service_role;
revoke all on table ekwo.reporting_analytic_shares from public, anon, authenticated, service_role;
revoke all on table ekwo.reporting_accounts        from public, anon, authenticated, service_role;
revoke all on table ekwo.reporting_fiscal_years    from public, anon, authenticated, service_role;
revoke all on table ekwo.reporting_analytic_axes   from public, anon, authenticated, service_role;
revoke all on table ekwo.reporting_analytic_values from public, anon, authenticated, service_role;

grant select on table ekwo.reporting_entry_lines     to ekwo_reporting;
grant select on table ekwo.reporting_analytic_shares to ekwo_reporting;
grant select on table ekwo.reporting_accounts        to ekwo_reporting;
grant select on table ekwo.reporting_fiscal_years    to ekwo_reporting;
grant select on table ekwo.reporting_analytic_axes   to ekwo_reporting;
grant select on table ekwo.reporting_analytic_values to ekwo_reporting;

grant execute on function ekwo.companies_with_capability(text) to ekwo_reporting;
