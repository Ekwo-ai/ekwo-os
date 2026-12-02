-- Ekwo OS — the lines that name nobody are weighed together, not one by one.
--
-- `suggest_line_contacts()` (`20261018210500`) asked `contact_candidates()`
-- once for every open receivable or payable line that names nobody. Each call
-- is a statement of its own: it reads the matching policy, splits the text of
-- the line, and then walks every active contact of the company to compare
-- their words with the line's, every document of the company to compare its
-- three references with the line's numbers, and every motif. Nothing of one
-- call serves the next, so the time is the number of lines times the size of
-- the company.
--
-- Measured on the test database (PGlite), with 21 700 contacts, 3 000
-- documents and 2 000 lines that name nobody, about 70 000 candidates in all
-- (`tests/line_contacts_volume.test.ts`): about eleven milliseconds a line,
-- 23 s for the screen. A GIN index on `contacts.name_words` left it where it
-- was: the cost is the call, repeated for every line, not the lookup. The
-- same books are now computed in 0.7 s, and every row received in 0.9 s.
--
-- **One statement for all the lines.** The scoring moves, unchanged, into
-- `contact_candidates_of(company, where, facts)`, which takes the facts of
-- any number of lines as a JSON array and answers the candidates of each,
-- named by its position in the array. Every piece of evidence becomes a join
-- on a value — the account key, a number of a document, a word of a name —
-- so the contacts, the documents and the motifs are read once for every line
-- together:
--
--   * a contact is reached by name when one of its words (`name_words`) is
--     one of the line's significant words, which is what `&&` asked of the
--     two arrays: the words of each side are unnested and joined;
--   * a document is reached when one of its references, trimmed as before,
--     is one of the numbers in the line's text: the same equality, joined.
--
-- What is computed on what was reached is the text of `20261019104812` as
-- `20261123203500` left it — the contact's account read as the value of its
-- scheme, its former `iban` where it has none:
-- `name_agreement()`, `name_among_several()`, the same sentences, the same
-- cap; and every count — the contacts a text reaches by name, the
-- alternatives of each kind of evidence — is now counted for each line.
-- One thing is written differently: when a line shares several words with a
-- name, the sentence lists them in the order of the name's words, which is
-- alphabetical. They came in the order of the hash table of an `intersect`
-- before, which depended on the plan of the moment and that no reader could
-- rely on; the words listed are the same.
--
-- `contact_candidates()` keeps its signature and its rows: it is
-- `contact_candidates_of()` asked about one line. It stays the one scoring
-- path, for a statement line as for a ledger line, so the two can never
-- disagree. Asked about one line alone it is a little slower than it was —
-- 17 ms a call against 12 ms on the books above, where every call still
-- reads the 21 700 contacts — which a statement line pays once.
-- `suggest_line_contacts()` keeps its signature, its columns and its rows;
-- it builds the facts of its lines with `line_contact_facts()`, as before,
-- and asks once. `contact_candidates_of()` also answers the name of each
-- contact, which it has read, so the caller does not read it again.
--
-- `name_agreement()` gives the same score in PL/pgSQL, without the two
-- queries it ran for every pair (section 1).
--
-- No table, no index, no column. A client of an earlier release reads the
-- functions as it did; the new one is read by them, as the caller, under the
-- caller's rights.

set search_path = ekwo, pg_temp;

-- ---------------------------------------------------------------------------
-- 1. name_agreement — `20261019104812`, the same score without a query
-- ---------------------------------------------------------------------------
--
-- The score of a name is asked once for every line and every contact the
-- line reaches: tens of thousands of times for one screen. Written in SQL, it
-- ran two `intersect` queries for each, and a function whose body holds a
-- query is never folded into the statement that calls it. The same three
-- shapes are now read in order by PL/pgSQL, and the words the two sides share
-- are counted by walking the shorter list: each distinct word of the name
-- that the text also carries, counted once, which is what the cardinality of
-- the `intersect` counted. The answer is the same for every pair of arrays.

create or replace function ekwo.name_agreement(p_text text, p_words text[], p_name text, p_name_words text[])
returns numeric
language plpgsql
immutable
as $$
declare
  v_shared integer := 0;
  v_i      integer;
begin
  -- From the shape that says the most to the one that says the least: the
  -- text is the whole name; every word of one is in the other; some words are
  -- shared, scored by how much of the shorter they cover.
  if lower(trim(p_name)) = lower(trim(coalesce(p_text, ''))) then
    return 0.950;
  end if;
  if cardinality(p_name_words) > 0 and p_name_words <@ p_words then
    return 0.900;
  end if;
  if cardinality(p_name_words) > 0 and p_words <@ p_name_words then
    return 0.900;
  end if;
  -- A word of the name is shared when the text carries it, and counted at its
  -- first place in the name only. `array_position()` compares as `intersect`
  -- does, a null being the same as a null.
  if cardinality(p_name_words) > 0 and cardinality(p_words) > 0 then
    for v_i in array_lower(p_name_words, 1)..array_upper(p_name_words, 1) loop
      if array_position(p_words, p_name_words[v_i]) is not null
         and array_position(p_name_words, p_name_words[v_i]) = v_i then
        v_shared := v_shared + 1;
      end if;
    end loop;
  end if;
  if v_shared > 0 then
    return 0.650 + 0.250 * (
      v_shared::numeric / least(cardinality(p_name_words), cardinality(p_words))
    );
  end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. contact_candidates_of — the scoring of `contact_candidates()`, for many
--    lines at once
-- ---------------------------------------------------------------------------

create function ekwo.contact_candidates_of(
  p_company_id uuid,
  p_where      text,
  p_facts      jsonb
)
returns table (
  fact         integer,
  contact_id   uuid,
  name         text,
  score        numeric,
  method       text,
  because      text,
  alternatives integer
)
language plpgsql
stable
security invoker
-- Tens of rows for each line, for thousands of lines: what the caller joins
-- the answer to is better hashed than looked up row by row.
rows 10000
set search_path = ekwo, pg_temp
as $$
#variable_conflict use_column
begin
  -- PL/pgSQL for its plan, which is kept from one call to the next: a
  -- statement line is asked about alone, one call at a time.
  return query
  with
  policy as (
    select * from matching_policy_of(p_company_id)
  ),
  -- The facts of each line, by their position in the array: the arguments
  -- `contact_candidates()` takes, under the same names.
  facts as (
    select f.n::integer                         as fact,
           f.x->>'name'                         as name,
           f.x->>'description'                  as description,
           f.x->>'account'                      as account,
           (f.x->>'amount')::numeric            as amount,
           (f.x->>'currency')::char(3)          as currency,
           case when jsonb_typeof(f.x->'document_types') = 'array'
                then array(select jsonb_array_elements_text(f.x->'document_types'))::doc_type[]
           end                                  as document_types,
           significant_words(f.x->>'words', p.minimum_word_length) as words,
           -- The text as a motif reads it, lowered once for every motif.
           lower(trim(f.x->>'name'))            as name_key,
           lower(f.x->>'description')           as description_key
    from jsonb_array_elements(coalesce(p_facts, '[]'::jsonb)) with ordinality as f(x, n)
    cross join policy p
  ),
  -- The pieces of the text a document number could be: split on what no
  -- number is written with, the punctuation around them trimmed, as long as a
  -- word has to be to count and with a digit in them — a number is not a word.
  -- None when no document type is asked for.
  tokens as (
    select distinct f.fact, f.document_types, t.token
    from facts f
    cross join policy p
    cross join lateral regexp_split_to_table(lower(coalesce(f.description, '')), '[^[:alnum:]/._-]+') as raw(piece)
    cross join lateral (select btrim(raw.piece, '/._-') as token) t
    where f.document_types is not null
      and length(t.token) >= p.minimum_word_length
      and t.token ~ '[0-9]'
  ),
  -- 1. The account the money moved from or to. An account identifier is not a
  --    resemblance: either the line carried the one recorded against the
  --    contact, or it did not. Hence a score of 1, and the only evidence that
  --    needs no threshold. The contact's account is the value of its scheme,
  --    its former `iban` where it has none (`20261123203500`).
  by_account as (
    select f.fact, c.id, c.name, 1::numeric as score, 'account'::text as method,
           format('%s carries the account recorded against %s', p_where, c.name) as because
    from facts f
    join contacts c on account_key(coalesce(c.account_identifier, c.iban)) = account_key(f.account)
    where c.company_id = p_company_id
      and f.account is not null
      and coalesce(c.account_identifier, c.iban) is not null
    union
    select f.fact, p.contact_id, c.name, 1::numeric, 'account',
           format('a motif of %s carries this account', c.name)
    from facts f
    join contact_patterns p on account_key(p.value) = account_key(f.account)
    join contacts c on c.id = p.contact_id
    where p.company_id = p_company_id
      and p.active
      and p.kind = 'counterparty_account'
      and f.account is not null
  ),
  -- 2. A motif that was learned or declared. Its score is its confidence: what
  --    it has been worth so far, and nothing else.
  by_pattern as (
    select f.fact, p.contact_id as id, c.name, p.confidence as score,
           ('pattern:' || p.kind::text)::text as method,
           format('%s, a motif of %s confirmed %s of %s times',
                  coalesce(p.value, format('%s to %s', p.amount_min, p.amount_max)),
                  c.name, p.success_count, p.usage_count) as because
    from (
      select p.*, lower(trim(p.value)) as value_key, lower(p.value) as value_lower
      from contact_patterns p
      where p.company_id = p_company_id
        and p.active
    ) p
    join contacts c on c.id = p.contact_id
    cross join facts f
    where case p.kind
            when 'name_variation' then
              f.name is not null
              and f.name_key = p.value_key
            when 'description_keyword' then
              f.description is not null
              and position(p.value_lower in f.description_key) > 0
              and not exists (
                select 1 from unnest(coalesce(p.exclude_words, '{}'::text[])) as x(word)
                where position(lower(x.word) in f.description_key) > 0
              )
            when 'amount_range' then
              p.currency_code = f.currency
              and abs(f.amount) between p.amount_min and p.amount_max
            else false
          end
  ),
  -- 3. The number of a document of the company, of the types asked for: its
  --    own number, the supplier's number of a purchase, the reference its
  --    payment quotes. A number is an identification, not a resemblance — it
  --    names the document, and the document names its contact — so it scores
  --    just under an account. One row per line and contact: two documents of
  --    one contact are one piece of evidence, two contacts are a coincidence.
  --    Only the references that are one of the numbers of some line are kept.
  refs as (
    select d.id, d.contact_id, d.doc_type, d.document_date, r.ref,
           lower(btrim(r.ref, '+*/._- ')) as token
    from documents d
    join contacts c on c.id = d.contact_id and c.company_id = d.company_id
    cross join lateral (values (d.number), (d.supplier_reference), (d.payment_reference)) as r(ref)
    where d.company_id = p_company_id
      and r.ref is not null
      and lower(btrim(r.ref, '+*/._- ')) in (select t.token from tokens t)
  ),
  by_document as (
    select distinct on (t.fact, d.contact_id)
           t.fact, d.contact_id as id, c.name, 0.980::numeric as score, 'document'::text as method,
           format('%s names %s %s of %s', p_where, replace(d.doc_type::text, '_', ' '), d.ref, c.name) as because
    from tokens t
    join refs d  on d.token = t.token
    join contacts c on c.id = d.contact_id
    where d.doc_type = any(t.document_types)
    order by t.fact, d.contact_id, d.document_date desc nulls last, d.id
  ),
  -- 4. The name, compared word by word. A contact is weighed for a line when
  --    one of its words is one of the line's: the `&&` of the two arrays,
  --    written as a join on the word so that it is done once for all lines.
  -- Each word a line shares with a contact. Many lines: the words of every
  -- contact are joined to the words of every line, once. One line — a
  -- statement line asked about alone — the contacts are read with `&&`, as
  -- before, which is cheaper than unnesting the words of all of them. The two
  -- give the same rows; only one of them runs.
  word_hits as materialized (
    select f.fact, c.id, fw.word
    from facts f
    cross join lateral unnest(f.words) as fw(word)
    join (
      select c.id, cw.word
      from contacts c
      cross join lateral unnest(c.name_words) as cw(word)
      where c.company_id = p_company_id
        and c.active
    ) c on c.word = fw.word
    where (select count(*) from facts) > 1
    union all
    select f.fact, c.id, fw.word
    from facts f
    join contacts c on c.name_words && f.words
    cross join lateral unnest(f.words) as fw(word)
    where (select count(*) from facts) = 1
      and c.company_id = p_company_id
      and c.active
      and fw.word = any(c.name_words)
  ),
  reached as (
    select h.fact, h.id, array_agg(h.word order by h.word) as shared
    from word_hits h
    group by h.fact, h.id
  ),
  -- Each contact reached is weighed once for each line, and its own words
  -- are read once: what is computed here is read by the filter and by the
  -- sentence below, never again per use.
  --
  -- The words of a name long enough to count are its `name_words` — the
  -- stored `significant_words(name, 1)`, in its order — kept from the
  -- shortest that counts, which is `significant_words(name, minimum)`
  -- without splitting the name again. The words it shares with the line are
  -- the ones the join met, in that same order.
  named as materialized (
    select c.id, c.name,
           array(select x from unnest(c.name_words) with ordinality as u(x, i)
                 where length(x) >= p.minimum_word_length order by i) as words
    from contacts c
    cross join policy p
    where c.id in (select r.id from reached r)
  ),
  weighed as materialized (
    select r.fact, c.id, c.name, r.shared,
           name_agreement(f.name, f.words, c.name, c.words) as score
    from reached r
    join facts f on f.fact = r.fact
    join named c on c.id = r.id
  ),
  by_name as (
    select w.fact, w.id, w.name, w.score, w.shared
    from weighed w
    cross join policy p
    where w.score is not null
      and w.score >= p.name_threshold
  ),
  -- A text whose words reach several contacts names none of them for sure
  -- (decision 0072): each is capped at 0.600, below what a single name earns,
  -- and says how many the text reached. A label that is a contact's whole
  -- name is that contact, and keeps its 0.950. The contacts a line reaches
  -- are counted once for each line, and its sentence written once.
  reached_by_name as (
    select n.fact, count(*) as reached
    from by_name n
    group by n.fact
  ),
  by_name_among as (
    select n.fact, n.id, n.name,
           name_among_several(n.score, r.reached) as score,
           'name'::text as method,
           case when r.reached > 1 and n.score < 0.950
                then format('the name on %s shares %s with %s; the text reaches %s contacts by name',
                            p_where, array_to_string(n.shared, ', '), n.name, r.reached)
                else format('the name on %s shares %s with %s',
                            p_where, array_to_string(n.shared, ', '), n.name)
           end as because
    from by_name n
    join reached_by_name r on r.fact = n.fact
  ),
  all_candidates as (
    select * from by_account
    union all select * from by_pattern
    union all select * from by_document
    union all select * from by_name_among
  )
  select a.fact, a.id, a.name, a.score, a.method, a.because,
         count(*) over (partition by a.fact, a.method)::integer
  from all_candidates a;
end;
$$;

comment on function ekwo.contact_candidates_of(uuid, text, jsonb) is
  'The scoring of contact_candidates(), for the facts of many lines at once: p_facts is a JSON array of objects with the arguments contact_candidates() takes — name, description, words, account, amount, currency, document_types (an array of document types, or null for none) — and each row names its line by its position in the array (fact, from 1). The candidates of a line, their scores, sentences and alternatives are the ones contact_candidates() gives that line alone. Unordered. Read by contact_candidates() and suggest_line_contacts(); it writes nothing and decides nothing.';

revoke execute on function ekwo.contact_candidates_of(uuid, text, jsonb) from public, anon;
grant execute on function ekwo.contact_candidates_of(uuid, text, jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. contact_candidates — `20261019104812`, one line asked of the above
-- ---------------------------------------------------------------------------

create or replace function ekwo.contact_candidates(
  p_company_id     uuid,
  p_where          text,
  p_name           text,
  p_description    text,
  p_words          text,
  p_account        text,
  p_amount         numeric,
  p_currency       char(3),
  p_document_types doc_type[] default null
)
returns table (
  contact_id   uuid,
  score        numeric,
  method       text,
  because      text,
  alternatives integer
)
language sql
stable
security invoker
set search_path = ekwo, pg_temp
as $$
  select c.contact_id, c.score, c.method, c.because, c.alternatives
  from contact_candidates_of(
         p_company_id, p_where,
         jsonb_build_array(jsonb_build_object(
           'name', p_name, 'description', p_description, 'words', p_words, 'account', p_account,
           'amount', p_amount, 'currency', p_currency, 'document_types', to_jsonb(p_document_types)))) c
  order by c.score desc, c.method;
$$;

-- ---------------------------------------------------------------------------
-- 4. suggest_line_contacts — `20261018210500`, every line asked at once
-- ---------------------------------------------------------------------------

create or replace function ekwo.suggest_line_contacts(
  p_company_id uuid,
  p_line_ids   uuid[] default null
)
returns table (
  line_id      uuid,
  contact_id   uuid,
  name         text,
  score        numeric,
  method       text,
  because      text,
  alternatives integer
)
language sql
stable
security invoker
as $$
  with lines as (
    select l.id
    from entry_lines l
    join entries e  on e.id = l.entry_id and e.company_id = l.company_id
    join accounts a on a.id = l.account_id and a.company_id = l.company_id
    where l.company_id = p_company_id
      and (p_line_ids is null or l.id = any(p_line_ids))
      and e.state = 'posted'
      and l.contact_id is null
      and a.account_type in ('asset_receivable', 'liability_payable')
      and l.matched_amount = 0
      and l.matching_number is null
      and abs(l.balance) > 0
      -- A person decided this one names nobody (decision 0072).
      and not exists (select 1 from lines_left_unnamed u where u.line_id = l.id)
  ),
  facts as (
    select row_number() over (order by f.line_id)::integer as fact, f.*
    from lines ln
    cross join lateral line_contact_facts(ln.id) f
  ),
  -- Every line's facts in one array; each candidate comes back with the
  -- position of its line.
  found as (
    select f.line_id, s.contact_id, s.name, s.score, s.method, s.because, s.alternatives
    from contact_candidates_of(
           p_company_id, 'the line',
           (select coalesce(jsonb_agg(jsonb_build_object(
                     'name', x.name, 'description', x.content, 'words', x.content, 'account', null,
                     'amount', x.amount, 'currency', x.currency_code,
                     'document_types', to_jsonb(x.document_types)) order by x.fact), '[]'::jsonb)
              from facts x)) s
    join facts f on f.fact = s.fact
  ),
  -- The strongest piece of evidence for each contact of each line: a contact
  -- named by a document and by its name is one candidate, said once, with the
  -- better reason.
  best as (
    select distinct on (s.line_id, s.contact_id)
           s.line_id, s.contact_id, s.name, s.score, s.method, s.because, s.alternatives
    from found s
    order by s.line_id, s.contact_id, s.score desc, s.method
  )
  select b.line_id, b.contact_id, b.name, b.score, b.method, b.because, b.alternatives
  from best b
  order by b.line_id, b.score desc, b.method, b.name;
$$;
