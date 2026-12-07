-- Ekwo OS — one line of a firm's cockpit, read in one call.
--
-- A firm's cockpit draws one line per company of its portfolio: what falls
-- due, when the books were last written to, the drafts waiting to be posted,
-- the bank lines still to reconcile, and the figures of the financial year.
-- Read one question at a time, that is seven requests per company, and the
-- counts were made by downloading identifiers. `portfolio_lines()` answers
-- the whole line in one call, every company of the portfolio in one answer,
-- counted by the database.
--
-- **Which companies.** The portfolio of decision 0040: the companies on
-- which the caller holds `filings.read`, at the moment of the call. A
-- person's session gets each of them; a machine key gets the one company it
-- was issued on. `p_company_ids` narrows the answer to some of them, so that
-- a large installation is read in slices, each under the statement timeout.
--
-- **Built on what exists.** The filings are `portfolio_upcoming_filings()`,
-- which takes the same narrowing (section 1); the figures are
-- `financial_analysis()`; the counts are `count(*)` on the tables, under
-- row level security. A column whose capability the caller does not hold
-- on a company is null — never zero, which would say "nothing waiting".
--
-- **Which financial year.** The year that holds `p_on`; failing that, the
-- latest that started before it; failing that, the latest of all. It is read
-- from its first day to `p_on` while it runs, and to its last day otherwise.

-- ---------------------------------------------------------------------------
-- 1. The calendar of the portfolio, narrowed to some companies
-- ---------------------------------------------------------------------------

-- The same function with one more argument, which defaults to every company:
-- a call with two dates is answered as before.
drop function ekwo.portfolio_upcoming_filings(date, date);

create function ekwo.portfolio_upcoming_filings(
  p_from        date,
  p_to          date,
  p_company_ids uuid[] default null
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
       and (p_company_ids is null or c.id = any (p_company_ids))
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

comment on function ekwo.portfolio_upcoming_filings(date, date, uuid[]) is
  'What falls due between two dates in every company the caller holds filings.read on, and in no other — narrowed to p_company_ids when given, every company of the portfolio when null: the periods, the obligations of the year and the instalments upcoming_filings() produces, kept when the day they are due is in the window, with the official and the short name of each form and, where the pack names one apart, the day the tax of the period is paid (payment_due_date; a row is in the window by the day it is filed). Every company of the portfolio is in the answer at least once, and a row without a date says why in `reason` — no_deadline_rule where the pack names no day for the form, nothing_due where nothing of the company falls in the window, no_form where the installation carries no return for it. instalment is set on a payment on account and null on a return. Invoker: it reads what the caller could have read company by company.';

revoke execute on function ekwo.portfolio_upcoming_filings(date, date, uuid[]) from public, anon;
grant execute on function ekwo.portfolio_upcoming_filings(date, date, uuid[]) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. portfolio_lines — the whole line of each company
-- ---------------------------------------------------------------------------

create function ekwo.portfolio_lines(
  p_from        date,
  p_to          date,
  p_on          date,
  p_company_ids uuid[] default null
)
returns table (
  company_id         uuid,
  company_name       text,
  currency_code      text,
  last_entry_at      timestamptz,
  last_change_at     timestamptz,
  drafts             bigint,
  pending_bank_lines bigint,
  fiscal_year_name   text,
  fiscal_year_start  date,
  read_to            date,
  analysis           jsonb,
  filings            jsonb
)
language plpgsql
stable
security invoker
set search_path = ekwo, pg_temp
as $$
begin
  if p_from is null or p_to is null or p_on is null then
    raise exception 'invalid_date: the window of the filings and the day the portfolio is read on are required';
  end if;

  return query
  with filings as (
    select f.company_id,
           f.company_name,
           jsonb_agg(to_jsonb(f) - 'company_id' - 'company_name' - 'sequence' order by f.sequence) as rows
      from portfolio_upcoming_filings(p_from, p_to, p_company_ids)
             with ordinality as f(company_id, company_name, report_code, period_start, period_end,
                                  due_date, state, filing_id, reason, instalment, report_name,
                                  report_short_name, payment_due_date, sequence)
     group by f.company_id, f.company_name
  )
  select c.id,
         f.company_name,
         c.currency_code::text,
         case when has_capability(c.id, 'entries.read') then
           (select max(e.updated_at) from entries e where e.company_id = c.id)
         end,
         (select max(a.occurred_at) from audit_log a where a.company_id = c.id),
         case when has_capability(c.id, 'documents.read') then
           (select count(*) from documents d
             where d.company_id = c.id
               and d.state = 'draft'
               and d.doc_type in ('sale_invoice', 'sale_credit_note', 'purchase_invoice', 'purchase_credit_note'))
         end,
         case when has_capability(c.id, 'bank.read') then
           (select count(*) from bank_transactions b
             where b.company_id = c.id and b.state = 'pending')
         end,
         y.name,
         y.start_date,
         y.read_to,
         case when y.name is not null and has_capability(c.id, 'entries.read') then
           (select jsonb_agg(to_jsonb(a) - 'sequence' order by a.sequence)
              from financial_analysis(c.id, y.start_date, y.read_to)
                     with ordinality as a(aggregate, amount, accounts, source, sequence))
         end,
         coalesce(f.rows, '[]'::jsonb)
    from filings f
    join companies c on c.id = f.company_id
    left join lateral (
      select fy.name,
             fy.start_date,
             case when fy.start_date <= p_on and p_on < fy.end_date then p_on else fy.end_date end as read_to
        from fiscal_years fy
       where fy.company_id = c.id
       order by (fy.start_date <= p_on and p_on <= fy.end_date) desc,
                (fy.start_date <= p_on) desc,
                fy.start_date desc
       limit 1
    ) y on true
   order by f.company_name, c.id;
end;
$$;

comment on function ekwo.portfolio_lines(date, date, date, uuid[]) is
  'One line per company of the caller''s portfolio — the companies it holds filings.read on, narrowed to p_company_ids when given — in one call: the company''s currency_code; last_entry_at, when an entry was last written (null without entries.read); last_change_at, the last event of its audit trail; drafts, the invoices and credit notes in draft, and pending_bank_lines, the bank lines still to reconcile, both counted by the database and null without documents.read and bank.read; the financial year read — the one holding p_on, else the latest that started before it, else the latest — by fiscal_year_name, fiscal_year_start and read_to (p_on while the year runs, its last day otherwise); analysis, the rows of financial_analysis() over that year to read_to, in their order (null without entries.read or without a year); filings, the rows of portfolio_upcoming_filings() between p_from and p_to for the company, in their order, the form named. Invoker: it reads what the caller could have read company by company.';

revoke execute on function ekwo.portfolio_lines(date, date, date, uuid[]) from public, anon;
grant execute on function ekwo.portfolio_lines(date, date, date, uuid[]) to authenticated, service_role;

-- The revoke every file of this directory ends with, and the Data API told
-- the functions are there.
revoke execute on all functions in schema ekwo from public;

notify pgrst, 'reload schema';
