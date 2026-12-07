-- Ekwo — the `budgets` module: its lines, as rows a reporting tool reads.
--
-- The socle gives a BI tool the posted lines and the chart
-- (`20261207160216_reporting_views.sql`) and a role, `ekwo_reporting`, that
-- reads them and nothing else. A budget is the other half of the first
-- report a controller draws, actual against plan, so this module adds its
-- lines beside them, in its own schema: one row per budget line, carrying the
-- account it plans, so that actual against budget is one join on
-- `account_id` and the period.
--
-- The rows are those `budgets.variance()` adds up as its `budget`, and the
-- companies those where a key issued for the reading login holds
-- `budgets.read` (`ekwo.reporting_companies()`, as the socle's reporting
-- views ask) and the module is enabled. Read with the owner's rights, like
-- the socle's reporting views, so the role needs no right on the table; and,
-- like them, read only by an `ekwo_reporting` login.
--
-- Additive: one view and its grants.

do $$
begin
  if to_regclass('ekwo.reporting_entry_lines') is null
     or to_regprocedure('ekwo.reporting_companies(text)') is null
     or not exists (select 1 from pg_roles where rolname = 'ekwo_reporting') then
    raise exception 'socle_too_old: the budgets module needs socle migration 20261207160216 (reporting_views). Run ekwo migrate first.';
  end if;
end;
$$;

create view budgets.reporting_lines
  with (security_barrier = true) as
select l.id                 as budget_line_id,
       l.company_id,
       b.id                 as budget_id,
       b.code               as budget_code,
       b.name               as budget_name,
       b.state::text        as budget_state,
       b.fiscal_year_id,
       l.account_id,
       a.code               as account_code,
       a.name               as account_name,
       a.internal_group     as account_group,
       l.period_start,
       l.period_end,
       l.amount,
       l.note
  from budgets.lines l
  join budgets.budgets b on b.id = l.budget_id and b.company_id = l.company_id
  join ekwo.accounts a on a.id = l.account_id
 where l.company_id = any ((select ekwo.reporting_companies('budgets.read'))::uuid[])
   and exists (select 1 from ekwo.company_modules m
                where m.company_id = l.company_id and m.module_code = 'budgets');

comment on view budgets.reporting_lines is
  'One row per budget line: the account it plans, the period, the amount in the company''s currency, stated as a business says it — an income account''s plan is positive. The lines budgets.variance() sums as its budget. Rows of the companies where a key issued for the reading login holds budgets.read and the module is enabled.';

revoke all on table budgets.reporting_lines from public, anon, authenticated, service_role;
grant usage on schema budgets to ekwo_reporting;
grant select on table budgets.reporting_lines to ekwo_reporting;
