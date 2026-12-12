-- Ekwo — the `contracts` module: the churn of the contracts, month by month.
--
-- A company that sells by subscription watches two figures each month
-- besides its recurring revenue: how many of its customers left, and how
-- much of its recurring revenue left with the contracts that ended. Both are
-- in the contracts already — their terms and their schedules — and
-- `contracts.churn_by_month()` reads them, as the caller, by the rules the
-- recurring revenue is read by.
--
-- **A month** is a calendar month of the range, read from `period_from` (its
-- first day, or `p_from` in the first month) to `period_to` (its last day,
-- or `p_to` in the last month), as `financial_analysis_by_month()` reads it.
--
-- **Who left.** A customer is under contract on a day where one of its sale
-- contracts is in force — `contracts.in_force_span()`, the definition the
-- parties under contract and the recurring revenue are read by. A customer
-- **lost** in a month was under contract on its first day and is not on the
-- day after its last: a contract that ends on the last day of a month is lost
-- in that month, and a customer who signs another contract in the same month
-- is not lost. A contract lost is read the same way, contract by contract.
--
-- **The aggregates of a month.** With no currency:
--
-- - `customers_at_start`: the distinct customers under contract on its first
--   day;
-- - `customers_lost`: those of them under contract no more the day after its
--   last day;
-- - `customer_churn`: `customers_lost / customers_at_start`, a share rounded
--   to four decimals (0.0250 is 2.5 %), null where nobody was under contract.
--
-- Per currency, never converted — the company's always, 0 where nothing
-- counts — the monthly recurring revenue as `contracts.recurring_revenue()`
-- reads it, through the same `contracts.recurring_yearly()`:
--
-- - `monthly_recurring_revenue_at_start`: on the first day of the month;
-- - `monthly_recurring_revenue_lost`: the part of it the contracts lost in
--   the month brought, as each of them stood on that first day;
-- - `revenue_churn`: `monthly_recurring_revenue_lost /
--   monthly_recurring_revenue_at_start`, a share rounded to four decimals,
--   null where there was none;
-- - `average_revenue_per_customer`: the monthly recurring revenue on the
--   last day of the month divided by the distinct customers whose schedules
--   bring it that day, rounded at the currency's decimals, null where none.
--
-- Amounts are rounded by `ekwo.round_amount()` at the decimals of their
-- currency; the two shares are not amounts, and are rounded to four
-- decimals. A revenue that shrinks or grows while its contract runs — a
-- schedule stopped, an amendment — is not churn: the movements of the
-- recurring revenue are another reading.
--
-- **One rule, read by every figure of the contracts.** What a schedule
-- brings in a year on a day becomes `contracts.recurring_yearly()`, one row
-- per schedule counted and per day asked, with its contract, its party and
-- its currency — the rule `contracts.recurring_revenue()` held inside it,
-- moved out unchanged. `recurring_revenue()` is replaced to sum it, with the
-- same rows as before, and the churn reads the same rows by contract, so that
-- a revenue lost is never figured by a second rule.
--
-- `contracts.require()` answers first, by name: the module off for the
-- company, or the caller without `contracts.read`. The functions are
-- `security invoker`; the policies decide every row.
--
-- Additive: two functions and their grants, and `recurring_revenue()`
-- replaced with the same signature and rows. No table, no column, no index.

create function contracts.recurring_yearly(
  p_company_id uuid,
  p_days       date[]
)
returns table (
  read_on       date,
  contract_id   uuid,
  contact_id    uuid,
  currency_code text,
  yearly        numeric
)
language plpgsql
stable
set search_path = contracts, ekwo, pg_temp
as $$
#variable_conflict use_column
begin
  perform contracts.require(p_company_id, 'contracts.read', 'reading the recurring revenue of the contracts');

  return query
    with days as (
      select distinct d as read_on from unnest(p_days) as d where d is not null
    ),
    schedules as (
      select c.id as contract_id, c.contact_id, c.currency_code::text as currency_code,
             contracts.in_force_span(c) as term,
             s.id as schedule_id, s.frequency, s.quantity, s.unit_price, s.until,
             coalesce((select min(i.period_start) from contracts.issues i
                        where i.schedule_id = s.id and i.company_id = s.company_id), s.next_on) as first_on
        from contracts.contracts c
        join contracts.schedules s on s.contract_id = c.id and s.company_id = c.company_id
       where c.company_id = p_company_id
         and c.direction = 'sale'
    ),
    recurring as (
      -- A one-off — no second period may start — is left out.
      select r.* from schedules r
       where r.term is not null
         and (r.until is null or r.until >= contracts.step(r.first_on, r.frequency, 1))
    )
    select d.read_on, r.contract_id, r.contact_id, r.currency_code,
           case when am.quantity_later then coalesce(am.quantity_then, issued.quantity, r.quantity)
                else r.quantity end
           * case when am.price_later then coalesce(am.price_then, issued.unit_price, r.unit_price)
                  else r.unit_price end
           * case r.frequency when 'weekly' then 52 when 'monthly' then 12 when 'quarterly' then 4 else 1 end
      from days d
      join recurring r
        on r.term @> d.read_on
       and r.first_on <= d.read_on
       and (r.until is null or d.read_on < contracts.step(r.until, r.frequency, 1))
      left join lateral (
        select (array_agg(x.f ->> 'quantity' order by a.effective_on desc, a.number desc)
                  filter (where x.f ? 'quantity' and a.effective_on <= d.read_on))[1]::numeric as quantity_then,
               (array_agg(x.f ->> 'unit_price' order by a.effective_on desc, a.number desc)
                  filter (where x.f ? 'unit_price' and a.effective_on <= d.read_on))[1]::numeric as price_then,
               coalesce(bool_or(x.f ? 'quantity' and a.effective_on > d.read_on), false) as quantity_later,
               coalesce(bool_or(x.f ? 'unit_price' and a.effective_on > d.read_on), false) as price_later
          from contracts.amendments a
          cross join lateral (select a.changes -> 'schedules' -> r.schedule_id::text as f) x
         where a.contract_id = r.contract_id and a.company_id = p_company_id
           and a.kind = 'amendment' and jsonb_typeof(x.f) = 'object'
      ) am on true
      left join lateral (
        -- The product line issue_due() wrote: a heading or a note its
        -- reader added to the draft carries no quantity or price of it.
        select l.quantity, l.unit_price
          from contracts.issues i
          join ekwo.document_lines l on l.document_id = i.document_id and l.company_id = i.company_id
         where i.schedule_id = r.schedule_id and i.company_id = p_company_id and i.period_start <= d.read_on
           and l.line_type = 'product'
         order by i.period_start desc, l.sequence
         limit 1
      ) issued on am.quantity_later or am.price_later;
end;
$$;

comment on function contracts.recurring_yearly(uuid, date[]) is
  'What each schedule of the sale contracts of a company brings in a year on each day asked, before tax, in the currency of its contract, never converted nor rounded: one row per day and schedule counted, with its contract and its party (contact_id). A schedule counts on a day where its contract is in force (contracts.in_force_span()), from its first period to the end of the period that starts on its until; one that issues once is left out. quantity × unit_price brought to twelve months (52 weeks, 12 months, 4 quarters, 1 year); a quantity or a price an amendment changes after the day is read as the latest amendment effective by the day wrote it, else as the schedule invoiced it for its latest period started by the day, else as it stands. The one rule recurring_revenue() and churn_by_month() read. Needs contracts.read.';

create or replace function contracts.recurring_revenue(
  p_company_id uuid,
  p_on         date default null
)
returns table (
  month         date,
  period_from   date,
  period_to     date,
  aggregate     text,
  currency_code text,
  amount        numeric
)
language plpgsql
stable
set search_path = contracts, ekwo, pg_temp
as $$
#variable_conflict use_column
declare
  v_on date := coalesce(p_on, current_date);
begin
  perform contracts.require(p_company_id, 'contracts.read', 'reading the recurring revenue of the contracts');

  return query
    with days as (
      -- The day asked, then the last day of each of the thirteen months.
      select null::date as month, v_on as period_from, v_on as read_on
      union all
      select g.day::date, g.day::date, least((g.day + interval '1 month' - interval '1 day')::date, v_on)
        from generate_series(date_trunc('month', v_on) - interval '12 months', date_trunc('month', v_on),
                             interval '1 month') as g(day)
    ),
    counted as (
      select d.month, d.period_from, d.read_on, y.currency_code, y.yearly
        from days d
        join contracts.recurring_yearly(p_company_id, array(select x.read_on from days x)) y
          on y.read_on = d.read_on
    ),
    currencies as (
      select co.currency_code::text as currency_code from ekwo.companies co where co.id = p_company_id
      union
      select ct.currency_code from counted ct
    ),
    summed as (
      select d.month, d.period_from, d.read_on, cu.currency_code,
             coalesce(sum(ct.yearly), 0) as yearly,
             ekwo.rounding_of(p_company_id, cu.currency_code) as rounding
        from days d
        cross join currencies cu
        left join counted ct
          on ct.read_on = d.read_on and ct.currency_code = cu.currency_code
         and ct.month is not distinct from d.month
       group by d.month, d.period_from, d.read_on, cu.currency_code
    )
    select s.month, s.period_from, s.read_on, 'annual_recurring_revenue'::text, s.currency_code,
           ekwo.round_amount(s.yearly, s.rounding)
      from summed s
    union all
    select s.month, s.period_from, s.read_on, 'monthly_recurring_revenue'::text, s.currency_code,
           ekwo.round_amount(s.yearly / 12, s.rounding)
      from summed s
     order by 1 nulls first, 4, 5;
end;
$$;

revoke execute on function contracts.recurring_yearly(uuid, date[]) from public, anon;
grant execute on function contracts.recurring_yearly(uuid, date[]) to authenticated, service_role;

create function contracts.churn_by_month(
  p_company_id uuid,
  p_from       date,
  p_to         date
)
returns table (
  month         date,
  period_from   date,
  period_to     date,
  aggregate     text,
  currency_code text,
  amount        numeric
)
language plpgsql
stable
set search_path = contracts, ekwo, pg_temp
as $$
#variable_conflict use_column
begin
  perform contracts.require(p_company_id, 'contracts.read', 'reading the churn of the contracts');
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'contracts_invalid_period: the churn is read over a period from its first day to its last, and % to % is not one',
      coalesce(p_from::text, 'nothing'), coalesce(p_to::text, 'nothing')
      using errcode = '22023';
  end if;

  return query
    with months as (
      select g.day::date as month,
             greatest(g.day::date, p_from) as period_from,
             least((g.day + interval '1 month' - interval '1 day')::date, p_to) as period_to
        from generate_series(date_trunc('month', p_from), p_to::timestamp, interval '1 month') as g(day)
    ),
    sale as (
      select c.id as contract_id, c.contact_id, contracts.in_force_span(c) as term
        from contracts.contracts c
       where c.company_id = p_company_id
         and c.direction = 'sale'
    ),
    -- Every contract in force on the first day of a month, and whether it
    -- still is the day after the month's last.
    starting as (
      select mo.month, s.contract_id, s.contact_id, s.term @> (mo.period_to + 1) as stays
        from months mo
        join sale s on s.term @> mo.period_from
    ),
    -- A customer stays where any of its sale contracts is in force the day
    -- after the month's last, one signed during the month included.
    customers as (
      select distinct mo.month, st.contact_id,
             exists (select 1 from sale s
                      where s.contact_id = st.contact_id and s.term @> (mo.period_to + 1)) as stays
        from months mo
        join starting st on st.month = mo.month
    ),
    counted as (
      select mo.month, mo.period_from, mo.period_to,
             count(cu.contact_id)::numeric as at_start,
             count(cu.contact_id) filter (where not cu.stays)::numeric as lost
        from months mo
        left join customers cu on cu.month = mo.month
       group by mo.month, mo.period_from, mo.period_to
    ),
    yearly as (
      select y.* from contracts.recurring_yearly(
        p_company_id,
        array(select mo.period_from from months mo union select mo.period_to from months mo)
      ) y
    ),
    currencies as (
      select co.currency_code::text as currency_code from ekwo.companies co where co.id = p_company_id
      union
      select y.currency_code from yearly y
    ),
    revenue as (
      select mo.month, mo.period_from, mo.period_to, cu.currency_code,
             ekwo.rounding_of(p_company_id, cu.currency_code) as rounding,
             coalesce((select sum(y.yearly) from yearly y
                        where y.read_on = mo.period_from and y.currency_code = cu.currency_code), 0) / 12 as at_start,
             coalesce((select sum(y.yearly) from yearly y
                        join starting st on st.month = mo.month and st.contract_id = y.contract_id and not st.stays
                       where y.read_on = mo.period_from and y.currency_code = cu.currency_code), 0) / 12 as lost,
             coalesce((select sum(y.yearly) from yearly y
                        where y.read_on = mo.period_to and y.currency_code = cu.currency_code), 0) / 12 as at_end,
             (select count(distinct y.contact_id) from yearly y
               where y.read_on = mo.period_to and y.currency_code = cu.currency_code) as customers_at_end
        from months mo
        cross join currencies cu
    )
    select c.month, c.period_from, c.period_to, 'customers_at_start'::text, null::text, c.at_start
      from counted c
    union all
    select c.month, c.period_from, c.period_to, 'customers_lost'::text, null::text, c.lost
      from counted c
    union all
    select c.month, c.period_from, c.period_to, 'customer_churn'::text, null::text,
           case when c.at_start > 0 then round(c.lost / c.at_start, 4) end
      from counted c
    union all
    select r.month, r.period_from, r.period_to, 'monthly_recurring_revenue_at_start'::text, r.currency_code,
           ekwo.round_amount(r.at_start, r.rounding)
      from revenue r
    union all
    select r.month, r.period_from, r.period_to, 'monthly_recurring_revenue_lost'::text, r.currency_code,
           ekwo.round_amount(r.lost, r.rounding)
      from revenue r
    union all
    select r.month, r.period_from, r.period_to, 'revenue_churn'::text, r.currency_code,
           case when r.at_start > 0 then round(r.lost / r.at_start, 4) end
      from revenue r
    union all
    select r.month, r.period_from, r.period_to, 'average_revenue_per_customer'::text, r.currency_code,
           case when r.customers_at_end > 0 then ekwo.round_amount(r.at_end / r.customers_at_end, r.rounding) end
      from revenue r
     order by 1, 4, 5 nulls first;
end;
$$;

comment on function contracts.churn_by_month(uuid, date, date) is
  'The churn of the sale contracts of a company, for every calendar month from the month of p_from to the month of p_to, in the row shape of financial_analysis_by_month() with currency_code beside it (period_from and period_to the days read). With no currency: customers_at_start, the distinct customers with a sale contract in force (contracts.in_force_span()) on the first day; customers_lost, those of them with none in force the day after the last day — a contract ending on the last day of a month is lost in that month, a customer who signs another in the month is not lost; customer_churn, lost / at start, a share to four decimals, null where nobody was under contract. Per currency, never converted, the company''s always answered: monthly_recurring_revenue_at_start, as recurring_revenue() reads it on the first day; monthly_recurring_revenue_lost, what the contracts lost in the month brought on that first day; revenue_churn, lost / at start, a share to four decimals, null where none; average_revenue_per_customer, the monthly recurring revenue on the last day divided by the distinct customers whose schedules bring it, null where none. Amounts rounded at the decimals of their currency. A revenue that shrinks while its contract runs is not churn. Needs contracts.read.';

revoke execute on function contracts.churn_by_month(uuid, date, date) from public, anon;
grant execute on function contracts.churn_by_month(uuid, date, date) to authenticated, service_role;
