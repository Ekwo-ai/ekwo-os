-- Ekwo — the `contracts` module: the contracts counted by state, and the
-- parties with a contract in force in each month.
--
-- A steering screen says how many customers a company has under contract,
-- and how many it had each month. Read through `list_contracts()`, that is
-- every contract downloaded — fifty by default, five hundred at most on a
-- screen — and its dates read in a browser, so that a company with more
-- contracts than the list gives was counted short, and an agent could not ask
-- it at all. `contracts.counts_by_month()` counts in the database, every
-- contract, as the caller.
--
-- **Two readings in the rows of one function**, each row in the shape of
-- `financial_analysis_by_month()` — `month`, `period_from`, `period_to`,
-- `aggregate`, `amount` — with the side (`direction`) and the `state` beside
-- it:
--
-- - **As the module holds them, today.** `contracts`: how many contracts of
--   each side are in each state; `contacts`: how many distinct parties those
--   contracts name — on the sale side, the customers by contract state. These
--   rows have no month: a state is today's, and the module keeps no history
--   of it. A state with no contract has no row.
-- - **Month by month.** `contacts_in_force`: for every calendar month the
--   range touches — the first read from `p_from`, the last to `p_to`, as
--   `financial_analysis_by_month()` reads them — and for each side, how many
--   distinct parties have a contract in force on at least one day of it. One
--   row per month and side, 0 where there is none, so that every month has a
--   point. On the sale side, these are the active customers of a company
--   whose contracts module is on.
--
-- **In force.** A contract is in force from the day it starts — the day it
-- was signed where it names no start — to the day it ends, both included:
--
-- - one still being agreed (`draft`, `sent`, `negotiation`) or `cancelled`
--   never was;
-- - one running (`signed`, `active`) with no end, or renewed tacitly, runs
--   on: the end it names is the end of a term the next one follows, until
--   notice is given — as `contracts.deadlines` reads it;
-- - one over (`expired`, `terminated`) was in force until its end, and one
--   over with no end written does not say when it stopped, so it is in force
--   in no month;
-- - **one that names neither a start nor a signature** does not say when it
--   began, so it is in force in no month. It is still counted in its state.
--   The module writes the day of signature on every contract that reaches
--   `signed` without one, so it is a contract over that was written over
--   directly, or still being agreed.
--
-- `contracts.require()` answers first, by name: the module off for the
-- company, or the caller without `contracts.read`. The function is
-- `security invoker`, and the policies of `contracts.contracts` decide every
-- row. Nothing is limited: every contract of the company is counted.
--
-- Additive: one function and its grants. No table, no column, no index.

create function contracts.counts_by_month(
  p_company_id uuid,
  p_from       date,
  p_to         date
)
returns table (
  month       date,
  period_from date,
  period_to   date,
  aggregate   text,
  direction   text,
  state       text,
  amount      integer
)
language plpgsql
stable
set search_path = contracts, ekwo, pg_temp
as $$
#variable_conflict use_column
begin
  perform contracts.require(p_company_id, 'contracts.read', 'counting the contracts');
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'contracts_invalid_period: contracts are counted over a period from its first day to its last, and % to % is not one',
      coalesce(p_from::text, 'nothing'), coalesce(p_to::text, 'nothing')
      using errcode = '22023';
  end if;

  return query
    with mine as (
      select c.direction::text as direction, c.state, c.contact_id, c.starts_on, c.signed_on, c.ends_on, c.renewal
        from contracts.contracts c
       where c.company_id = p_company_id
    ),
    spans as (
      -- The days each contract was in force, as the comment above says.
      select m.direction, m.contact_id,
             coalesce(m.starts_on, m.signed_on) as from_day,
             case when m.state in ('signed', 'active') and m.renewal = 'tacit' then null
                  else m.ends_on end as to_day
        from mine m
       where contracts.state_rank(m.state) >= contracts.state_rank('signed')
         and m.state <> 'cancelled'
         and coalesce(m.starts_on, m.signed_on) is not null
         and (m.state in ('signed', 'active') or m.ends_on is not null)
    ),
    months as (
      select g.day::date as month,
             greatest(g.day::date, p_from) as period_from,
             least((g.day + interval '1 month' - interval '1 day')::date, p_to) as period_to
        from generate_series(date_trunc('month', p_from), p_to::timestamp, interval '1 month') as g(day)
    ),
    sides as (
      select s::text as direction from unnest(enum_range(null::contracts.direction)) as s
    )
    select null::date, null::date, null::date, 'contracts'::text, m.direction, m.state::text, count(*)::integer
      from mine m
     group by m.direction, m.state
    union all
    select null::date, null::date, null::date, 'contacts'::text, m.direction, m.state::text,
           count(distinct m.contact_id)::integer
      from mine m
     group by m.direction, m.state
    union all
    select mo.month, mo.period_from, mo.period_to, 'contacts_in_force'::text, s.direction, null::text,
           count(distinct sp.contact_id)::integer
      from months mo
      cross join sides s
      left join spans sp
        on sp.direction = s.direction
       and sp.from_day <= mo.period_to
       and (sp.to_day is null or sp.to_day >= mo.period_from)
     group by mo.month, mo.period_from, mo.period_to, s.direction
     order by 1 nulls first, 4, 5, 6;
end;
$$;

comment on function contracts.counts_by_month(uuid, date, date) is
  'The contracts of a company counted, in the row shape of financial_analysis_by_month() with direction and state beside it. With no month, as the module holds them today: aggregate contracts, how many contracts of each side are in each state; aggregate contacts, how many distinct parties they name (on the sale side, the customers by contract state). For every calendar month from the month of p_from to the month of p_to: aggregate contacts_in_force, per side, how many distinct parties have a contract in force on a day of the month, 0 where none — in force from starts_on, or signed_on where there is no start, to ends_on; running (signed, active) with no end or renewed tacitly, it runs on; never in force when still being agreed, cancelled, over with no end, or with neither a start nor a signature. Every contract is counted, none cut. Needs contracts.read.';

revoke execute on function contracts.counts_by_month(uuid, date, date) from public, anon;
grant execute on function contracts.counts_by_month(uuid, date, date) to authenticated, service_role;
