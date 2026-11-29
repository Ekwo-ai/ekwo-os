-- Ekwo OS — a filing period starts in the month the company says.
--
-- A cadence has been a number of months anchored on 1 January since
-- `20260921145412`: a bimonth runs January–February, March–April…, a quarter
-- January–March, a year January–December. That is the law's anchoring in most
-- countries, and the packs wrote down where it is not the company's:
--
-- - Zimbabwe registers a Category A operator on two-month periods that run
--   December–January, February–March…, and a Category B operator on
--   January–February, March–April… (Value Added Tax Act [Chapter 23:12],
--   section 27). The category is a fact about the operator, which ZIMRA gives
--   it at registration.
-- - France's annual return CA12E is filed by a company on the simplified
--   regime whose financial year is not the calendar year, for that year
--   (CGI, article 287, 3).
--
-- In both the cadence is the same as the form's and only the month its periods
-- start in differs, and it is the company's answer, as the cadence is.
--
-- **One column on the row that already holds the cadence.**
-- `company_filing_periods.anchor_month`, 1 to 12, default 1: the month one of
-- the company's periods of that form starts in. Every row written before this
-- file reads 1, the anchoring it always had, so no calendar moves.
--
-- **The period of a day reads it.** `declaration_period_start()` takes the
-- anchor as a third argument, 1 when it is not given, so every call written
-- before this file keeps its answer: a December-anchored bimonth that a day of
-- January falls in started on 1 December of the year before.
-- `upcoming_filings()` builds each form's periods from its row's anchor, and
-- the periodic return nobody wrote a cadence for stays on January.
--
-- What `vat_return()` refuses is unchanged. Its guard names a pair of dates
-- the wrong cadence only when they are a whole period anchored on January; a
-- period that starts in another month is not one, and is computed as asked.

-- ---------------------------------------------------------------------------
-- The month a company's periods of a form start in
-- ---------------------------------------------------------------------------

alter table ekwo.company_filing_periods
  add column if not exists anchor_month smallint not null default 1;

alter table ekwo.company_filing_periods
  drop constraint if exists company_filing_periods_anchor_month_is_a_month;
alter table ekwo.company_filing_periods
  add constraint company_filing_periods_anchor_month_is_a_month
  check (anchor_month between 1 and 12);

comment on column ekwo.company_filing_periods.anchor_month is
  'The month one of this company''s periods of the form starts in, 1 to 12: 12 for a two-month period that runs December–January, February–March, 7 for a year that runs July to June. 1, the default, is the calendar year''s anchoring every period had before. Read by upcoming_filings() through declaration_period_start().';

-- ---------------------------------------------------------------------------
-- The first day of a period, from its anchor
-- ---------------------------------------------------------------------------
--
-- Dropped and created with the anchor last and defaulted, so the calls of two
-- arguments — `declaration_period_of()` and every reader of a cadence written
-- before — resolve to it and answer what they answered.

drop function if exists ekwo.declaration_period_start(ekwo.declaration_period, date);

create function ekwo.declaration_period_start(
  p_period       declaration_period,
  p_day          date,
  p_anchor_month smallint default 1
)
returns date
language sql
immutable
set search_path = ekwo, pg_temp
as $$
  select (date_trunc('month', p_day)
          - make_interval(months =>
              ((extract(month from p_day)::integer - p_anchor_month)
                 % declaration_period_months(p_period)
               + declaration_period_months(p_period))
              % declaration_period_months(p_period)))::date;
$$;

comment on function ekwo.declaration_period_start(declaration_period, date, smallint) is
  'The first day of the period of this cadence a day falls in, for periods that start in p_anchor_month (1, January, when not given): anchored on January a bimonth starts in January, March, May…, a four-month period in January, May or September, a half-year in January or July; anchored on December a bimonth starts in December, February, April…, so the period of 15 January 2027 started on 1 December 2026.';

revoke execute on function ekwo.declaration_period_start(declaration_period, date, smallint) from public, anon;
grant execute on function ekwo.declaration_period_start(declaration_period, date, smallint) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The calendar, on each form's anchor
-- ---------------------------------------------------------------------------
--
-- Replaced whole, with the body of `20261127070000`; what changes is the
-- anchor `forms` carries and `periods` starts from.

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
    -- files even when nobody has written a cadence down for it — on the
    -- calendar year's anchoring, since nobody said another.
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
           coalesce(
             (select p.anchor_month from company_filing_periods p
               where p.company_id = p_company_id
                 and p.report_code = periodic_return_code(p_company_id)),
             1::smallint)
     where periodic_return_code(p_company_id) is not null
  ),
  periods as (
    select f.report_code,
           g.start::date as period_start,
           (g.start + make_interval(months => declaration_period_months(f.cadence))
            - interval '1 day')::date as period_end
    from forms f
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
  'What this company has to file and pay on account between two dates: the periods its cadences produce — any whole number of months, starting in the month company_filing_periods.anchor_month gives for the form, January where it gives none — the day each is due where the pack says, and the declaration already prepared or sent against it; and the instalments its scheme asks for, one row each with instalment set to its sequence and the month it falls due in as its period. report_name is the official name of the form and report_short_name how the accountants of the country name it, null where the pack does not say. payment_due_date is the day the tax of the period is paid where the pack names one apart from the day the form is filed, and null where it names none — the form then names one day, due_date — and on an instalment, whose due_date is already a payment. The periodic return is left out of the periods a regime of turnover_tax_regimes that replaces VAT covers entirely, and a form is left out of the periods the company''s VAT scheme does not file it in. Read-only; sending the reminder is somebody else''s job, because a reminder needs a channel and somebody to operate it.';

revoke execute on function ekwo.upcoming_filings(uuid, date, date) from public, anon;
grant execute on function ekwo.upcoming_filings(uuid, date, date) to authenticated, service_role;

-- The revoke every file of this directory ends with, and the Data API told
-- the functions are there.
revoke execute on all functions in schema ekwo from public;

notify pgrst, 'reload schema';
