-- Ekwo OS — an analysis reads all its periods in one pass, and only the
-- aggregates it is asked for.
--
-- `financial_analysis_by_month()` (`20261202163013`) called
-- `financial_analysis()` once per month. Each call read every posted line of
-- the company up to the last day of its month, joined to its entry, and
-- weighed every aggregate of the analysis against every account and every
-- rule: twelve months read the ledger twelve times, and a screen that draws
-- two or three aggregates paid for sixteen.
--
-- Measured on the test database (PGlite), with 27 000 posted lines over 205
-- accounts in a year (`tests/financial_analysis_volume.test.ts`): twelve
-- months took 0.38 s for 274 kB, one month alone 0.03 s. They now take
-- 0.10 s, and 0.06 s for the three aggregates an overview draws (revenue,
-- net result, cash), on the same rows; the test holds both definitions to
-- each other, row for row. What is left is mostly the rounding of every
-- amount by `round_amount()`, which the new reading calls as often as the
-- old one did: the same figures, rounded by the one function that rounds.
--
-- **One reading, over any number of periods.** The body of
-- `financial_analysis()` moves, unchanged in what it computes, into
-- `financial_analysis_of_periods(company, froms, tos, aggregates)`. The
-- lines are read once, summed by account and day — with and without the
-- closing entries — and every period takes the days it covers: its
-- movements from its first day to its last, less the closing entries; its
-- balances at its last day. What follows is the text of `20261016065440`
-- with the period as one more key: the reading of the pack or the
-- framework, the rules, the result nobody has closed, the rounding of the
-- currency, the accounts that make each aggregate.
--
-- The rules are weighed once for the whole reading: whether a rule may take
-- an account depends on its code and its type, which no period changes, so
-- `account_rule_catches()` is first asked about each rule and each account
-- without the side, then, side and balance included, only about the pairs
-- it may take — the same test, asked of fewer rows.
--
-- **The aggregates asked for.** `aggregates`, when given, keeps those codes
-- of the analysis and leaves the others unread; null reads them all. An
-- aggregate is computed from its own rules, and the result nobody has
-- closed from the accounts its own rules leave out, so the rows kept are
-- the rows a full reading gives for them.
--
-- `financial_analysis(company, from, to)` keeps its signature, its rows and
-- its refusals: it is that function over one period.
-- `financial_analysis_by_month(company, from, to)` keeps its signature and
-- its rows, and reads its months in one call of it.
-- `financial_analysis_by_month(company, from, to, aggregates)` is new: the
-- same months, of the aggregates named. Every function stays security
-- invoker, refused by name without `entries.read`.
--
-- No table, no column, no index. Nothing is dropped: a client of an earlier
-- release calls the three-argument forms as it did.

set search_path = ekwo, pg_temp;

-- ---------------------------------------------------------------------------
-- 1. financial_analysis_of_periods — the one reading
-- ---------------------------------------------------------------------------

create function ekwo.financial_analysis_of_periods(
  p_company_id uuid,
  p_froms      date[],
  p_tos        date[],
  p_aggregates text[] default null
)
returns table (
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
declare
  v_country   char(2);
  v_chart     text;
  v_framework text;
  v_source    text;
  v_period    record;
  -- The aggregates are the ledger read back, so they are written with the
  -- decimals of the currency the ledger is kept in.
  v_round     money_rounding;
begin
  -- The chart the company keeps its books on, resolved as
  -- `available_statements()` resolves it: the chart its pack was installed
  -- with, or the default chart of its country.
  select c.fiscal_country,
         coalesce(
           (select p.chart_code from company_packs p
             where p.company_id = c.id and p.country = c.fiscal_country),
           (select ch.code from chart_templates ch
             where ch.country = c.fiscal_country and ch.is_default))
    into v_country, v_chart
    from companies c
   where c.id = p_company_id;
  if not found then
    raise exception 'unknown_company: %', p_company_id;
  end if;

  if not is_installer() and not coalesce(has_capability(p_company_id, 'entries.read'), false) then
    raise exception 'not_allowed: reading the financial analysis of this company needs entries.read'
      using errcode = '42501';
  end if;

  if coalesce(cardinality(p_froms), 0) <> coalesce(cardinality(p_tos), 0) then
    raise exception 'invalid_period: an analysis reads each period from its first day to its last, and % first days for % last days are not periods',
      coalesce(cardinality(p_froms), 0), coalesce(cardinality(p_tos), 0)
      using errcode = '22023';
  end if;
  for v_period in select f, t from unnest(p_froms, p_tos) as x(f, t) loop
    if v_period.f is null or v_period.t is null or v_period.f > v_period.t then
      raise exception 'invalid_period: an analysis reads a period from its first day to its last, and % to % is not one',
        coalesce(v_period.f::text, 'nothing'), coalesce(v_period.t::text, 'nothing')
        using errcode = '22023';
    end if;
  end loop;

  v_round := rounding_of(p_company_id);

  -- Whose reading: the country pack's for this chart when it wrote one, else
  -- a framework's. Among the frameworks, the one whose statements the chart
  -- declares comes first, then the others by code — the order
  -- `default_statement_code()` gives the statements of a framework.
  if exists (select 1 from analysis_templates t
              where t.country = v_country and t.chart_code = v_chart) then
    v_source := 'pack';
  else
    v_source := 'framework';
    select t.framework
      into v_framework
      from analysis_templates t
     where t.country is null
     group by t.framework
     order by bool_or(exists (
                select 1
                  from chart_templates ch
                  join statement_templates s on s.code = any (ch.statements)
                 where ch.country = v_country
                   and ch.code = v_chart
                   and s.country is null
                   and s.framework = t.framework)) desc,
              t.framework
     limit 1;
  end if;

  return query
    with periods as (
      select x.f as p_from, x.t as p_to, x.k
        from unnest(p_froms, p_tos) with ordinality as x(f, t, k)
    ),
    templates as (
      select t.aggregate, g.reading, g.sign, g.adds_unclosed_result, g.sequence
        from analysis_templates t
        join analysis_aggregates g on g.code = t.aggregate
       where case v_source
               when 'pack' then t.country = v_country and t.chart_code = v_chart
               else t.country is null and t.framework = v_framework
             end
         and (p_aggregates is null or t.aggregate = any (p_aggregates))
    ),
    rules as (
      select r.aggregate, r.rule_kind, r.code_from, r.code_to, r.account_type, r.balance_side
        from analysis_rules r
       where case v_source
               when 'pack' then r.country = v_country and r.chart_code = v_chart
               else r.country is null and r.framework = v_framework
             end
         and (p_aggregates is null or r.aggregate = any (p_aggregates))
    ),
    -- The posted lines up to the last day of the last period, read once and
    -- summed by account and day: everything, and everything but the entry
    -- that closes a year.
    days as (
      select l.account_id, e.entry_date as day,
             sum(l.balance) as balance,
             sum(l.balance) filter (where e.kind <> 'closing') as movement
        from entry_lines l
        join entries e on e.id = l.entry_id
       where l.company_id = p_company_id
         and e.state = 'posted'
         and e.entry_date <= (select max(p.p_to) from periods p)
       group by l.account_id, e.entry_date
    ),
    -- Each account once per period, read both ways. The movements leave out
    -- the entry that closes a year, which books the mirror image of every
    -- income and expense account: left in, a closed year would read as
    -- having earned nothing. The balance at the end keeps it, because it is
    -- what moves the result into equity.
    ledger as (
      select p.k, a.id, a.code, a.name, a.account_type, a.carries_forward,
             round_amount(coalesce(sum(d.movement) filter (where d.day >= p.p_from), 0),
                          v_round) as movement,
             round_amount(coalesce(sum(d.balance), 0), v_round) as closing
        from periods p
        join days d on d.day <= p.p_to
        join accounts a on a.id = d.account_id
       where a.company_id = p_company_id
       group by p.k, a.id, a.code, a.name, a.account_type, a.carries_forward
    ),
    readings as (
      select b.k, t.aggregate, t.sign, t.adds_unclosed_result,
             b.id, b.code, b.name, b.account_type, b.carries_forward,
             case t.reading when 'movements' then b.movement else b.closing end as balance
        from templates t
        cross join ledger b
    ),
    -- The rules that may take each account, weighed once for every period:
    -- its code and its type do not change from one period to the next, its
    -- balance does. A rule is asked here without its side, and the pairs it
    -- may take are asked again below, side and balance included, through the
    -- same test.
    fits as (
      select distinct r.aggregate, r.rule_kind, r.code_from, r.code_to, r.account_type as rule_type,
             r.balance_side, b.id
        from rules r
        join (select distinct id, code, account_type from ledger) b
          on account_rule_catches(r.rule_kind, r.code_from, r.code_to, r.account_type,
                                  null, b.code, b.account_type, 0)
    ),
    caught as (
      select x.k, x.aggregate, x.id, x.code, x.name, x.balance * x.sign as amount
        from readings x
       where exists (
         select 1 from fits f
          where f.aggregate = x.aggregate
            and f.id = x.id
            and account_rule_catches(f.rule_kind, f.code_from, f.code_to, f.rule_type,
                                     f.balance_side, x.code, x.account_type, x.balance))
    ),
    -- The result nobody has closed, for the aggregate that takes it: every
    -- income and expense account its rules leave out, at the end of the
    -- period, as one balance on the account the close would leave it on.
    unclosed as (
      select x.k, x.aggregate, x.sign, sum(x.balance) as balance
        from readings x
       where x.adds_unclosed_result
         and not x.carries_forward
         and not exists (select 1 from caught c
                          where c.k = x.k and c.aggregate = x.aggregate and c.id = x.id)
       group by x.k, x.aggregate, x.sign
      having sum(x.balance) <> 0
    ),
    parts as (
      select c.k, c.aggregate, c.id, c.code, c.name, c.amount from caught c
      union all
      select u.k, u.aggregate, a.id, a.code, a.name, u.balance * u.sign
        from unclosed u
        left join accounts a on a.id = year_result_account(p_company_id, u.balance)
    ),
    by_account as (
      select p.k, p.aggregate, p.code, p.name, round_amount(sum(p.amount), v_round) as amount
        from parts p
       group by p.k, p.aggregate, p.id, p.code, p.name
    )
    select p.p_from, p.p_to, t.aggregate,
           round_amount(coalesce(sum(b.amount), 0), v_round),
           coalesce(jsonb_agg(jsonb_build_object('code', b.code, 'name', b.name, 'amount', b.amount)
                              order by b.code) filter (where b.amount <> 0),
                    '[]'::jsonb),
           v_source
      from periods p
      cross join templates t
      left join by_account b on b.k = p.k and b.aggregate = t.aggregate
     group by p.k, p.p_from, p.p_to, t.aggregate, t.sequence
     order by p.k, t.sequence;
end;
$$;

comment on function ekwo.financial_analysis_of_periods(uuid, date[], date[], text[]) is
  'The rows of financial_analysis() for several periods in one reading of the ledger: period k runs from p_froms[k] to p_tos[k], and its rows come in the order of the periods, then of analysis_aggregates. p_aggregates keeps those aggregate codes and leaves the others unread; null reads them all. The one reading behind financial_analysis() and financial_analysis_by_month(): the pack''s or the framework''s, movements less the closing entries, balances at the last day of each period, the result no close has moved. Security invoker: entries.read, and the caller''s own rights on the ledger.';

revoke execute on function ekwo.financial_analysis_of_periods(uuid, date[], date[], text[]) from public, anon;
grant execute on function ekwo.financial_analysis_of_periods(uuid, date[], date[], text[]) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. financial_analysis — that reading over one period
-- ---------------------------------------------------------------------------

create or replace function ekwo.financial_analysis(
  p_company_id uuid,
  p_from       date,
  p_to         date
)
returns table (
  aggregate text,
  amount    numeric,
  accounts  jsonb,
  source    text
)
language sql
stable
security invoker
set search_path = ekwo, pg_temp
as $$
  select f.aggregate, f.amount, f.accounts, f.source
    from financial_analysis_of_periods(p_company_id, array[p_from], array[p_to])
           with ordinality as f(period_from, period_to, aggregate, amount, accounts, source, sequence)
   order by f.sequence;
$$;

-- ---------------------------------------------------------------------------
-- 3. financial_analysis_by_month — its months in one reading
-- ---------------------------------------------------------------------------

create function ekwo.financial_analysis_by_month(
  p_company_id uuid,
  p_from       date,
  p_to         date,
  p_aggregates text[]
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
declare
  v_froms date[];
  v_tos   date[];
begin
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'invalid_period: an analysis reads a period from its first day to its last, and % to % is not one',
      coalesce(p_from::text, 'nothing'), coalesce(p_to::text, 'nothing')
      using errcode = '22023';
  end if;

  -- Every calendar month the range touches: the first read from p_from, the
  -- last to p_to, every other one whole.
  select array_agg(greatest(g.day::date, p_from) order by g.day),
         array_agg(least((g.day + interval '1 month' - interval '1 day')::date, p_to) order by g.day)
    into v_froms, v_tos
    from generate_series(date_trunc('month', p_from), p_to::timestamp, interval '1 month') as g(day);

  return query
    select date_trunc('month', f.period_from)::date, f.period_from, f.period_to,
           f.aggregate, f.amount, f.accounts, f.source
      from financial_analysis_of_periods(p_company_id, v_froms, v_tos, p_aggregates)
             with ordinality as f(period_from, period_to, aggregate, amount, accounts, source, sequence)
     order by f.sequence;
end;
$$;

comment on function ekwo.financial_analysis_by_month(uuid, date, date, text[]) is
  'The rows of financial_analysis_by_month(company, from, to) for the aggregates named in p_aggregates alone (null: all of them), the others left unread. Each row is the row a full reading gives for that aggregate and month. Security invoker: entries.read, as the caller.';

revoke execute on function ekwo.financial_analysis_by_month(uuid, date, date, text[]) from public, anon;
grant execute on function ekwo.financial_analysis_by_month(uuid, date, date, text[]) to authenticated, service_role;

create or replace function ekwo.financial_analysis_by_month(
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
language sql
stable
security invoker
set search_path = ekwo, pg_temp
as $$
  select * from financial_analysis_by_month(p_company_id, p_from, p_to, null::text[]);
$$;
