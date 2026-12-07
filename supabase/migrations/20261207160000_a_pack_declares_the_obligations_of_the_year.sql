-- Ekwo OS — a pack declares the obligations of the year.
--
-- The calendar (`upcoming_filings()`, and `portfolio_upcoming_filings()` over
-- it) lists the returns a company files: the forms it records a cadence for in
-- `company_filing_periods` and its periodic return. A company also has
-- obligations of the year that are not tax returns over its postings: the
-- deposit of its annual accounts, a yearly listing of its customers, a return
-- of its income. Three things kept a pack from declaring them:
--
--   * **A day several months after the period.** `deadline_after_period()`
--     reads the month that follows the period, plus up to sixty days. A
--     deposit due seven months after the close of the financial year, or a
--     listing due at the end of the third month, is neither.
--   * **A form every company files.** A form entered the calendar through a
--     row of `company_filing_periods` or a VAT scheme. An obligation of every
--     company of a country has no row to write.
--   * **A period that is the company's financial year.** Every cadence was
--     anchored on the month the company or the form names.
--
-- So, additive, and no country named:
--
--   * `tax_report_templates.deadline_months`, 0 by default: the months the
--     rule is read after. `last_day_of_month_after_period` with 6 is the last
--     day of the seventh month after the period. `filing_deadline()` reads it;
--     `deadline_after_period()` is unchanged, because a rule reads only the
--     month of the date it is given.
--   * The role `obligation`: a form every company of the pack's country files
--     without a row of its own, on the form's default cadence. Its periods
--     start in the month the form names (`period_anchor_month`), and where the
--     form names none — the column may now be null on an obligation, and only
--     there — in the month the company's financial year starts, read from
--     `fiscal_years`. A company that writes a row of `company_filing_periods`
--     for the form keeps its own answer. A company with no financial year
--     yet has no period to anchor, and the obligation waits for one.
--   * `tax_report_templates.filed_by`: who among those companies files the
--     obligation, from a closed vocabulary the pack picks from. Null is every
--     company of the country; `vat_identified` is a company that records a
--     VAT number (`companies.vat_number`), the one fact a company records
--     today that says it is identified for VAT — a yearly listing of
--     customers is filed by those and no other. A legal form or a size is
--     not a value of the vocabulary: a company records its legal form as
--     free text and no size at all, so a pack says in its README what the
--     calendar cannot tell rather than approximating it.
--   * A form without boxes is a deposit or a listing filed elsewhere: nothing
--     in the schema asked for boxes, the pack format did. `vat_return()` of
--     such a form answers no line.
--   * `upcoming_filings()` is replaced whole, with one more branch in
--     `forms`. `portfolio_upcoming_filings()` keeps its signature and its
--     answer and looks back as far as the longest `deadline_months` asks.
--
-- **An older installation reads its calendar as before.** The seed of a pack
-- writes a form that uses any of this inside a guard that runs only where
-- `deadline_months` exists, so a pack keeps its `schema_min` and loads on a
-- schema from before this file without those rows.
--
-- Smallest change: two columns' constraints, two columns, two functions
-- replaced with the same signatures.

-- ---------------------------------------------------------------------------
-- 1. The months a deadline is read after
-- ---------------------------------------------------------------------------

alter table ekwo.tax_report_templates
  add column if not exists deadline_months smallint not null default 0;

alter table ekwo.tax_report_templates
  drop constraint if exists tax_report_templates_deadline_months_shape;
alter table ekwo.tax_report_templates
  add constraint tax_report_templates_deadline_months_shape check (
    deadline_months between 0 and 24
    and (deadline_months = 0
         or deadline_rule in ('day_of_month_after_period', 'last_day_of_month_after_period'))
  );

comment on column ekwo.tax_report_templates.deadline_months is
  'Months added to the end of the period before deadline_rule is read: 0, the default, is the month that follows the period; 6 with last_day_of_month_after_period is the last day of the seventh month after it — a deposit of annual accounts due seven months after the close of the financial year. Only beside a rule that produces a date. Written by the pack; read by filing_deadline().';

-- ---------------------------------------------------------------------------
-- 2. An obligation of the companies of the country
-- ---------------------------------------------------------------------------

alter table ekwo.tax_report_templates
  drop constraint if exists tax_report_templates_role;
alter table ekwo.tax_report_templates
  add constraint tax_report_templates_role check (role in ('periodic', 'annual', 'obligation'));

comment on column ekwo.tax_report_templates.role is
  'What the form is to the companies that file it, from packs/<cc>/tax_report.json: periodic, the return the tax postings are for; annual, a return filed once a year beside it or instead of it under a scheme that says so; obligation, a form the companies of the country file — every one, or those filed_by names — a deposit of annual accounts, a yearly listing — on the form''s default cadence, with no row of company_filing_periods and often no boxes. Null where the pack carries one form and says nothing, which is_periodic_return already answers; when set it agrees with is_periodic_return.';

-- The month an obligation's periods start in may be the company's: null.
alter table ekwo.tax_report_templates
  alter column period_anchor_month drop not null;

alter table ekwo.tax_report_templates
  drop constraint if exists tax_report_templates_anchor_or_financial_year;
alter table ekwo.tax_report_templates
  add constraint tax_report_templates_anchor_or_financial_year check (
    period_anchor_month is not null or role = 'obligation'
  );

comment on column ekwo.tax_report_templates.period_anchor_month is
  'The month one of this form''s periods starts in for every filer, 1 to 12: 3 for New York State''s sales tax quarters, March to May. 1, the default, is the calendar year''s anchoring. Null only on an obligation, whose periods then start in the month the company''s financial year starts (fiscal_years). A company that starts its periods in another month says so on company_filing_periods.anchor_month. Written by the pack; read by upcoming_filings().';

-- Who among the companies of the country files an obligation.
alter table ekwo.tax_report_templates
  add column if not exists filed_by text;

alter table ekwo.tax_report_templates
  drop constraint if exists tax_report_templates_filed_by;
alter table ekwo.tax_report_templates
  add constraint tax_report_templates_filed_by check (
    filed_by is null or (filed_by in ('vat_identified') and role is not distinct from 'obligation')
  );

comment on column ekwo.tax_report_templates.filed_by is
  'Who among the companies of the country files this obligation, from a closed vocabulary: null, every company; vat_identified, a company that records a VAT number (companies.vat_number) — a yearly listing of customers. Only on a form whose role is obligation. Written by the pack; read by upcoming_filings().';

-- ---------------------------------------------------------------------------
-- 3. The day a form is due, the months after
-- ---------------------------------------------------------------------------

create or replace function ekwo.filing_deadline(
  p_company_id  uuid,
  p_report_code text,
  p_period_end  date
)
returns date
language sql
stable
security invoker
set search_path = ekwo, pg_temp
as $$
  -- The rule reads only the month of the date it is given, so the months are
  -- added to the end of the period and the day of that month does not matter.
  select deadline_after_period(t.deadline_rule, t.deadline_day, t.deadline_plus_days,
                               (p_period_end + make_interval(months => t.deadline_months))::date)
  from tax_report_templates t
  join companies c on c.id = p_company_id
  where t.code = p_report_code
    and t.country in (c.country, c.fiscal_country)
    and t.deadline_rule is not null
  limit 1;
$$;

comment on function ekwo.filing_deadline(uuid, text, date) is
  'When a form of a period closed on this date has to be filed: the rule of the pack (deadline_rule, deadline_day, deadline_plus_days) read deadline_months months after the end of the period, through deadline_after_period(). Null where the pack names no day.';

revoke execute on function ekwo.filing_deadline(uuid, text, date) from public, anon;
grant execute on function ekwo.filing_deadline(uuid, text, date) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. The calendar, with the obligations of every company
-- ---------------------------------------------------------------------------

create or replace function ekwo.upcoming_filings(
  p_company_id uuid,
  p_from       date,
  p_to         date
)
returns table (
  report_code       text,
  period_start      date,
  period_end        date,
  due_date          date,
  state             tax_filing_state,
  filing_id         uuid,
  instalment        smallint,
  report_name       text,
  report_short_name text,
  payment_due_date  date
)
language sql
stable
security invoker
set search_path = ekwo, pg_temp
as $$
  with forms as (
    -- Every form this company has a cadence for, and the periodic return it
    -- files even when nobody has written a cadence down for it.
    select p.report_code, p.period as cadence, p.anchor_month
      from company_filing_periods p
     where p.company_id = p_company_id
    union
    select periodic_return_code(p_company_id),
           coalesce(
             (select p.period from company_filing_periods p
               where p.company_id = p_company_id
                 and p.report_code = periodic_return_code(p_company_id)),
             (select t.period_default from tax_report_templates t
               join companies c on c.id = p_company_id
              where t.code = periodic_return_code(p_company_id)
                and t.country in (c.country, c.fiscal_country))),
           (select p.anchor_month from company_filing_periods p
             where p.company_id = p_company_id
               and p.report_code = periodic_return_code(p_company_id))
     where periodic_return_code(p_company_id) is not null
    union
    -- The obligations of every company of the country, on the form's
    -- cadence, from the month the form names or the month the company's
    -- financial year starts. A row of the company's own is read above.
    select t.code,
           coalesce(t.period_default, t.periods[1]),
           coalesce(t.period_anchor_month,
                    (select extract(month from y.start_date)::smallint
                       from fiscal_years y
                      where y.company_id = p_company_id
                      order by (y.start_date <= p_to) desc, y.start_date desc
                      limit 1))
      from tax_report_templates t
      join companies c on c.id = p_company_id
     where t.role = 'obligation'
       and t.country in (c.country, c.fiscal_country)
       -- Only the companies the pack says file it.
       and (t.filed_by is null
            or (t.filed_by = 'vat_identified' and nullif(btrim(c.vat_number), '') is not null))
       and not exists (select 1 from company_filing_periods p
                        where p.company_id = p_company_id
                          and p.report_code = t.code)
  ),
  -- The month each form's periods start in: the company's answer where it
  -- gave one, the form's otherwise, January where neither says. An
  -- obligation that found no month — no financial year yet — has no period.
  anchored as (
    select f.report_code,
           f.cadence,
           coalesce(f.anchor_month, n.period_anchor_month, 1::smallint) as anchor_month
      from forms f
      left join lateral (
        select t.period_anchor_month, t.role
          from tax_report_templates t
          join companies c on c.id = p_company_id
         where t.code = f.report_code
           and t.country in (c.fiscal_country, c.country)
         order by (t.country = c.fiscal_country) desc
         limit 1
      ) n on true
     where f.anchor_month is not null or n.role is distinct from 'obligation'
  ),
  periods as (
    select f.report_code,
           g.start::date as period_start,
           (g.start + make_interval(months => declaration_period_months(f.cadence))
            - interval '1 day')::date as period_end
    from anchored f
    cross join lateral generate_series(
      declaration_period_start(f.cadence, p_from, f.anchor_month)::timestamp,
      p_to::timestamp,
      make_interval(months => declaration_period_months(f.cadence))
    ) as g(start)
    where f.cadence is not null
  ),
  returns as (
    select p.report_code,
           p.period_start,
           p.period_end,
           filing_deadline(p_company_id, p.report_code, p.period_end) as due_date,
           f.state,
           f.id as filing_id,
           null::smallint as instalment,
           payment_deadline(p_company_id, p.report_code, p.period_end) as payment_due_date
    from periods p
    left join tax_filings f
      on f.company_id = p_company_id
     and f.report_code = p.report_code
     and f.period_start = p.period_start
     and f.period_end = p.period_end
     and f.state <> 'superseded'
    -- A company under a regime that replaces VAT for the whole period does not
    -- file the periodic VAT return of that period.
    where not (p.report_code is not distinct from periodic_return_code(p_company_id)
               and coalesce('vat'::tax_kind = any ((turnover_tax_regime_at(p_company_id, p.period_start)).replaces), false)
               and coalesce('vat'::tax_kind = any ((turnover_tax_regime_at(p_company_id, p.period_end)).replaces), false))
      -- Nor a form its scheme does not file.
      and vat_scheme_files(p_company_id, p.report_code, p.period_end)
  ),
  -- The instalments of every year the window touches, from the scheme the
  -- company is on at the end of that year.
  years as (
    select g.y::date as year_start, (g.y + interval '1 year' - interval '1 day')::date as year_end
      from generate_series(date_trunc('year', p_from), p_to::timestamp, interval '1 year') as g(y)
  ),
  instalments as (
    select i.report_code,
           i.due_month as period_start,
           (i.due_month + interval '1 month' - interval '1 day')::date as period_end,
           i.due_date,
           null::tax_filing_state as state,
           null::uuid as filing_id,
           i.sequence as instalment,
           null::date as payment_due_date
      from years y
      cross join lateral instalment_plan(p_company_id, y.year_start, y.year_end) i
     where (i.due_month + interval '1 month' - interval '1 day')::date >= p_from
       and i.due_month <= p_to
       and coalesce(i.reason, '') <> 'below_minimum'
  ),
  listed as (
    select * from returns
    union all
    select * from instalments
  )
  -- The names of the form, from the company's fiscal country first.
  select l.report_code,
         l.period_start,
         l.period_end,
         l.due_date,
         l.state,
         l.filing_id,
         l.instalment,
         n.name,
         n.short_name,
         l.payment_due_date
    from listed l
    left join lateral (
      select t.name, t.short_name
        from tax_report_templates t
        join companies c on c.id = p_company_id
       where t.code = l.report_code
         and t.country in (c.fiscal_country, c.country)
       order by (t.country = c.fiscal_country) desc
       limit 1
    ) n on true
   order by 3, 1, 7 nulls first;
$$;

comment on function ekwo.upcoming_filings(uuid, date, date) is
  'What this company has to file and pay on account between two dates: the periods its cadences produce — any whole number of months, starting in the month company_filing_periods.anchor_month gives for the form, else the month the form itself names (tax_report_templates.period_anchor_month), else January — and the periods of every obligation of its country it files (role obligation: a deposit of accounts, a yearly listing; filed_by vat_identified, only where it records a VAT number), on the form''s cadence, starting in the month the form names or else in the month its financial year starts; the day each is due where the pack says, and the declaration already prepared or sent against it; and the instalments its scheme asks for, one row each with instalment set to its sequence and the month it falls due in as its period. report_name is the official name of the form and report_short_name how the accountants of the country name it, null where the pack does not say. payment_due_date is the day the tax of the period is paid where the pack names one apart from the day the form is filed, and null where it names none — the form then names one day, due_date — and on an instalment, whose due_date is already a payment. The periodic return is left out of the periods a regime of turnover_tax_regimes that replaces VAT covers entirely, and a form is left out of the periods the company''s VAT scheme does not file it in. Read-only; sending the reminder is somebody else''s job, because a reminder needs a channel and somebody to operate it.';

revoke execute on function ekwo.upcoming_filings(uuid, date, date) from public, anon;
grant execute on function ekwo.upcoming_filings(uuid, date, date) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. The portfolio looks back as far as the longest deadline
-- ---------------------------------------------------------------------------

create or replace function ekwo.portfolio_upcoming_filings(
  p_from date,
  p_to   date
)
returns table (
  company_id        uuid,
  company_name      text,
  report_code       text,
  period_start      date,
  period_end        date,
  due_date          date,
  state             tax_filing_state,
  filing_id         uuid,
  reason            text,
  instalment        smallint,
  report_name       text,
  report_short_name text,
  payment_due_date  date
)
language sql
stable
security invoker
set search_path = ekwo, pg_temp
as $$
  with portfolio as (
    select c.id, c.name
      from companies c
     where has_capability(c.id, 'filings.read')
  ),
  -- A return is due in the month that follows its period, or deadline_months
  -- later, plus the days an administration grants. So the periods that can
  -- fall due from `p_from` on ended at most two months, the longest
  -- deadline_months and the most days before it, and the calendar of a
  -- company is asked for once, from there.
  reach as (
    select (p_from - interval '2 month'
            - make_interval(months => coalesce(max(t.deadline_months), 0))
            - make_interval(days => coalesce(max(t.deadline_plus_days), 0)))::date as start
      from tax_report_templates t
  ),
  listed as (
    select p.id as company_id, u.*
      from portfolio p
      cross join reach r
      cross join lateral upcoming_filings(p.id, r.start, p_to) u
     where case
             when u.due_date is not null then u.due_date between p_from and p_to
             else u.period_end < p_to
                  and (date_trunc('month', u.period_end + interval '2 month')
                       - interval '1 day')::date >= p_from
           end
  )
  select p.id,
         p.name,
         l.report_code,
         l.period_start,
         l.period_end,
         l.due_date,
         l.state,
         l.filing_id,
         case
           when l.company_id is not null and l.due_date is null then 'no_deadline_rule'
           when l.company_id is not null then null
           when periodic_return_code(p.id) is null
                and not exists (select 1 from company_filing_periods f
                                 where f.company_id = p.id) then 'no_form'
           else 'nothing_due'
         end,
         l.instalment,
         l.report_name,
         l.report_short_name,
         l.payment_due_date
    from portfolio p
    left join listed l on l.company_id = p.id
   order by l.due_date nulls last, l.period_end nulls last, p.name, p.id, l.report_code, l.instalment nulls first;
$$;

comment on function ekwo.portfolio_upcoming_filings(date, date) is
  'What falls due between two dates in every company the caller holds filings.read on, and in no other: the periods, the obligations of the year and the instalments upcoming_filings() produces, kept when the day they are due is in the window, with the official and the short name of each form and, where the pack names one apart, the day the tax of the period is paid (payment_due_date; a row is in the window by the day it is filed). Every company of the portfolio is in the answer at least once, and a row without a date says why in `reason` — no_deadline_rule where the pack names no day for the form, nothing_due where nothing of the company falls in the window, no_form where the installation carries no return for it. instalment is set on a payment on account and null on a return. Invoker: it reads what the caller could have read company by company.';

revoke execute on function ekwo.portfolio_upcoming_filings(date, date) from public, anon;
grant execute on function ekwo.portfolio_upcoming_filings(date, date) to authenticated, service_role;

-- The revoke every file of this directory ends with, and the Data API told
-- the functions are there.
revoke execute on all functions in schema ekwo from public;

notify pgrst, 'reload schema';
