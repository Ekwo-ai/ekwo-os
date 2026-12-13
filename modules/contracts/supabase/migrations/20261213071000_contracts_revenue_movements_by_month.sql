-- Ekwo — the `contracts` module: the movements of the recurring revenue,
-- month by month, and its net retention over twelve months.
--
-- Beside the churn of a month, a company that sells by subscription reads
-- where its monthly recurring revenue went: how much came from new
-- customers, how much the customers it kept added or took away, how much
-- left with the customers it lost, and how much came back with customers who
-- had left. Over a year, it reads its net revenue retention: what the
-- customers of a year ago bring today, against what they brought then. Both
-- are in the contracts already, and `contracts.revenue_movements_by_month()`
-- reads them, as the caller.
--
-- **The revenue of a customer on a day** is the sum, over the schedules of
-- its sale contracts, of what `contracts.recurring_yearly()` says they bring
-- in a year on that day, brought to a month — the one rule
-- `recurring_revenue()` and `churn_by_month()` read. A customer is the
-- contact of the contract; each currency is read on its own, never
-- converted.
--
-- **A month** is a calendar month of the range, from `period_from` (its
-- first day, or `p_from` in the first month) to `period_to` (its last day,
-- or `p_to` in the last month). It **starts** on `period_from` and **ends**
-- the day after `period_to`, the day `churn_by_month()` asks whether a
-- customer is still under contract: a contract that ends on the last day of
-- a month has left by its end, and the end of a month is the start of the
-- next.
--
-- **The movements of a month**, per currency, each customer read once by
-- its revenue at the start and at the end:
--
-- - `monthly_recurring_revenue_new`: none at the start, some at the end, and
--   no sale contract of the customer ended before the month — a first
--   customer;
-- - `monthly_recurring_revenue_reactivated`: none at the start, some at the
--   end, and a sale contract of the customer ended before the month — a
--   customer who came back;
-- - `monthly_recurring_revenue_expansion`: some at both, more at the end;
--   the difference;
-- - `monthly_recurring_revenue_contraction`: some at both, less at the end;
--   the difference, as a positive amount;
-- - `monthly_recurring_revenue_churned`: some at the start, none at the end;
--   what it was at the start, as a positive amount.
--
-- With `monthly_recurring_revenue_at_start` and
-- `monthly_recurring_revenue_at_end`, the month adds up: the end is the start
-- plus new, reactivated and expansion, less contraction and churned, each
-- rounded on its own at the decimals of its currency by
-- `ekwo.round_amount()`. The movements are read by customer: a contract a
-- customer loses while another of its contracts runs on is a contraction
-- here, where `churn_by_month()` counts it in the revenue lost with the
-- contracts that ended.
--
-- **The net revenue retention** of a month (`net_revenue_retention`), per
-- currency: over the customers that brought a revenue twelve months before
-- the end of the month, what they bring at its end, divided by what they
-- brought then — expansion counted, new customers left out. A share rounded
-- to four decimals (1.0800 is 108 %), null where nobody brought anything
-- twelve months before.
--
-- A quantity or a price an amendment changed is read on each day as
-- `recurring_yearly()` reads it. The company's currency is always answered,
-- 0 where nothing counts.
--
-- `contracts.require()` answers first, by name: the module off for the
-- company, or the caller without `contracts.read`. The function is
-- `security invoker`; the policies decide every row.
--
-- Additive: one function and its grants. No table, no column, no index.

create function contracts.revenue_movements_by_month(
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
  perform contracts.require(p_company_id, 'contracts.read', 'reading the movements of the recurring revenue');
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'contracts_invalid_period: the movements of the recurring revenue are read over a period from its first day to its last, and % to % is not one',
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
    bounds as (
      select mo.month, mo.period_from, mo.period_to, mo.period_to + 1 as end_on,
             (mo.period_to + 1 - interval '12 months')::date as year_before
        from months mo
    ),
    -- The monthly recurring revenue of each customer and currency on each
    -- day read: the starts, the ends, and the days twelve months before.
    revenue as (
      select y.read_on, y.contact_id, y.currency_code, sum(y.yearly) / 12 as monthly
        from contracts.recurring_yearly(
               p_company_id,
               array(select b.period_from from bounds b
                     union select b.end_on from bounds b
                     union select b.year_before from bounds b)
             ) y
       group by y.read_on, y.contact_id, y.currency_code
    ),
    -- Each customer and currency with a revenue at the start or at the end
    -- of a month, read once with both.
    moved as (
      select b.month, b.period_from, k.contact_id, k.currency_code,
             coalesce(s.monthly, 0) as at_start, coalesce(e.monthly, 0) as at_end
        from bounds b
        join lateral (
          select distinct r.contact_id, r.currency_code from revenue r where r.read_on in (b.period_from, b.end_on)
        ) k on true
        left join revenue s on s.read_on = b.period_from and s.contact_id = k.contact_id and s.currency_code = k.currency_code
        left join revenue e on e.read_on = b.end_on and e.contact_id = k.contact_id and e.currency_code = k.currency_code
    ),
    classified as (
      select m.month, m.currency_code, m.at_start, m.at_end,
             case
               when m.at_start = 0 and m.at_end > 0 then
                 case when exists (
                        select 1 from contracts.contracts c
                         where c.company_id = p_company_id and c.direction = 'sale' and c.contact_id = m.contact_id
                           and upper(contracts.in_force_span(c)) <= m.period_from
                      ) then 'reactivated' else 'new' end
               when m.at_start > 0 and m.at_end = 0 then 'churned'
               when m.at_end > m.at_start then 'expansion'
               when m.at_end < m.at_start then 'contraction'
             end as movement
        from moved m
    ),
    -- The customers of twelve months before the end, and what they bring at
    -- the end.
    retained as (
      select b.month, s.currency_code, sum(s.monthly) as base, sum(coalesce(e.monthly, 0)) as kept
        from bounds b
        join revenue s on s.read_on = b.year_before
        left join revenue e on e.read_on = b.end_on and e.contact_id = s.contact_id and e.currency_code = s.currency_code
       group by b.month, s.currency_code
    ),
    currencies as (
      select co.currency_code::text as currency_code from ekwo.companies co where co.id = p_company_id
      union
      select r.currency_code from revenue r
    ),
    summed as (
      select b.month, b.period_from, b.period_to, cu.currency_code,
             ekwo.rounding_of(p_company_id, cu.currency_code) as rounding,
             coalesce(sum(cl.at_start), 0) as at_start,
             coalesce(sum(cl.at_end) filter (where cl.movement = 'new'), 0) as gained,
             coalesce(sum(cl.at_end) filter (where cl.movement = 'reactivated'), 0) as reactivated,
             coalesce(sum(cl.at_end - cl.at_start) filter (where cl.movement = 'expansion'), 0) as expansion,
             coalesce(sum(cl.at_start - cl.at_end) filter (where cl.movement = 'contraction'), 0) as contraction,
             coalesce(sum(cl.at_start) filter (where cl.movement = 'churned'), 0) as churned,
             coalesce(sum(cl.at_end), 0) as at_end
        from bounds b
        cross join currencies cu
        left join classified cl on cl.month = b.month and cl.currency_code = cu.currency_code
       group by b.month, b.period_from, b.period_to, cu.currency_code
    )
    select s.month, s.period_from, s.period_to, x.aggregate, s.currency_code,
           ekwo.round_amount(x.value, s.rounding)
      from summed s
      cross join lateral (values
        ('monthly_recurring_revenue_at_start'::text, s.at_start),
        ('monthly_recurring_revenue_new', s.gained),
        ('monthly_recurring_revenue_reactivated', s.reactivated),
        ('monthly_recurring_revenue_expansion', s.expansion),
        ('monthly_recurring_revenue_contraction', s.contraction),
        ('monthly_recurring_revenue_churned', s.churned),
        ('monthly_recurring_revenue_at_end', s.at_end)
      ) as x(aggregate, value)
    union all
    select s.month, s.period_from, s.period_to, 'net_revenue_retention'::text, s.currency_code,
           case when r.base > 0 then round(r.kept / r.base, 4) end
      from summed s
      left join retained r on r.month = s.month and r.currency_code = s.currency_code
     order by 1, 5, 4;
end;
$$;

comment on function contracts.revenue_movements_by_month(uuid, date, date) is
  'The movements of the monthly recurring revenue of the sale contracts of a company, for each calendar month of the period (the first and the last from and to the days asked), per currency, never converted — a projection of the contracts before tax, not revenue in the books. A customer (the contact of its contracts) is read by its monthly recurring revenue at the start of the month and at its end, the day after its last day, as contracts.recurring_yearly() reads it: monthly_recurring_revenue_new (none at the start, some at the end, no sale contract of the customer ended before), _reactivated (the same, one ended before), _expansion and _contraction (some at both: the difference, positive), _churned (none at the end: what it was at the start), with _at_start and _at_end; the end is the start plus new, reactivated and expansion, less contraction and churned, each rounded at the decimals of its currency. net_revenue_retention: over the customers with a revenue twelve months before the end, what they bring at the end over what they brought then, to four decimals, null where none. The company''s currency always answered. Needs contracts.read.';

revoke execute on function contracts.revenue_movements_by_month(uuid, date, date) from public, anon;
grant execute on function contracts.revenue_movements_by_month(uuid, date, date) to authenticated, service_role;
