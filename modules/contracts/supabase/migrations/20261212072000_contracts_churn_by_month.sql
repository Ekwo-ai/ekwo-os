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
-- `contracts.require()` answers first, by name: the module off for the
-- company, or the caller without `contracts.read`. The function is
-- `security invoker`; the policies decide every row.
--
-- Additive: one function and its grants. No table, no column, no index.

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
