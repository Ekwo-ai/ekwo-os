-- Ekwo OS — duplicates are grouped by passing labels.
--
-- `suggest_duplicate_contacts()` (`20261103175933`, its account read by
-- `20261123203500`) took seconds on a company of a few thousand contacts as
-- soon as one group of them was large: three hundred contacts of one name, or
-- carrying one bank account, are one group of three hundred. Its pairs were
-- already found on a value — a number, an account, a word — never contact by
-- contact. The time went into the group: `walk` started from every contact
-- of a pair and followed every pair to every contact it reached, so a group
-- of n contacts gave n × n rows, each joined again to the n pairs of its
-- contact, at every round. Read in the plan of the test database, for one
-- group of 300 among 2 000 contacts: 5.9 s of 8.1 s in `walk`, and most of
-- the rest weighing the names of the 90 000 pairs of that group one by one.
--
-- **The group is now found by passing labels.** Every contact of a pair
-- starts with its own id as its label; at each round it takes the smallest
-- label among its own and those of the contacts it is paired with, then the
-- label its label carries; the rounds stop when no label moves. The labels
-- of a round are one row of two arrays, so a round is two hash joins on the
-- pairs, and a group is settled in a few rounds whatever its size. A group
-- is named by the smallest id it holds, compared as text, as before.
--
-- **Two names are weighed once for each pair of spellings.** Two contacts
-- whose names are one but for case and the spaces around them carry the same
-- words, so what they share with a third, and how far they agree with it,
-- is the same: it is computed for each pair of spellings, then joined back
-- to the pairs of contacts that carry them, whose sentences still name each
-- contact as it is written.
--
-- Measured through the function, 2 400 contacts of which 300 carry one name:
-- 4.3 s before, 0.7 s now; 600 of one name: 29 s before, 2.7 s now.
--
-- Nothing else moves: the same signature, the same columns, the same pairs,
-- the same scores, sentences, kept contact and proposed name. No table and
-- no index: the contacts of the company are read by the indexes they had,
-- and every join after that is on a value of the pool the function builds in
-- memory, which no index of a table can serve. A client of an earlier
-- release reads the function as it did. `tests/duplicate_contacts_volume.test.ts`
-- compares the two definitions on 2 000 contacts and more, and times this one.

set search_path = ekwo, pg_temp;

create or replace function ekwo.suggest_duplicate_contacts(
  p_company_id uuid,
  p_contact_types ekwo.contact_type[] default null
)
returns table (
  keep_id   uuid,
  absorb_id uuid,
  score     numeric,
  evidence  text,
  because   text,
  proposed_name text
)
language plpgsql
stable
security invoker
-- Every join below is on a value — a word, a number, an account, an id — and
-- the pool is the company's contacts of the types asked, thousands at most:
-- a hash join is right whatever the statistics of the moment say. Left to an
-- estimate of a handful of rows, the planner nests loops over two thousand
-- contacts and takes seconds.
set enable_nestloop = off
as $$
#variable_conflict use_column
declare
  v_policy matching_policy;
begin
  v_policy := matching_policy_of(p_company_id);

  return query
  with recursive
  -- The contacts that may still be merged: active, merged into nobody, of
  -- the types asked for, of any type when none is. Two sets of words: every
  -- word of the name (`tokens`), and those long enough to count (`words`).
  pool as materialized (
    select c.id, c.name, lower(trim(c.name)) as spelled, c.created_at, c.parent_id,
           c.name_words as tokens,
           significant_words(c.name, v_policy.minimum_word_length) as words,
           party_identifier(c.vat_number) as vat,
           party_identifier(c.registration_number) as registration,
           account_key(coalesce(c.account_identifier, c.iban)) as iban
    from contacts c
    where c.company_id = p_company_id
      and c.active
      and c.merged_into is null
      and (p_contact_types is null or c.contact_type = any (p_contact_types))
  ),
  -- 1. An identifier both carry: a number, a bank account on the contact or
  --    in a learned motif. Joined on its value, never contact by contact.
  keys as (
    select p.id, 'vat_number'::text as kind, p.vat as value, 'the VAT number'::text as what
    from pool p where p.vat is not null
    union
    select p.id, 'registration_number', p.registration, 'the registration number'
    from pool p where p.registration is not null
    union
    select p.id, 'account', p.iban, 'the bank account'
    from pool p where p.iban is not null
    union
    select p.id, 'account', account_key(m.value), 'the bank account'
    from contact_patterns m
    join pool p on p.id = m.contact_id
    where m.company_id = p_company_id
      and m.active
      and m.kind = 'counterparty_account'
      and account_key(m.value) is not null
  ),
  by_key as (
    select a.id as lo, b.id as hi, a.kind, 1.000::numeric as score,
           format('%s and %s carry %s %s', pa.name, pb.name, a.what, a.value) as because
    from keys a
    join keys b on b.kind = a.kind and b.value = a.value and b.id > a.id
    join pool pa on pa.id = a.id
    join pool pb on pb.id = b.id
  ),
  -- 2. The name. How many contacts carry each word, at any length: what a
  --    word weighs.
  reach as (
    select u.word, count(*) as contacts
    from pool p cross join lateral unnest(p.tokens) as u(word)
    group by u.word
  ),
  holders as (
    select p.id, u.word
    from pool p cross join lateral unnest(p.words) as u(word)
  ),
  rarest as (
    select distinct on (h.id) h.id, h.word
    from holders h join reach r on r.word = h.word
    order by h.id, r.contacts, h.word
  ),
  -- Directed: `a` is the name read as the shorter, and its rarest
  -- significant word is in the name of `b`.
  name_pairs as (
    select r.id as a_id, h.id as b_id
    from rarest r
    join holders h on h.word = r.word and h.id <> r.id
    union
    -- The same name with no word long enough to count still names one party.
    select a.id, b.id
    from pool a
    join pool b on b.spelled = a.spelled and b.id <> a.id
  ),
  -- Two contacts spelled alike — one name but for its case and the spaces
  -- around it — carry the same words, and read alike against any third. How
  -- far two names agree is therefore weighed once for each pair of
  -- spellings, however many contacts carry them: three hundred contacts of
  -- one name are one pair of spellings, not ninety thousand pairs.
  spelling as (
    select distinct on (p.spelled) p.spelled, p.tokens, p.words
    from pool p
    order by p.spelled
  ),
  spellings as (
    select n.a_spelled, a.tokens as a_tokens, a.words as a_words,
           n.b_spelled, b.tokens as b_tokens, b.words as b_words
    from (
      select distinct a.spelled as a_spelled, b.spelled as b_spelled
      from name_pairs n
      join pool a on a.id = n.a_id
      join pool b on b.id = n.b_id
    ) n
    join spelling a on a.spelled = n.a_spelled
    join spelling b on b.spelled = n.b_spelled
  ),
  -- What the two share — the significant words of `a` in `b` — and what only
  -- one of them says — every word of `a` missing from `b`, the significant
  -- words of `b` missing from `a` — each word at 1 over the contacts that
  -- carry it. Two names spelled alike agree without being weighed.
  weighed as (
    select n.a_spelled, n.b_spelled,
           coalesce(sum(1::numeric / r.contacts)
                      filter (where s.side = 'a' and s.shared
                                and length(s.word) >= v_policy.minimum_word_length), 0) as shared,
           coalesce(sum(1::numeric / r.contacts) filter (where not s.shared), 0) as apart
    from spellings n
    cross join lateral (
      select 'a'::text as side, u.word, u.word = any (n.b_tokens) as shared
      from unnest(n.a_tokens) as u(word)
      union all
      select 'b', u.word, u.word = any (n.a_tokens)
      from unnest(n.b_words) as u(word)
    ) s
    join reach r on r.word = s.word
    where n.a_spelled <> n.b_spelled
    group by n.a_spelled, n.b_spelled
  ),
  -- Materialized, so that the agreement is computed once a pair of
  -- spellings and not again for every pair of contacts it is joined to.
  agreeing as materialized (
    select n.a_spelled, n.b_spelled,
           name_agreement(n.a_spelled, n.a_words, n.b_spelled, n.b_words) as agreement
    from spellings n
    left join weighed w on w.a_spelled = n.a_spelled and w.b_spelled = n.b_spelled
    where n.a_spelled = n.b_spelled
       or (w.shared > 0 and w.apart <= w.shared)
  ),
  named as (
    select n.a_id, n.b_id, a.name as a_name, b.name as b_name, a.words, b.words as b_words,
           g.agreement,
           -- How many contacts the name of `a` agrees with, as
           -- contact_candidates() counts what a text reaches.
           count(*) over (partition by n.a_id) as reached
    from name_pairs n
    join pool a on a.id = n.a_id
    join pool b on b.id = n.b_id
    join agreeing g on g.a_spelled = a.spelled and g.b_spelled = b.spelled
  ),
  -- One sentence a pair, from the direction that says it best: the higher
  -- score, then the name whose words are all in the other, then the shorter.
  by_name as (
    select distinct on (least(n.a_id, n.b_id), greatest(n.a_id, n.b_id))
           least(n.a_id, n.b_id) as lo, greatest(n.a_id, n.b_id) as hi, 'name'::text as kind,
           name_among_several(n.agreement, n.reached) as score,
           case
             when n.agreement >= 0.950 then format('%s and %s carry the same name', n.a_name, n.b_name)
             when n.words @> n.b_words and n.words <@ n.b_words
               then format('%s and %s carry the same words: %s', n.a_name, n.b_name,
                           array_to_string(array(select unnest(n.words) order by 1), ', '))
             when n.words <@ n.b_words then format('every word of %s is in %s', n.a_name, n.b_name)
             else format('%s and %s share %s, and what only one of them carries is common', n.a_name, n.b_name,
                         array_to_string(array(select unnest(n.words) intersect select unnest(n.b_words) order by 1), ', '))
           end
           || case when n.reached > 1 and n.agreement < 0.950
                   then format('; the words of %s are in the names of %s contacts', n.a_name, n.reached)
                   else '' end as because
    from named n
    where n.agreement is not null
      and name_among_several(n.agreement, n.reached) >= v_policy.name_threshold
    order by least(n.a_id, n.b_id), greatest(n.a_id, n.b_id),
             name_among_several(n.agreement, n.reached) desc,
             (n.words <@ n.b_words) desc, cardinality(n.words), n.a_name
  ),
  -- The strongest sentence of each kind of evidence, for each pair.
  facts as (
    select distinct on (e.lo, e.hi, e.kind) e.lo, e.hi, e.kind, e.score, e.because,
           array_position(array['vat_number', 'registration_number', 'account', 'name'], e.kind) as rank
    from (select * from by_key union all select * from by_name) e
    order by e.lo, e.hi, e.kind, e.score desc, e.because
  ),
  pairs as (
    select e.lo, e.hi, max(e.score) as score,
           string_agg(e.kind, ',' order by e.score desc, e.rank) as evidence,
           string_agg(e.because, '; ' order by e.score desc, e.rank) as because,
           count(*) as kinds
    from facts e
    join pool a on a.id = e.lo
    join pool b on b.id = e.hi
    -- What merge_contacts() would refuse, and a contact with its own branch.
    where not (a.vat is not null and b.vat is not null and a.vat <> b.vat)
      and not (a.registration is not null and b.registration is not null and a.registration <> b.registration)
      and a.parent_id is distinct from b.id
      and b.parent_id is distinct from a.id
    group by e.lo, e.hi
  ),
  -- 3. The group. The contacts the pairs join, directly or through a third,
  --    named by the smallest id they reach (uuid has no min: compared as
  --    text). Found by passing labels, never by walking every path: each
  --    contact starts with its own id, takes at each round the smallest
  --    label among itself and the contacts it is paired with, then the label
  --    its label carries. All the labels of one round are one row, two
  --    arrays, so a round is two joins on the pairs whatever the size of a
  --    group, and the rounds stop when no label moves. Walking from each
  --    contact to every contact it reaches took the cube of a group's size,
  --    seconds for one group of three hundred contacts of one name.
  edges as (
    select x.lo::text as id, x.hi::text as other from pairs x
    union all
    select x.hi::text, x.lo::text from pairs x
  ),
  walk(ids, labels, moved) as (
    select array_agg(e.id order by e.id), array_agg(e.id order by e.id), true
    from (select distinct e.id from edges e) e
    union all
    select r.ids, r.labels, r.labels is distinct from w.labels
    from walk w
    cross join lateral (
      with hooked as (
        select l.id, least(l.label, min(n.label)) as label
        from unnest(w.ids, w.labels) as l(id, label)
        join edges e on e.id = l.id
        join unnest(w.ids, w.labels) as n(id, label) on n.id = e.other
        group by l.id, l.label
      )
      select array_agg(h.id order by h.id) as ids, array_agg(j.label order by h.id) as labels
      from hooked h
      join hooked j on j.id = h.label
    ) r
    where w.moved
  ),
  grouped as (
    select g.id::uuid as id, g.label::uuid as root
    from walk w
    cross join lateral unnest(w.ids, w.labels) as g(id, label)
    where not w.moved
  ),
  -- What the books name each contact of a group by: its ledger lines and its
  -- documents.
  activity as (
    select p.id, p.created_at,
           (select count(*) from entry_lines l where l.contact_id = p.id and l.company_id = p_company_id)
         + (select count(*) from documents d where d.contact_id = p.id and d.company_id = p_company_id) as uses
    from pool p
    where p.id in (select g.id from grouped g)
  ),
  kept as (
    select distinct on (g.root) g.root, g.id as keep_id
    from grouped g
    join activity a on a.id = g.id
    order by g.root, a.uses desc, a.created_at, g.id
  ),
  -- 4. The name proposed for the group: each word of each name, with how many
  --    contacts outside the group carry it.
  carried as (
    select g.root, g.id, u.word,
           r.contacts - count(*) over (partition by g.root, u.word) as outside
    from grouped g
    join pool p on p.id = g.id
    cross join lateral unnest(p.tokens) as u(word)
    join reach r on r.word = u.word
  ),
  simplest as (
    select distinct on (c.root) c.root, p.name
    from (
      select c.root, c.id,
             count(*) filter (where c.outside > 0) as common,
             count(*) as words
      from carried c
      group by c.root, c.id
    ) c
    join pool p on p.id = c.id
    join kept k on k.root = c.root
    order by c.root, c.common, c.words, length(p.name), (c.id = k.keep_id) desc, p.name
  ),
  -- 5. One row per contact absorbed, with its strongest pair — the pair with
  --    the kept contact first — and the name proposed for the group.
  sides as (
    select x.lo as id, x.hi as other, x.score, x.evidence, x.because, x.kinds from pairs x
    union all
    select x.hi, x.lo, x.score, x.evidence, x.because, x.kinds from pairs x
  ),
  told as (
    select distinct on (g.id) k.keep_id, g.id as absorb_id, g.root, s.score, s.evidence, s.because, s.kinds
    from grouped g
    join kept k on k.root = g.root
    join sides s on s.id = g.id
    where g.id <> k.keep_id
    order by g.id, (s.other = k.keep_id) desc, s.score desc, s.kinds desc, s.because
  )
  select t.keep_id, t.absorb_id, t.score, t.evidence, t.because,
         coalesce(s.name, pk.name)
  from told t
  join pool pa on pa.id = t.absorb_id
  join pool pk on pk.id = t.keep_id
  left join simplest s on s.root = t.root
  -- What merge_contacts() would refuse of a contact and the kept one, joined
  -- through a third.
  where not (pa.vat is not null and pk.vat is not null and pa.vat <> pk.vat)
    and not (pa.registration is not null and pk.registration is not null and pa.registration <> pk.registration)
    and pa.parent_id is distinct from pk.id
    and pk.parent_id is distinct from pa.id
  order by t.score desc, t.kinds desc, t.because;
end;
$$;

comment on function ekwo.suggest_duplicate_contacts(uuid, ekwo.contact_type[]) is
  'The contacts of a company that are probably one party (decision 0075): one row per contact to absorb, strongest first — keep_id, the contact of its group the most ledger lines and documents name (then the older), absorb_id, score from 0 to 1, evidence (the kinds, strongest first, comma-separated: vat_number, registration_number, account, name), because (the evidence in sentences) and proposed_name, the simplest name the group carries (the fewest words carried by contacts outside the group, then the fewest words, then the shortest). The pairs are found on the same VAT or registration number (party_identifier()), the same bank account on the contact or in a learned motif (account_key()), both scoring 1, and by name, each word weighing 1 over the contacts of the company that carry it, scored as contact_candidates() scores a name; the contacts a chain of pairs joins are one group, with one contact to keep. Rows of one group share their keep_id. A pair across companies, with two different VAT or registration numbers, or of a contact and its own parent is never proposed. It writes nothing and decides nothing; merge_contacts() joins a pair a person chose, and the name proposed is written only by the person. p_contact_types keeps the contacts of those types only, every contact when null: the page of the books asks for the parties of the books (customer, supplier, both), the relation-client screen for the rest.';

revoke execute on function ekwo.suggest_duplicate_contacts(uuid, ekwo.contact_type[]) from public, anon;
grant execute on function ekwo.suggest_duplicate_contacts(uuid, ekwo.contact_type[]) to authenticated, service_role;
