-- Ekwo OS — the product of an issued line is not named in a closed financial
-- year (decision 0101, amended).
--
-- `20261204124528_an_issued_line_names_its_product_once` let
-- `set_line_product()` name the product of an issued line in a locked period
-- and in a closed financial year alike, because no amount moves. A management
-- axis is reclassified while the books of its year are open, and the closing
-- of a year is what says they are not: `product_report()` of a closed year
-- answers after its closing what it answered when it was closed.
--
--   * **A closed financial year: refused, by name.** The year of a line is the
--     year its document's accounting date falls in —
--     `coalesce(accounting_date, document_date)`, the date `post_document()`
--     books the entry on and the split of its ledger lines is judged by. The
--     refusal is `fiscal_year_closed`, in the sentence `assert_period_open()`
--     already says it with, and it names the way out: reopening the year with
--     `reopen_fiscal_year()`, which a final close does not allow.
--   * **A locked period of an open year: still allowed.** A lock date protects
--     amounts and declarations, and naming a product moves none. This is why
--     the rule is written here rather than by calling `assert_period_open()`,
--     which refuses both.
--
-- The rule sits in the guard of an issued line, inside its one exemption, as
-- well as in `set_line_product()`, as the other conditions of the naming do:
-- the function says it before it writes, and the guard holds it for an update
-- written with the setting raised by hand. `set_line_products()` adds no rule
-- and does not change: the refusal carries the errcode of the others
-- (`55006`), so its pair is answered on its own row and the others named.
--
-- No table, no column, no new function: two functions replaced whole, with
-- their signatures, and three comments. Part of 0.33.0, which is not
-- released yet; the floor of the packages stays at 0.19.0.

-- ---------------------------------------------------------------------------
-- 1. The guard of an issued line — `20261204124528`, and a closed year
-- ---------------------------------------------------------------------------

create or replace function ekwo.document_lines_guard_posted()
returns trigger
language plpgsql
security definer
set search_path = ekwo, pg_temp
as $function$
declare
  v_state   doc_state;
  v_number  text;
  v_type    doc_type;
  v_date    date;
  v_moved   text[];
begin
  -- A line written into a company the writer may not know of: nothing is
  -- read for it. And the document a line names is looked for in the line's
  -- own company: one of another company is, to this trigger, one that does
  -- not exist, and the foreign key refuses it as it refuses an id nobody
  -- holds.
  if tg_op <> 'DELETE' then
    perform assert_writes_into_known_company(new.company_id);
  end if;

  select d.state, d.number, d.doc_type, coalesce(d.accounting_date, d.document_date)
    into v_state, v_number, v_type, v_date
    from documents d
   where d.id = coalesce(new.document_id, old.document_id)
     and d.company_id = coalesce(new.company_id, old.company_id);

  -- No document: it is being deleted, and its lines with it. Whether *that*
  -- was allowed is the question documents_guard_posted() answered.
  if not found or v_state = 'draft' then
    -- A line does not leave a posted document for a draft either.
    if tg_op = 'UPDATE' and new.document_id is distinct from old.document_id then
      select d.state, d.number, d.doc_type into v_state, v_number, v_type
        from documents d where d.id = old.document_id and d.company_id = old.company_id;
      if found and v_state <> 'draft' then
        raise exception 'document_posted: a line of % % was issued with it and stays on it.',
          v_type, coalesce(v_number, old.document_id::text)
          using errcode = '55006';
      end if;
    end if;
    return coalesce(new, old);
  end if;

  if tg_op = 'DELETE' then
    if not exists (select 1 from companies c where c.id = old.company_id) then
      return old;
    end if;
    raise exception 'document_posted: line % of % % was issued and cannot be deleted. Credit the document and issue another.',
      old.sequence, v_type, coalesce(v_number, old.document_id::text)
      using errcode = '55006';
  end if;

  if tg_op = 'INSERT' then
    raise exception 'document_posted: % % was issued with the lines it has, and takes no other. Credit it and issue another.',
      v_type, coalesce(v_number, new.document_id::text)
      using errcode = '55006';
  end if;

  select array_agg(n.key order by n.key)
    into v_moved
    from jsonb_each(to_jsonb(new)) n
    join jsonb_each(to_jsonb(old)) o on o.key = n.key
   where n.value is distinct from o.value
     and n.key <> 'updated_at';

  -- The one exemption (decision 0101): the product of an issued product line
  -- that names none, named once, by set_line_product() — which raises the
  -- setting with the id of this very line — for a caller who may write a
  -- line, and while the financial year of its document is open. Everything
  -- else of the row is held to the rule below, and the act is written to the
  -- trail here, where it is let through.
  if v_moved = array['product_id']
     and old.product_id is null
     and new.product_id is not null
     and old.line_type = 'product'
     and v_state = 'posted'
     and coalesce(current_setting('ekwo.naming_line_product', true), '') = old.id::text
  then
    if not is_installer() and not has_capability(old.company_id, 'documents.write') then
      raise exception 'not_allowed: naming the product of a line in this company needs documents.write'
        using errcode = '42501';
    end if;
    -- product_report() of a closed year does not change after its closing. A
    -- lock date alone does not refuse: it protects amounts, and none moves.
    if exists (select 1 from fiscal_years f
                where f.company_id = old.company_id
                  and f.is_closed
                  and v_date between f.start_date and f.end_date) then
      raise exception 'fiscal_year_closed: % falls in a closed fiscal year. The product of line % of % % is named while its year is open: reopen the year (reopen_fiscal_year()), where its close was not final, and name it there.',
        v_date, old.sequence, v_type, coalesce(v_number, old.document_id::text)
        using errcode = '55006';
    end if;
    perform audit_record(
      old.company_id, 'document_lines', old.id,
      format('%s/%s', coalesce(v_number, old.document_id::text), old.sequence),
      'update', 'line_product_named',
      jsonb_build_object('product_id', null),
      jsonb_build_object('product_id', new.product_id));
    return new;
  end if;

  if v_moved is not null then
    raise exception 'document_posted: line % of % % was issued and keeps its % (%). What produced an entry does not change after it; credit the document and issue another.',
      old.sequence, v_type, coalesce(v_number, old.document_id::text),
      case when array_length(v_moved, 1) = 1 then 'value of' else 'values of' end,
      array_to_string(v_moved, ', ')
      using errcode = '55006';
  end if;
  return new;
end;
$function$;

comment on function ekwo.document_lines_guard_posted() is
  'Once a document has left draft, its lines are the lines that were issued: no insert, no delete, no column changed. Refuses document_posted, by name, to everybody. One exemption (decision 0101): product_id, from null to a product, on a product line of a posted document, under the setting ekwo.naming_line_product holding that line''s id — raised by set_line_product() — for a caller holding documents.write, and refused as fiscal_year_closed when the accounting date of the document falls in a closed fiscal year (a lock date alone does not refuse it); it is written to the trail as line_product_named.';

revoke execute on function ekwo.document_lines_guard_posted() from public, anon, authenticated, service_role;


-- ---------------------------------------------------------------------------
-- 2. set_line_product — `20261204124528`, and a closed year
-- ---------------------------------------------------------------------------

create or replace function ekwo.set_line_product(p_line_id uuid, p_product_id uuid)
returns ekwo.document_lines
language plpgsql
volatile
security invoker
set search_path = ekwo, pg_temp
as $$
declare
  v_line   document_lines;
  v_after  document_lines;
  v_state  doc_state;
  v_number text;
  v_type   doc_type;
  v_date   date;
  v_moved  text[];
begin
  -- Row level security answers this select: a line of another company is a
  -- line that does not exist.
  select * into v_line from document_lines l where l.id = p_line_id;
  if not found then
    raise exception 'unknown_line: no document line %', p_line_id
      using errcode = 'no_data_found';
  end if;

  if not is_installer() and not has_capability(v_line.company_id, 'documents.write') then
    raise exception 'not_allowed: naming the product of a line in this company needs documents.write'
      using errcode = '42501';
  end if;

  select d.state, d.number, d.doc_type, coalesce(d.accounting_date, d.document_date)
    into v_state, v_number, v_type, v_date
    from documents d where d.id = v_line.document_id and d.company_id = v_line.company_id;
  if v_state is distinct from 'posted' then
    raise exception 'line_not_posted: line % belongs to a document that is %. A draft takes its product like any other column — update the line, or replace_document_lines() — and is posted with it.',
      p_line_id, coalesce(v_state::text, 'unknown')
      using errcode = '55006';
  end if;

  if v_line.product_id is not null then
    raise exception 'line_has_product: line % already names a product, and keeps it. An issued product is corrected by crediting the document and issuing another.',
      p_line_id
      using errcode = '55006';
  end if;

  if v_line.line_type <> 'product' then
    raise exception 'line_not_a_product: line % is a % line, and only a product line names a product.',
      p_line_id, v_line.line_type
      using errcode = '55006';
  end if;

  if not exists (select 1 from products p
                  where p.id = p_product_id and p.company_id = v_line.company_id) then
    raise exception 'unknown_product: no product % in the company of line %', p_product_id, p_line_id
      using errcode = 'no_data_found';
  end if;

  -- The year of the line is the year its document is booked in. A closed one
  -- keeps the product_report() it was closed with; a lock date alone does not
  -- refuse, because naming moves no amount. The guard holds the same rule.
  if exists (select 1 from fiscal_years f
              where f.company_id = v_line.company_id
                and f.is_closed
                and v_date between f.start_date and f.end_date) then
    raise exception 'fiscal_year_closed: % falls in a closed fiscal year. The product of line % of % % is named while its year is open: reopen the year (reopen_fiscal_year()), where its close was not final, and name it there.',
      v_date, v_line.sequence, v_type, coalesce(v_number, v_line.document_id::text)
      using errcode = '55006';
  end if;

  -- The one update the guard of an issued line lets through, for this line.
  perform set_config('ekwo.naming_line_product', p_line_id::text, true);
  update document_lines l
     set product_id = p_product_id
   where l.id = p_line_id
  returning * into v_after;
  perform set_config('ekwo.naming_line_product', '', true);

  -- Row level security writes a line for documents.write and reads it for
  -- documents.read: a caller that reaches here and changes nothing is told
  -- so rather than answered with a success.
  if not found then
    raise exception 'not_allowed: naming the product of a line in this company needs documents.write'
      using errcode = '42501';
  end if;

  -- The product and the stamp of the update, and nothing else.
  select array_agg(n.key order by n.key)
    into v_moved
    from jsonb_each(to_jsonb(v_after)) n
    join jsonb_each(to_jsonb(v_line)) o on o.key = n.key
   where n.value is distinct from o.value
     and n.key not in ('product_id', 'updated_at');
  if v_moved is not null then
    raise exception 'line_moved_with_its_product: naming the product of line % would also change %, and an issued line keeps it.',
      p_line_id, array_to_string(v_moved, ', ')
      using errcode = '55006';
  end if;

  return v_after;
end;
$$;

comment on function ekwo.set_line_product(uuid, uuid) is
  'Names the product of a product line of a posted document that names none — once, from null to a product of the same company — so that product_report() reads it. Moves nothing else: no amount, account, tax, attribute or split of the line, nothing of the document or its entry. Needs documents.write. Refuses unknown_line, not_allowed, line_not_posted (a draft takes its product by the ordinary update), line_has_product, line_not_a_product, unknown_product and fiscal_year_closed (the accounting date of the document falls in a closed fiscal year; reopening the year is the way, and a lock date alone does not refuse) by name. The guard of an issued line lets this one column through for this function alone and writes line_product_named to the trail (decision 0101).';

revoke execute on function ekwo.set_line_product(uuid, uuid) from public, anon;
grant execute on function ekwo.set_line_product(uuid, uuid) to authenticated, service_role;


-- ---------------------------------------------------------------------------
-- 3. set_line_products — unchanged; its comment names the new refusal
-- ---------------------------------------------------------------------------

comment on function ekwo.set_line_products(uuid[], uuid[]) is
  'set_line_product() for each pair of p_line_ids and p_product_ids, matched by position, in one call: one row per pair, in their order, named true, or named false with the sentence set_line_product() refused it with (unknown_line, not_allowed, line_not_posted, line_has_product, line_not_a_product, unknown_product, fiscal_year_closed, line_moved_with_its_product). A refusal undoes its own pair only. Refuses pairs_unbalanced when the two arrays differ in length; any other error stops the call (decision 0101).';
