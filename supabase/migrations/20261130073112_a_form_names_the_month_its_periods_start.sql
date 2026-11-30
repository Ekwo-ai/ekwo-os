-- Ekwo OS — a form names the month its periods start.
--
-- Since `20261129070000` a company says the month its periods of a form start
-- in, `company_filing_periods.anchor_month`, for the case where that month is
-- the company's own: Zimbabwe's Category A, a French CA12E on a financial
-- year that is not the calendar year.
--
-- Some forms start their periods in another month for every filer. New York
-- State's sales tax quarters run March to May, June to August, September to
-- November and December to February; the instructions ST-100-I (3/26) print
-- the first quarter of the 2027 sales tax year as 1 March 2026 through
-- 31 May 2026. That month is a fact about the form, written once in the pack,
-- and no company should have to type it.
--
-- **One column on the form.** `tax_report_templates.period_anchor_month`,
-- 1 to 12, default 1: every form written before this file reads January, the
-- anchoring it always had. A pack writes it only on a form that names one.
--
-- **The company's answer stays the company's.** `company_filing_periods.anchor_month`
-- loses its default and may be null: null is "the form's month", which is
-- what every row written without one — by `ekwo init`, by the mirror of
-- `companies.vat_period` — now means. The rows already there keep the month
-- they hold; they were all written against forms anchored on January, so no
-- calendar moves.
--
-- **The calendar reads the company, then the form, then January.**
-- `upcoming_filings()` is replaced whole, with the body of `20261129070000`;
-- what changes is where each form's anchor comes from.
--
-- Smallest change: one column, one nullable column, one function replaced.

-- ---------------------------------------------------------------------------
-- The month a form's periods start in
-- ---------------------------------------------------------------------------

alter table ekwo.tax_report_templates
  add column if not exists period_anchor_month smallint not null default 1;

alter table ekwo.tax_report_templates
  drop constraint if exists tax_report_templates_period_anchor_month_is_a_month;
alter table ekwo.tax_report_templates
  add constraint tax_report_templates_period_anchor_month_is_a_month
  check (period_anchor_month between 1 and 12);

comment on column ekwo.tax_report_templates.period_anchor_month is
  'The month one of this form''s periods starts in for every filer, 1 to 12: 3 for New York State''s sales tax quarters, March to May. 1, the default, is the calendar year''s anchoring. A company that starts its periods in another month says so on company_filing_periods.anchor_month. Written by the pack; read by upcoming_filings().';

-- ---------------------------------------------------------------------------
-- The company's month, where it has one
-- ---------------------------------------------------------------------------

alter table ekwo.company_filing_periods
  alter column anchor_month drop default;
alter table ekwo.company_filing_periods
  alter column anchor_month drop not null;

comment on column ekwo.company_filing_periods.anchor_month is
  'The month one of this company''s periods of the form starts in, 1 to 12, where it is the company''s own: 12 for a two-month period that runs December–January, February–March, 7 for a year that runs July to June. Null, the default, is the month the form names (tax_report_templates.period_anchor_month), January for most. Read by upcoming_filings() through declaration_period_start().';

-- ---------------------------------------------------------------------------
-- The calendar, on the company's month, then the form's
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
  ),
  -- The month each form's periods start in: the company's answer where it
  -- gave one, the form's otherwise, January where neither says.
  anchored as (
    select f.report_code,
           f.cadence,
           coalesce(f.anchor_month, n.period_anchor_month, 1::smallint) as anchor_month
      from forms f
      left join lateral (
        select t.period_anchor_month
          from tax_report_templates t
          join companies c on c.id = p_company_id
         where t.code = f.report_code
           and t.country in (c.fiscal_country, c.country)
         order by (t.country = c.fiscal_country) desc
         limit 1
      ) n on true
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
  'What this company has to file and pay on account between two dates: the periods its cadences produce — any whole number of months, starting in the month company_filing_periods.anchor_month gives for the form, else the month the form itself names (tax_report_templates.period_anchor_month), else January — the day each is due where the pack says, and the declaration already prepared or sent against it; and the instalments its scheme asks for, one row each with instalment set to its sequence and the month it falls due in as its period. report_name is the official name of the form and report_short_name how the accountants of the country name it, null where the pack does not say. payment_due_date is the day the tax of the period is paid where the pack names one apart from the day the form is filed, and null where it names none — the form then names one day, due_date — and on an instalment, whose due_date is already a payment. The periodic return is left out of the periods a regime of turnover_tax_regimes that replaces VAT covers entirely, and a form is left out of the periods the company''s VAT scheme does not file it in. Read-only; sending the reminder is somebody else''s job, because a reminder needs a channel and somebody to operate it.';

revoke execute on function ekwo.upcoming_filings(uuid, date, date) from public, anon;
grant execute on function ekwo.upcoming_filings(uuid, date, date) to authenticated, service_role;

-- The revoke every file of this directory ends with, and the Data API told
-- the functions are there.
revoke execute on all functions in schema ekwo from public;

notify pgrst, 'reload schema';
