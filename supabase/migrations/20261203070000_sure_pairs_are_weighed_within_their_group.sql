-- The sure pairs of a company are weighed within their group, and a line
-- names its party without a query of its own.
--
-- `suggest_sure_pairs(company)` read the open lines twice through
-- `matchable_lines()` and, for the pairs the entries prove, joined those
-- lines with themselves. The planner, reading row level security, expected a
-- dozen lines where a company has thousands, and compared every debit with
-- every credit: on 11 250 open lines, 31 million comparisons and ten seconds,
-- past the eight a request is given. The bank, the bank account and the
-- matching pages answered `canceling statement due to statement timeout`.
--
-- Three changes, the rows unchanged:
--
-- 1. A debit and a credit can only be a pair when they share a party, an
--    account and an amount. The lines are now gathered by that group first,
--    and only the lines of one group meet each other. The evidence, the order
--    and the rule "each line once, the strongest first" are the ones before.
-- 2. The pairs said were added to a JSON array, copied whole at each pair;
--    they are now kept in arrays grown in place, one per column.
-- 3. `matchable_lines()` asked `commercial_entity()` — a function that runs
--    its own query — for every open line. A contact with no parent is its
--    own commercial entity, as `commercial_entity()` answers it; the function
--    is now asked only about a contact that has one. A chain that loops is
--    still refused by name.
--
-- On the test database, 11 250 open lines: 11 s before, 0.3 s now; 22 500:
-- 47 s and 0.9 s (`tests/sure_pairs_volume.test.ts`).
--
-- No table, no column, no signature changes; the privileges stay as granted.

create or replace function matchable_lines(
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
  left join documents d on d.id = i.document_id
  left join contacts k  on k.id = i.contact_id
  where c.id = p_company_id
    and i.contact_id is not null
    and (l.currency_code is null or l.currency_code = c.currency_code or coalesce(l.amount_currency, 0) = 0)
    and (p_contact_id is null or i.contact_id in (select id from party));
$$;

create or replace function suggest_sure_pairs(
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
as $$
declare
  v_used    jsonb := '{}'::jsonb;
  -- The pairs said, one array per column, each grown in place.
  v_debit   uuid[]    := '{}';
  v_credit  uuid[]    := '{}';
  v_party   uuid[]    := '{}';
  v_account uuid[]    := '{}';
  v_amount  numeric[] := '{}';
  v_why     text[]    := '{}';
  v_at      date[]    := '{}';
  s         record;
  g         record;
  v_inv     uuid[];
  v_inv_at  date[];
  v_set     uuid[];
  v_set_at  date[];
  v_i       integer;
  v_j       integer;
begin
  -- 1. What the entries say: a line of one document and the line that
  --    settles it under that document's reference, and a line and the line
  --    of what undoes it. The strongest first; each line once. Only lines of
  --    one party, one account and one amount can be a pair: they meet within
  --    that group, never across the company.
  for s in
    with m as (
      select * from matchable_lines(p_company_id, p_contact_id)
    ),
    groups as (
      select m.party, m.account_id, m.amount_open,
             jsonb_agg(to_jsonb(m)) filter (where m.side = 'debit')  as debits,
             jsonb_agg(to_jsonb(m)) filter (where m.side = 'credit') as credits
      from m
      group by m.party, m.account_id, m.amount_open
      having count(*) filter (where m.side = 'debit') > 0
         and count(*) filter (where m.side = 'credit') > 0
    ),
    candidates as (
      select d.line_id as d_id, c.line_id as c_id, k.party, k.account_id, d.amount_open,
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
      from groups k
      cross join lateral jsonb_to_recordset(k.debits) as d(
        line_id uuid, amount_open numeric, entry_date date, entry_id uuid, reversed_entry_id uuid,
        document_id uuid, reversed_document_id uuid, document_number text, payment_reference text,
        entry_reference text)
      cross join lateral jsonb_to_recordset(k.credits) as c(
        line_id uuid, entry_date date, entry_id uuid, reversed_entry_id uuid, document_id uuid,
        reversed_document_id uuid, document_number text, payment_reference text, entry_reference text)
    )
    select x.*, case when x.same_document then 'same_document' else 'reversal' end as evidence
    from candidates x
    where x.same_document or x.reversal
    order by case when x.same_document then 1 else 2 end, x.d_at, x.d_id, x.c_at, x.c_id
  loop
    continue when v_used ? s.d_id::text or v_used ? s.c_id::text;
    v_used := v_used || jsonb_build_object(s.d_id::text, true, s.c_id::text, true);
    v_debit   := array_append(v_debit, s.d_id);
    v_credit  := array_append(v_credit, s.c_id);
    v_party   := array_append(v_party, s.party);
    v_account := array_append(v_account, s.account_id);
    v_amount  := array_append(v_amount, s.amount_open);
    v_why     := array_append(v_why, s.evidence);
    v_at      := array_append(v_at, s.d_at);
  end loop;

  -- 2. What the amounts say, of what is left, one counterparty, one account
  --    and one amount at a time.
  for g in
    with m as (
      select * from matchable_lines(p_company_id, p_contact_id) x
      where not v_used ? x.line_id::text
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
      v_debit   := array_append(v_debit, g.d_ids[1]);
      v_credit  := array_append(v_credit, g.c_ids[1]);
      v_party   := array_append(v_party, g.party);
      v_account := array_append(v_account, g.account_id);
      v_amount  := array_append(v_amount, g.amount_open);
      v_why     := array_append(v_why, 'unique_amount');
      v_at      := array_append(v_at, g.d_at[1]);
      continue;
    end if;

    -- Several of one amount: in date order. The invoice is the side the
    -- account owes on — the debit of a receivable, the credit of a payable —
    -- and each is paired with the first settlement dated on or after it that
    -- no older invoice took. A settlement dated before an invoice is never
    -- its pair; one dated before every invoice is never anybody's.
    if g.account_type = 'liability_payable' then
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
      v_debit   := array_append(v_debit, case when g.account_type = 'liability_payable' then v_set[v_j] else v_inv[v_i] end);
      v_credit  := array_append(v_credit, case when g.account_type = 'liability_payable' then v_inv[v_i] else v_set[v_j] end);
      v_party   := array_append(v_party, g.party);
      v_account := array_append(v_account, g.account_id);
      v_amount  := array_append(v_amount, g.amount_open);
      v_why     := array_append(v_why, 'recurring_in_date_order');
      v_at      := array_append(v_at, case when g.account_type = 'liability_payable' then v_set_at[v_j] else v_inv_at[v_i] end);
      v_j := v_j + 1;
    end loop;
  end loop;

  return query
    select o.debit, o.credit, o.party, o.account, o.amount, o.why
    from unnest(v_debit, v_credit, v_party, v_account, v_amount, v_why, v_at)
           as o(debit, credit, party, account, amount, why, at)
    join contacts ct on ct.id = o.party
    order by ct.name, ct.id, o.account::text, o.at, o.debit::text;
end;
$$;
