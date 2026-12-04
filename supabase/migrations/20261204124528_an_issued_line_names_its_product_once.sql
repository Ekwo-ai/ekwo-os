-- Ekwo OS — an issued line that names no product is given its product once
-- (decision 0101).
--
-- A connector writes the sales of another system as posted invoices whose
-- lines name no product, and learns later which product each line was for.
-- Since `20260918161204` a line of a posted document keeps every column
-- (`document_posted: … keeps its value of (product_id)`), so those sales could
-- never reach `product_report()`, the one reader of what each product brought
-- in and cost. The product of a line moves no entry, no total and no tax: it
-- is a name on the line, as the contact of a ledger line is, and decision 0070
-- already settled how such a name is given once. This file follows it step
-- for step.
--
--   * `set_line_product(line, product)` — on a product line of a posted
--     document whose `product_id` is null, sets it to a product of the same
--     company. Refused by name: `unknown_line`, `not_allowed` (the caller does
--     not hold `documents.write`, the capability that writes a line),
--     `line_not_posted` (a draft takes its product by the ordinary update,
--     and is posted with it), `line_has_product`, `line_not_a_product`
--     (a section or a note names nothing), `unknown_product` (none of that id
--     in the company of the line).
--   * `set_line_products(lines, products)` — the same, pair by pair, for a
--     connector that names thousands of lines: one row per pair, named or
--     refused with the sentence `set_line_product()` refused it with. It calls
--     the one function and adds no rule; an error that is not one of those
--     refusals stops the call, as everywhere.
--
-- **The guard of an issued line lets exactly that through, and nothing else.**
-- `document_lines_guard_posted()` is replaced whole with one exemption: an
-- update that moves `product_id` alone, from null to a value, on a product
-- line of a posted document, while the setting `ekwo.naming_line_product`
-- holds the id of *that* line — raised by `set_line_product()` around its one
-- update — and for a caller holding `documents.write`, because any session may
-- raise a setting (`20260929094126`). The installer passes, as everywhere.
-- Every other column is refused as before, and so is a second naming: the line
-- names a product now. The product belongs to the line's company by the
-- foreign key `(product_id, company_id)`.
--
-- **The guard writes the trail.** `line_product_named`, the line, the
-- product, who — as `line_contact_named` is written where it is let through.
--
-- **Naming changes nothing else.** Five triggers of `document_lines` react to
-- a line written or to its product changing, and each would move something
-- on this path; each stands aside, by the same setting, for the line it names:
--
--   * `document_lines_attributes_from_product()` would merge the product's
--     attributes into the line's. The line keeps the attributes it was issued
--     with, as a credit note keeps those of its invoice.
--   * `document_lines_analytic_defaults()` would add the product's default
--     analytic value as a split of the line — which the split guard of a
--     posted document refuses, so naming a product that carries a default
--     would have failed. The split of an issued line stays what was issued,
--     and the ledger line carries the analytics (decision 0076).
--   * `document_lines_check_classifications()` would check attributes that
--     do not move.
--   * `document_lines_amount_untaxed()` would derive the amounts again from
--     the quantity and the price, at today's rounding of the currency.
--   * `document_lines_resolve_account()` would resolve an account from the
--     product for a line that has none.
--
-- The others already leave a posted line alone: the tax snapshot is taken on a
-- draft only, the totals are refreshed on a draft only, the analytic split
-- follows an amount or an account that does not move, and the stated tax is
-- checked when it changes. `document_lines_set_updated_at()` still stamps
-- `updated_at`, the one column every guard of this schema lets through. And
-- `set_line_product()` compares the line before and after its update: any
-- column but those two that moved is refused, so a trigger added later cannot
-- make the naming change what it must not.
--
-- No table, no column. The schema version moves in
-- `20261204124529_schema_version_0_33_0`.

-- ---------------------------------------------------------------------------
-- 1. The guard of an issued line — `20261007113412`, and one exemption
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

  select d.state, d.number, d.doc_type into v_state, v_number, v_type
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
  -- line. Everything else of the row is held to the rule below, and the act
  -- is written to the trail here, where it is let through.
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
  'Once a document has left draft, its lines are the lines that were issued: no insert, no delete, no column changed. Refuses document_posted, by name, to everybody. One exemption (decision 0101): product_id, from null to a product, on a product line of a posted document, under the setting ekwo.naming_line_product holding that line''s id — raised by set_line_product() — for a caller holding documents.write; it is written to the trail as line_product_named.';

revoke execute on function ekwo.document_lines_guard_posted() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. The triggers that would move something else, standing aside
-- ---------------------------------------------------------------------------
--
-- Each body is the one in force, `ekwo` as `20261028040000` wrote it, with
-- one first statement: on the line set_line_product() is naming, nothing.

create or replace function ekwo.document_lines_attributes_from_product()
returns trigger
language plpgsql
set search_path = ekwo, pg_temp
as $function$
begin
  -- An issued line given its product keeps the attributes it was issued with
  -- (decision 0101).
  if coalesce(current_setting('ekwo.naming_line_product', true), '') = new.id::text then
    return new;
  end if;
  -- A credit note copies the lines it undoes as they were issued, attributes
  -- included: what the product says today is not what the invoice said.
  if new.product_id is null
     or current_setting('ekwo.crediting_document', true) = new.document_id::text then
    return new;
  end if;
  select coalesce(p.attributes, '{}'::jsonb) || coalesce(new.attributes, '{}'::jsonb)
    into new.attributes
    from products p
   where p.id = new.product_id;
  new.attributes := coalesce(new.attributes, '{}'::jsonb);
  return new;
end;
$function$;

create or replace function ekwo.document_lines_check_classifications()
returns trigger
language plpgsql
set search_path = ekwo, pg_temp
as $function$
begin
  -- Naming the product of an issued line moves no attribute (decision 0101).
  if coalesce(current_setting('ekwo.naming_line_product', true), '') = new.id::text then
    return new;
  end if;
  perform assert_classifications(new.company_id, new.attributes,
                                 'line ' || coalesce(new.sequence::text, '?'));
  return new;
end;
$function$;

create or replace function ekwo.document_lines_analytic_defaults()
returns trigger
language plpgsql
security definer
set search_path = ekwo, pg_temp
as $function$
declare
  v_value uuid;
begin
  -- The split of an issued line is the one it was issued with; the ledger
  -- line carries the analytics (decisions 0076 and 0101).
  if coalesce(current_setting('ekwo.naming_line_product', true), '') = new.id::text then
    return null;
  end if;
  if new.line_type <> 'product' or not account_carries_analytics(new.account_id) then
    return null;
  end if;

  for v_value in
    select c.value
      from (
        select p.analytic_value_id as value, 1 as rank
          from products p where p.id = new.product_id
        union all
        select coalesce(k.analytic_value_id, up.analytic_value_id), 2
          from documents d
          join contacts k on k.id = d.contact_id
          left join contacts up on up.id = k.parent_id and up.company_id = k.company_id
         where d.id = new.document_id
      ) c
      join analytic_values v on v.id = c.value and v.company_id = new.company_id
     where v.active
     order by c.rank
  loop
    if not exists (
      select 1
        from document_line_analytics x
        join analytic_values v on v.id = x.analytic_value_id
       where x.document_line_id = new.id
         and v.axis_id = (select axis_id from analytic_values where id = v_value)
    ) then
      insert into document_line_analytics (company_id, document_line_id, analytic_value_id, percentage)
      values (new.company_id, new.id, v_value, 100);
    end if;
  end loop;
  return null;
end;
$function$;

create or replace function ekwo.document_lines_amount_untaxed()
returns trigger
language plpgsql
set search_path = ekwo, pg_temp
as $function$
declare
  v_company  uuid;
  v_currency char(3);
  v_state    doc_state;
  v_round    money_rounding;
  v_gross    numeric;
  v_rate     numeric;
begin
  -- The amounts of an issued line given its product are the amounts it was
  -- issued with (decision 0101).
  if coalesce(current_setting('ekwo.naming_line_product', true), '') = new.id::text then
    return new;
  end if;

  if new.line_type <> 'product' then
    new.amount_untaxed          := 0;
    new.amount_incl_tax         := null;
    new.unit_price_includes_tax := false;
    new.base_includes_tax       := false;
    return new;
  end if;

  -- Read in two steps: `select f(x) into a_composite` would assign the whole
  -- row to the first field of the target, which is a trap plpgsql lays for
  -- every function that returns a composite.
  select d.company_id, d.currency_code, d.state
    into v_company, v_currency, v_state
    from documents d where d.id = new.document_id;
  v_round := rounding_of(v_company, v_currency);

  -- The snapshot. Taken from the tax for as long as the document is a draft,
  -- and left alone from the moment it is posted.
  if tg_op = 'INSERT' or v_state = 'draft' then
    new.unit_price_includes_tax :=
      coalesce((select t.price_include from taxes t where t.id = new.tax_id), false);
    new.base_includes_tax :=
      coalesce((select t.base_includes_tax from taxes t where t.id = new.tax_id), false);
  end if;

  v_gross := round_amount(
    new.quantity * new.unit_price * (1 - new.discount_percent / 100), v_round);

  if not new.unit_price_includes_tax then
    new.amount_incl_tax := null;
    new.amount_untaxed  := v_gross;
    return new;
  end if;

  new.amount_incl_tax := v_gross;
  if tg_op = 'INSERT'
     or not old.unit_price_includes_tax
     or old.amount_incl_tax is distinct from v_gross then
    select t.amount into v_rate from taxes t where t.id = new.tax_id;
    if coalesce(v_rate, 0) <= -100 then
      raise exception 'unsupported_included_rate: a price cannot include a tax of % per cent', v_rate;
    end if;
    new.amount_untaxed :=
      v_gross - round_amount(
        tax_amount_of(v_gross, v_rate, true, new.base_includes_tax), v_round);
  end if;
  return new;
end;
$function$;

create or replace function ekwo.document_lines_resolve_account()
returns trigger
language plpgsql
set search_path = ekwo, pg_temp
as $function$
declare
  v_doc_type doc_type;
begin
  -- An issued line keeps the account it was issued on, product or not
  -- (decision 0101).
  if coalesce(current_setting('ekwo.naming_line_product', true), '') = new.id::text then
    return new;
  end if;
  if new.line_type <> 'product' or new.account_id is not null then
    return new;
  end if;

  select d.doc_type into v_doc_type from documents d where d.id = new.document_id;
  if v_doc_type is null then
    return new;
  end if;

  new.account_id := resolve_line_account(new.company_id, v_doc_type, new.product_id, null::uuid);
  return new;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 3. set_line_product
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

  select d.state into v_state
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
  'Names the product of a product line of a posted document that names none — once, from null to a product of the same company — so that product_report() reads it. Moves nothing else: no amount, account, tax, attribute or split of the line, nothing of the document or its entry. Needs documents.write. Refuses unknown_line, not_allowed, line_not_posted (a draft takes its product by the ordinary update), line_has_product, line_not_a_product and unknown_product by name. The guard of an issued line lets this one column through for this function alone and writes line_product_named to the trail (decision 0101).';

revoke execute on function ekwo.set_line_product(uuid, uuid) from public, anon;
grant execute on function ekwo.set_line_product(uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. set_line_products — the same, pair by pair, in one call
-- ---------------------------------------------------------------------------

create or replace function ekwo.set_line_products(p_line_ids uuid[], p_product_ids uuid[])
returns table (line_id uuid, product_id uuid, named boolean, refusal text)
language plpgsql
volatile
security invoker
set search_path = ekwo, pg_temp
as $$
declare
  v_pair record;
begin
  if coalesce(cardinality(p_line_ids), 0) <> coalesce(cardinality(p_product_ids), 0) then
    raise exception 'pairs_unbalanced: % lines and % products; each line is given the product at its own position',
      coalesce(cardinality(p_line_ids), 0), coalesce(cardinality(p_product_ids), 0)
      using errcode = '22023';
  end if;

  for v_pair in
    select l.line, p.product, l.position
      from unnest(p_line_ids) with ordinality as l(line, position)
      join unnest(p_product_ids) with ordinality as p(product, position) using (position)
     order by l.position
  loop
    line_id    := v_pair.line;
    product_id := v_pair.product;
    -- Each pair in a subtransaction of its own: a refusal undoes that pair
    -- alone and is answered on its row. Only the refusals set_line_product()
    -- says by name are answered; anything else stops the call.
    begin
      perform set_line_product(v_pair.line, v_pair.product);
      named   := true;
      refusal := null;
    exception
      when no_data_found or insufficient_privilege or object_not_in_prerequisite_state then
        named   := false;
        refusal := sqlerrm;
    end;
    return next;
  end loop;
end;
$$;

comment on function ekwo.set_line_products(uuid[], uuid[]) is
  'set_line_product() for each pair of p_line_ids and p_product_ids, matched by position, in one call: one row per pair, in their order, named true, or named false with the sentence set_line_product() refused it with (unknown_line, not_allowed, line_not_posted, line_has_product, line_not_a_product, unknown_product, line_moved_with_its_product). A refusal undoes its own pair only. Refuses pairs_unbalanced when the two arrays differ in length; any other error stops the call (decision 0101).';

revoke execute on function ekwo.set_line_products(uuid[], uuid[]) from public, anon;
grant execute on function ekwo.set_line_products(uuid[], uuid[]) to authenticated, service_role;
