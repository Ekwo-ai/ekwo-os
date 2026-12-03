-- Ekwo OS — the sure pairs are weighed together, not one by one.
--
-- `suggest_sure_pairs()` (`20261018230000`) kept what it had found in two
-- JSON values, the lines already used and the pairs found, and wrote each
-- new pair by building both values again with one more entry: the work grew
-- with the square of the pairs. And `matchable_lines()`, which it reads
-- twice, called `commercial_entity()`, a loop of queries, for every open
-- line, to find the party of a contact that has no parent in nearly every
-- case.
--
-- Measured on the test database (PGlite), with 21 700 contacts and 5 900
-- open receivable and payable lines of which 2 500 make sure pairs — a year
-- of monthly subscriptions and their payments, settled bills, invoices paid
-- under their number, reversals (`tests/sure_pairs_volume.test.ts`): 3.8 s
-- for the company before, 0.15 s now, on the same rows in the same order.
-- The test holds both definitions to each other, row for row, and the new
-- one to answer at least five times sooner. No index is added: the time was
-- spent in the function, row by row, not in reading a table.
--
-- **`matchable_lines()`** reads the contact of each line once, in the same
-- statement, and asks `commercial_entity()` only for a contact that has a
-- parent. A contact without one is its own commercial entity, which is what
-- the function answered for it; a contact the caller cannot read gave its own
-- id too, and still does (left join). A chain that loops is still refused by
-- `commercial_entity()`, by name.
--
-- **`suggest_sure_pairs()`** keeps its rules, their order and the order of
-- its rows:
--
--   * the pairs the entries prove (`same_document`, `reversal`) are read in
--     the same order, each line once. A candidate whose two lines are in no
--     other candidate is taken as it comes: nothing earlier can have used
--     them, and it uses nothing a later one wants. Only the candidates that
--     share a line are weighed one after another, as before;
--   * the lines those pairs took are carried as an array, joined against
--     rather than searched, when the amounts are grouped by counterparty,
--     account and amount;
--   * the pairs found are appended to arrays, which PL/pgSQL extends in
--     place (`array_append()`), and sorted once at the end as before:
--     counterparty name and id, account, date, debit line.
--
-- No table, no index, no column, no signature changes; the privileges and
-- the comments stay as granted.

set search_path = ekwo, pg_temp;

-- ---------------------------------------------------------------------------
-- 1. matchable_lines — `20261129061742`, the party read with the contact
-- ---------------------------------------------------------------------------

create or replace function ekwo.matchable_lines(
  p_company_id uuid,
  p_contact_id uuid default null
)
returns table (
  line_id              uuid,
  account_id           uuid,
  account_type         text,
  side                 text,
  amount_open          numeric,
  entry_date           date,
  party                uuid,
  entry_id             uuid,
  reversed_entry_id    uuid,
  document_id          uuid,
  reversed_document_id uuid,
  document_number      text,
  payment_reference    text,
  entry_reference      text
)
language sql
stable
security invoker
set search_path = ekwo, pg_temp
as $$
  -- Open receivable and payable lines that name somebody, in the company's
  -- currency: a branch and its parent are one party, as for `reconcile()`.
  -- Row level security answers the read of the company: one the caller
  -- cannot read gives nothing.
  with recursive party as (
    select commercial_entity(p_contact_id) as id where p_contact_id is not null
    union
    select k.id from contacts k join party p on k.parent_id = p.id
  )
  select i.line_id, i.account_id, a.account_type::text, i.side, i.amount_open, i.entry_date,
         case when k.parent_id is null then i.contact_id else commercial_entity(i.contact_id) end,
         l.entry_id, e.reversed_entry_id,
         d.id, d.reversed_document_id, d.number, d.payment_reference, e.reference
  from companies c
  cross join lateral open_items(c.id, null, null, true) i
  join entry_lines l on l.id = i.line_id
  join entries e     on e.id = l.entry_id
  join accounts a    on a.id = i.account_id
  left join contacts k  on k.id = i.contact_id
  left join documents d on d.id = i.document_id
  where c.id = p_company_id
    and i.contact_id is not null
    and (l.currency_code is null or l.currency_code = c.currency_code or coalesce(l.amount_currency, 0) = 0)
    and (p_contact_id is null or i.contact_id in (select id from party));
$$;

-- ---------------------------------------------------------------------------
-- 2. suggest_sure_pairs — `20261018230000`, the same rules set-wise
-- ---------------------------------------------------------------------------

create or replace function ekwo.suggest_sure_pairs(
  p_company_id uuid,
  p_contact_id uuid default null
)
returns table (
  debit_line_id  uuid,
  credit_line_id uuid,
  contact_id     uuid,
  account_id     uuid,
  amount         numeric,
  evidence       text
)
language plpgsql
stable
security invoker
set search_path = ekwo, pg_temp
as $$
declare
  -- The lines a pair of the entries took, carried to the amounts.
  v_taken   uuid[] := '{}';
  -- Only for the candidates that share a line with another one.
  v_used    jsonb := '{}'::jsonb;
  -- The pairs found, one array per column, sorted once at the end.
  o_debit   uuid[] := '{}';
  o_credit  uuid[] := '{}';
  o_party   uuid[] := '{}';
  o_account uuid[] := '{}';
  o_amount  numeric[] := '{}';
  o_why     text[] := '{}';
  o_at      date[] := '{}';
  s         record;
  g         record;
  v_payable boolean;
  v_inv     uuid[];
  v_inv_at  date[];
  v_set     uuid[];
  v_set_at  date[];
  v_i       integer;
  v_j       integer;
begin
  -- 1. What the entries say: a line of one document and the line that
  --    settles it under that document's reference, and a line and the line
  --    of what undoes it. The strongest first; each line once.
  for s in
    with m as (
      select * from matchable_lines(p_company_id, p_contact_id)
    ),
    candidates as (
      select d.line_id as d_id, c.line_id as c_id, d.party, d.account_id, d.amount_open,
             d.entry_date as d_at, c.entry_date as c_at,
             (d.document_id is not null and d.document_id = c.document_id)
             or (d.document_id is not null and c.document_id is null
                 and nullif(lower(btrim(c.entry_reference)), '') in
                     (lower(btrim(d.document_number)), lower(btrim(d.payment_reference))))
             or (c.document_id is not null and d.document_id is null
                 and nullif(lower(btrim(d.entry_reference)), '') in
                     (lower(btrim(c.document_number)), lower(btrim(c.payment_reference))))
               as same_document,
             d.reversed_entry_id = c.entry_id
             or c.reversed_entry_id = d.entry_id
             or (d.reversed_document_id is not null and d.reversed_document_id = c.document_id)
             or (c.reversed_document_id is not null and c.reversed_document_id = d.document_id)
               as reversal
      from m d
      join m c on c.party = d.party and c.account_id = d.account_id
              and c.amount_open = d.amount_open and c.side = 'credit'
      where d.side = 'debit'
    ),
    proven as (
      select x.*, case when x.same_document then 'same_document' else 'reversal' end as evidence
      from candidates x
      where x.same_document or x.reversal
    )
    select p.*,
           count(*) over (partition by p.d_id) = 1 and count(*) over (partition by p.c_id) = 1 as alone
    from proven p
    order by case when p.same_document then 1 else 2 end, p.d_at, p.d_id, p.c_at, p.c_id
  loop
    if not s.alone then
      continue when v_used ? s.d_id::text or v_used ? s.c_id::text;
      v_used := v_used || jsonb_build_object(s.d_id::text, true, s.c_id::text, true);
    end if;
    v_taken   := array_append(v_taken, s.d_id);
    v_taken   := array_append(v_taken, s.c_id);
    o_debit   := array_append(o_debit, s.d_id);
    o_credit  := array_append(o_credit, s.c_id);
    o_party   := array_append(o_party, s.party);
    o_account := array_append(o_account, s.account_id);
    o_amount  := array_append(o_amount, s.amount_open);
    o_why     := array_append(o_why, s.evidence);
    o_at      := array_append(o_at, s.d_at);
  end loop;

  -- 2. What the amounts say, of what is left, one counterparty, one account
  --    and one amount at a time.
  for g in
    with m as (
      select x.* from matchable_lines(p_company_id, p_contact_id) x
      where not exists (select 1 from unnest(v_taken) t(id) where t.id = x.line_id)
    )
    select m.party, m.account_id, m.account_type, m.amount_open,
           array_agg(m.line_id order by m.entry_date, m.line_id) filter (where m.side = 'debit') as d_ids,
           array_agg(m.entry_date order by m.entry_date, m.line_id) filter (where m.side = 'debit') as d_at,
           array_agg(m.line_id order by m.entry_date, m.line_id) filter (where m.side = 'credit') as c_ids,
           array_agg(m.entry_date order by m.entry_date, m.line_id) filter (where m.side = 'credit') as c_at
    from m
    group by m.party, m.account_id, m.account_type, m.amount_open
    having count(*) filter (where m.side = 'debit') > 0
       and count(*) filter (where m.side = 'credit') > 0
  loop
    -- One of each: the pair is the only one there is, whichever is older.
    if cardinality(g.d_ids) = 1 and cardinality(g.c_ids) = 1 then
      o_debit   := array_append(o_debit, g.d_ids[1]);
      o_credit  := array_append(o_credit, g.c_ids[1]);
      o_party   := array_append(o_party, g.party);
      o_account := array_append(o_account, g.account_id);
      o_amount  := array_append(o_amount, g.amount_open);
      o_why     := array_append(o_why, 'unique_amount'::text);
      o_at      := array_append(o_at, g.d_at[1]);
      continue;
    end if;

    -- Several of one amount: in date order. The invoice is the side the
    -- account owes on — the debit of a receivable, the credit of a payable —
    -- and each is paired with the first settlement dated on or after it that
    -- no older invoice took. A settlement dated before an invoice is never
    -- its pair; one dated before every invoice is never anybody's.
    v_payable := g.account_type = 'liability_payable';
    if v_payable then
      v_inv := g.c_ids; v_inv_at := g.c_at; v_set := g.d_ids; v_set_at := g.d_at;
    else
      v_inv := g.d_ids; v_inv_at := g.d_at; v_set := g.c_ids; v_set_at := g.c_at;
    end if;

    v_j := 1;
    for v_i in 1..cardinality(v_inv) loop
      while v_j <= cardinality(v_set) and v_set_at[v_j] < v_inv_at[v_i] loop
        v_j := v_j + 1;
      end loop;
      exit when v_j > cardinality(v_set);
      o_debit   := array_append(o_debit, case when v_payable then v_set[v_j] else v_inv[v_i] end);
      o_credit  := array_append(o_credit, case when v_payable then v_inv[v_i] else v_set[v_j] end);
      o_party   := array_append(o_party, g.party);
      o_account := array_append(o_account, g.account_id);
      o_amount  := array_append(o_amount, g.amount_open);
      o_why     := array_append(o_why, 'recurring_in_date_order'::text);
      o_at      := array_append(o_at, case when v_payable then v_set_at[v_j] else v_inv_at[v_i] end);
      v_j := v_j + 1;
    end loop;
  end loop;

  -- The order of `20261018230000`, which compared the ids as text.
  return query
    select o.d, o.c, o.party, o.account, o.amount, o.why
    from unnest(o_debit, o_credit, o_party, o_account, o_amount, o_why, o_at)
           as o(d, c, party, account, amount, why, at)
    join contacts ct on ct.id = o.party
    order by ct.name, ct.id, o.account::text, o.at, o.d::text;
end;
$$;
