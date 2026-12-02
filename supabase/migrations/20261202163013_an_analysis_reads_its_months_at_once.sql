-- Ekwo OS — the aggregates of a company month by month, in one call.
--
-- A trend of twelve months asked `financial_analysis()` twelve times, one
-- round trip each. `financial_analysis_by_month()` asks it once per month of
-- a range inside the database and returns the rows of every month together.
--
-- **Built on `financial_analysis()`, never beside it.** Each month is that
-- function called over the month, so the reading of the accounts — the pack's
-- or the framework's, the movements less the closing entries, the balances at
-- the last day, the result nobody has closed in equity — is the one it
-- already has, and the rights are its own: `entries.read`, as the caller.
--
-- **The months of a range.** Every calendar month the range touches, from
-- the month of `p_from` to the month of `p_to`; the first is read from
-- `p_from` and the last to `p_to`, every other one whole. So the twelve
-- months that end on a day read exactly as twelve calls over the same dates.
-- A month whose company has no analysis has no row, as the function says.

create function ekwo.financial_analysis_by_month(
  p_company_id uuid,
  p_from       date,
  p_to         date
)
returns table (
  month       date,
  period_from date,
  period_to   date,
  aggregate   text,
  amount      numeric,
  accounts    jsonb,
  source      text
)
language plpgsql
stable
security invoker
set search_path = ekwo, pg_temp
as $$
#variable_conflict use_column
begin
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'invalid_period: an analysis reads a period from its first day to its last, and % to % is not one',
      coalesce(p_from::text, 'nothing'), coalesce(p_to::text, 'nothing')
      using errcode = '22023';
  end if;

  return query
    select m.month, m.period_from, m.period_to, f.aggregate, f.amount, f.accounts, f.source
      from (
        select g.day::date as month,
               greatest(g.day::date, p_from) as period_from,
               least((g.day + interval '1 month' - interval '1 day')::date, p_to) as period_to
          from generate_series(date_trunc('month', p_from), p_to::timestamp, interval '1 month') as g(day)
      ) m
      cross join lateral financial_analysis(p_company_id, m.period_from, m.period_to)
        with ordinality as f(aggregate, amount, accounts, source, sequence)
     order by m.month, f.sequence;
end;
$$;

comment on function ekwo.financial_analysis_by_month(uuid, date, date) is
  'The rows of financial_analysis() for every calendar month from the month of p_from to the month of p_to, in one call: month is the first day of the month, period_from and period_to the dates it was read over (the first month from p_from, the last to p_to, the others whole), then aggregate, amount, accounts and source as financial_analysis() returns them over those dates, in its order. Each month is financial_analysis() itself: its reading of the accounts and its rights, entries.read as the caller.';

revoke execute on function ekwo.financial_analysis_by_month(uuid, date, date) from public, anon;
grant execute on function ekwo.financial_analysis_by_month(uuid, date, date) to authenticated, service_role;
