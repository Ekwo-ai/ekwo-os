-- A combination walk leaves a branch that can reach no answer.
--
-- `combination_subsets()` walks the subsets of up to forty open items, depth
-- first, until it has found what it was asked for or taken 20 000 steps.
-- When nothing adds up, it walks to that bound: `suggest_item_combinations()`
-- asks it about every open line of a company, and on 12 250 open lines, of
-- which 1 500 have thirty candidates or more, the exact search alone took
-- 13 s, past the eight a request is given. The bank, the bank account and the
-- matching pages answered `canceling statement due to statement timeout`.
--
-- A walk still going after 100 steps now learns, once, which sums the items
-- from each position on can make — of one item or more, of two or more —
-- each a bit string of one bit a sum, in the largest unit every amount is a
-- whole number of, up to the target and its tolerance. From then on it does
-- not enter a branch that can reach no sum within the tolerance. Every branch
-- it leaves holds no subset, so the subsets it finds are the ones the walk
-- finds, in the same order, in fewer steps; where the walk used to stop at its
-- bound first, it may now reach a subset it did not. A walk that ends within
-- 100 steps is the walk of before, step for step. Amounts of more than six
-- decimals, or a target too far in their unit (more than 33 million bits for
-- all positions together), go on walking without it.
--
-- On the test database, 12 250 open lines: `suggest_item_combinations()`
-- 14 s before, 3.7 s now; the exact searches alone 13 s and 1.4 s
-- (`tests/item_combinations_volume.test.ts`). The signature, the bounds of
-- `matching_search_bounds()` and the privileges stay as they were.

create or replace function combination_subsets(
  p_amounts     numeric[],
  p_target      numeric,
  p_tolerance   numeric default 0,
  p_min_lines   integer default 2,
  p_max_results integer default 1
)
returns setof integer[]
language plpgsql
immutable
as $$
declare
  v_bounds record;
  v_n      integer := coalesce(cardinality(p_amounts), 0);
  v_rest   numeric[];
  v_pick   integer[] := '{}';
  v_sum    numeric := 0;
  v_i      integer := 1;
  v_last   integer;
  v_steps  integer := 0;
  v_found  integer := 0;
  -- The sums the items from each position on can make, one bit a sum, in
  -- the largest unit every amount is a whole number of: of one item or more
  -- (v_reach), of two or more (v_reach2).
  v_scale  integer;
  v_unit   numeric;
  v_units  bigint[];
  v_gcd    bigint := 0;
  v_low    bigint;
  v_high   bigint;
  v_zero   bit varying;
  v_reach  bit varying[];
  v_reach2 bit varying[];
  v_at     bigint;
begin
  if v_n = 0 or p_target is null or p_target <= 0 or coalesce(p_max_results, 0) <= 0 then
    return;
  end if;
  if exists (select 1 from unnest(p_amounts) a where a is null or a <= 0) then
    raise exception 'combination_amount_not_positive: every amount searched is more than nothing'
      using errcode = '22023';
  end if;
  select * into v_bounds from matching_search_bounds();

  -- What is left from each position on: a branch that cannot reach the
  -- target with everything after it is not walked.
  v_rest := array_fill(0::numeric, array[v_n + 1]);
  for k in reverse v_n..1 loop
    v_rest[k] := v_rest[k + 1] + p_amounts[k];
  end loop;

  -- In the order given, an item is taken when it is no more than what is
  -- left plus the tolerance, and left otherwise — the greedy walk of
  -- `20260917120000`, which is therefore the first path tried. Coming back
  -- up, the last item taken is left out and the walk goes on after it.
  loop
    v_steps := v_steps + 1;
    exit when v_steps > v_bounds.max_steps;

    -- A walk still going after 100 steps learns which sums the items from
    -- each position on can make, and from then on enters no branch that can
    -- reach none within the tolerance. Amounts of more than six decimals, or
    -- a target too far in their unit, go on walking without it.
    if v_steps = 100 and p_tolerance is not null then
      select max(min_scale(x)) into v_scale
        from unnest(p_amounts || array[p_target, p_tolerance]) x;
      if v_scale <= 6 and (p_target + p_tolerance) * power(10::numeric, v_scale) < 1e15 then
        v_unit  := power(10::numeric, v_scale);
        v_units := array(select case when a <= p_target + p_tolerance then (a * v_unit)::bigint else 0 end
                           from unnest(p_amounts) with ordinality u(a, k) order by k);
        for k in 1..v_n loop
          if v_units[k] > 0 then v_gcd := gcd(v_gcd, v_units[k]); end if;
        end loop;
        v_gcd  := greatest(v_gcd, 1);
        v_low  := greatest(ceil((p_target - p_tolerance) * v_unit / v_gcd), 0);
        v_high := floor((p_target + p_tolerance) * v_unit / v_gcd);
        if v_high >= v_low and (v_high + 1) * (v_n + 1) <= 33554432 then
          v_zero := B'0';
          while length(v_zero) <= v_high loop v_zero := v_zero || v_zero; end loop;
          v_zero     := substring(v_zero from 1 for (v_high + 1)::integer);
          v_reach    := array_fill(null::bit varying, array[v_n + 1]);
          v_reach2   := array_fill(null::bit varying, array[v_n + 1]);
          v_reach[v_n + 1]  := v_zero;
          v_reach2[v_n + 1] := v_zero;
          for k in reverse v_n..1 loop
            v_units[k] := v_units[k] / v_gcd;
            if v_units[k] = 0 then
              v_reach[k]  := v_reach[k + 1];
              v_reach2[k] := v_reach2[k + 1];
            else
              v_reach2[k] := v_reach2[k + 1] | (v_reach[k + 1] >> v_units[k]::integer);
              v_reach[k]  := v_reach[k + 1] | (v_reach[k + 1] >> v_units[k]::integer)
                             | (set_bit(v_zero, 0, 1) >> v_units[k]::integer);
            end if;
          end loop;
          v_at := coalesce((select sum(v_units[k]) from unnest(v_pick) k), 0);
        end if;
      end if;
    end if;

    if v_i <= v_n
       and cardinality(v_pick) < v_bounds.max_lines
       and v_sum + v_rest[v_i] >= p_target - p_tolerance
       and (v_reach is null or (v_high >= v_at and position(B'1' in substring(
              case when cardinality(v_pick) + 1 < p_min_lines then v_reach2[v_i] else v_reach[v_i] end
              from (greatest(v_low - v_at, 0) + 1)::integer
              for (v_high - greatest(v_low - v_at, 0) - v_at + 1)::integer)) > 0)) then
      if p_amounts[v_i] <= p_target - v_sum + p_tolerance then
        v_pick := v_pick || v_i;
        v_sum  := v_sum + p_amounts[v_i];
        v_at   := v_at + v_units[v_i];
        if abs(p_target - v_sum) <= p_tolerance then
          if cardinality(v_pick) >= p_min_lines then
            return next v_pick;
            v_found := v_found + 1;
            exit when v_found >= p_max_results;
          end if;
          -- A subset that reaches the target is not made longer.
          v_pick := v_pick[1:cardinality(v_pick) - 1];
          v_sum  := v_sum - p_amounts[v_i];
          v_at   := v_at - v_units[v_i];
        end if;
      end if;
      v_i := v_i + 1;
    else
      exit when cardinality(v_pick) = 0;
      v_last := v_pick[cardinality(v_pick)];
      v_pick := v_pick[1:cardinality(v_pick) - 1];
      v_sum  := v_sum - p_amounts[v_last];
      v_at   := v_at - v_units[v_last];
      v_i    := v_last + 1;
    end if;
  end loop;
end;
$$;

comment on function combination_subsets(numeric[], numeric, numeric, integer, integer) is
  'The subsets of a list of positive amounts that add up to a target within a tolerance, as positions in the list, in the order a depth-first walk meets them: an item is taken when it is no more than what is left plus the tolerance, so the first subset is the one an oldest-first greedy walk finds when it finds one. At least p_min_lines positions each, at most p_max_results subsets, within matching_search_bounds(). A walk past 100 steps leaves the branches that can reach no sum within the tolerance, which holds no subset: it finds the same subsets in fewer steps. Pure arithmetic: it reads no table.';
