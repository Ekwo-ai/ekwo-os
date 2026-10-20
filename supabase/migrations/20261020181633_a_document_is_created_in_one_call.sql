-- Ekwo OS — a document is created in one call (decision 0083).
--
-- A draft document was created by the core in two PostgREST inserts, the
-- header and then its lines, after the core had turned every code of the lines
-- into an id and filled in what a product offers. A caller that is not the
-- core — another application holding a machine key, a script in a language
-- with no package of ours — had no call to make: it had to rewrite the
-- inserts, and the resolution of the lines with them, and a connection that
-- dropped between the two inserts left a draft with no line.
--
-- Two functions replace that, and the core calls them, so there is one path:
--
-- **`add_document_lines(document, lines, replace)`** is the only place a line
-- a caller wrote becomes a `document_lines` row. A product named by id or by
-- code fills in what the line left out — its text, description, unit, price
-- and tax — and whatever the line says wins. An account and a tax are named
-- by id or by code. A tax may also be named by its rate, for a caller that
-- computed its amounts at a rate and keeps no codes: the rate is looked for
-- among the active percentage taxes of the company that apply to the
-- direction of the document (a sale or a purchase) on its date, and exactly
-- one must answer. Two or more is `ambiguous_tax`, with their codes, because
-- several taxes share a rate — a domestic one and a reverse charge, say — and
-- the database does not choose between them. An account left out is resolved
-- by the trigger that always did (`resolve_line_account`), so every caller
-- gets the same answer. `replace` puts the lines in place of those the draft
-- held; without it, they go after the last one.
--
-- **`create_document(...)`** writes the header and its lines in one
-- transaction, and answers the id, the number, the state, the currency and
-- the three totals the database derived. With a `client_ref`, a creation
-- repeated under the same reference answers the document the first one made,
-- with `replayed` true, and creates nothing; the unique index on
-- `(company_id, client_ref)` is what decides between two callers racing each
-- other, and the slower one is answered the faster one's document.
--
-- Both are `security definer`, so that they hold the same rules for a member
-- signed in and for a machine key: their checks are their first lines, and
-- they are the checks the policies of `documents` and `document_lines` make —
-- `documents.write` on the company, through `has_capability()`, which bounds
-- a key by its own list and by what its issuer still holds (decisions 0006,
-- 0064). A company or a document the caller is not on is one that does not
-- exist. The rows written are recorded against `acting_user()` by the triggers
-- that always recorded them.

-- ---------------------------------------------------------------------------
-- 1. The lines of a draft
-- ---------------------------------------------------------------------------

create or replace function add_document_lines(
  p_document_id uuid,
  p_lines       jsonb,
  p_replace     boolean default false
)
returns documents
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_doc      documents;
  v_sale     boolean;
  v_scope    tax_scope;
  v_after    integer;
  v_line     jsonb;
  v_index    integer;
  v_unknown  text;
  v_product  products;
  v_name     text;
  v_price    numeric;
  v_account  uuid;
  v_tax      uuid;
  v_rate     numeric;
  v_codes    text[];
  v_ids      uuid[];
  v_amount   numeric;
  v_type     tax_amount_type;
  v_code     text;
begin
  -- A document the caller may not read is a document that does not exist.
  select * into v_doc from documents d where d.id = p_document_id;
  if not found or not (is_installer() or has_capability(v_doc.company_id, 'documents.read')) then
    raise exception 'unknown_document: no document %', p_document_id
      using errcode = 'no_data_found';
  end if;

  if not is_installer() and not has_capability(v_doc.company_id, 'documents.write') then
    raise exception 'not_allowed: writing the lines of a document in this company needs documents.write'
      using errcode = '42501';
  end if;

  -- Two writers of one draft wait for each other, and the state read is the
  -- one the lines are written under.
  select * into v_doc from documents d where d.id = p_document_id for update;
  if v_doc.state <> 'draft' then
    raise exception 'document_not_draft: document % is %. A posted document is not edited; correct it with a credit note.',
      p_document_id, v_doc.state
      using errcode = '55006';
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'bad_lines: the lines are a JSON array of objects, one per line'
      using errcode = '22023';
  end if;

  v_sale  := v_doc.doc_type::text like 'sale\_%';
  v_scope := case when v_sale then 'sale' else 'purchase' end;

  if p_replace then
    delete from document_lines l where l.document_id = v_doc.id;
    v_after := 0;
  else
    select coalesce(max(l.sequence), 0) into v_after
      from document_lines l where l.document_id = v_doc.id;
  end if;

  for v_line, v_index in
    select l.value, l.ordinality::integer from jsonb_array_elements(p_lines) with ordinality as l
  loop
    if jsonb_typeof(v_line) <> 'object' then
      raise exception 'bad_lines: line % is not an object', v_index
        using errcode = '22023';
    end if;

    select string_agg(k, ', ' order by k) into v_unknown
      from jsonb_object_keys(v_line) as k
     where k not in ('name', 'description', 'quantity', 'unit_code', 'unit_price', 'discount_percent',
                     'product_id', 'product_code', 'account_id', 'account_code',
                     'tax_id', 'tax_code', 'tax_rate', 'attributes');
    if v_unknown is not null then
      raise exception 'unknown_line_field: line % carries %, which a line does not have. A line takes name, description, quantity, unit_code, unit_price, discount_percent, product_id or product_code, account_id or account_code, tax_id, tax_code or tax_rate, and attributes.',
        v_index, v_unknown
        using errcode = '22023';
    end if;

    -- The product, by id before code: what it offers fills the gaps.
    v_product := null;
    if v_line ->> 'product_id' is not null then
      select * into v_product from products p
       where p.id = (v_line ->> 'product_id')::uuid and p.company_id = v_doc.company_id;
      if not found then
        raise exception 'unknown_product: no product % in this company. search_products says what exists; a product of another company is invisible here, not merely refused.',
          v_line ->> 'product_id'
          using errcode = '22023';
      end if;
    elsif v_line ->> 'product_code' is not null then
      select * into v_product from products p
       where p.code = v_line ->> 'product_code' and p.company_id = v_doc.company_id;
      if not found then
        raise exception 'unknown_product_code: no product "%" in this company. search_products says what exists, and create_product adds one.',
          v_line ->> 'product_code'
          using errcode = '22023';
      end if;
    end if;

    v_name := coalesce(v_line ->> 'name', v_product.name);
    if v_name is null then
      raise exception 'missing_line_name: line % has no name and no product to take one from. A line has to say what is being billed.',
        v_index
        using errcode = '22023';
    end if;

    v_price := coalesce((v_line ->> 'unit_price')::numeric,
                        case when v_sale then v_product.sale_price else v_product.purchase_price end);
    if v_price is null then
      raise exception 'missing_unit_price: line % ("%") has no price, and %.',
        v_index, v_name,
        case when v_product.id is null then 'no product to take one from'
             else format('product %s has no %s price', v_product.code, case when v_sale then 'sale' else 'purchase' end) end
        using errcode = '22023';
    end if;

    -- The account by id or by code. Left null, the trigger resolves it from
    -- the product and the company's defaults.
    -- An id of another company is answered as an id nobody holds.
    v_account := (v_line ->> 'account_id')::uuid;
    if v_account is not null
       and not exists (select 1 from accounts a where a.id = v_account and a.company_id = v_doc.company_id) then
      raise exception 'unknown_account: no account % in this company. list_accounts says what exists.', v_account
        using errcode = '22023';
    end if;
    if v_account is null and v_line ->> 'account_code' is not null then
      select a.id into v_account from accounts a
       where a.company_id = v_doc.company_id and a.code = v_line ->> 'account_code';
      if not found then
        raise exception 'unknown_account_code: no account "%" in this company. list_accounts, get_company and the ekwo://companies/{id}/taxes resource say what exists.',
          v_line ->> 'account_code'
          using errcode = '22023';
      end if;
    end if;

    -- The tax by id, by code, by rate, or the product's. A null tax is no
    -- tax at all, which is why the product's is taken only when the line
    -- names none in any of the three ways.
    v_rate := (v_line ->> 'tax_rate')::numeric;
    v_tax  := (v_line ->> 'tax_id')::uuid;
    if v_tax is not null
       and not exists (select 1 from taxes t where t.id = v_tax and t.company_id = v_doc.company_id) then
      raise exception 'unknown_tax: no tax % in this company. The taxes resource of the company lists them.', v_tax
        using errcode = '22023';
    end if;
    if v_tax is null and v_line ->> 'tax_code' is not null then
      select t.id into v_tax from taxes t
       where t.company_id = v_doc.company_id and t.code = v_line ->> 'tax_code';
      if not found then
        raise exception 'unknown_tax_code: no tax "%" in this company. list_accounts, get_company and the ekwo://companies/{id}/taxes resource say what exists.',
          v_line ->> 'tax_code'
          using errcode = '22023';
      end if;
    elsif v_tax is null and v_rate is not null then
      select array_agg(t.id order by t.code), array_agg(t.code order by t.code)
        into v_ids, v_codes
        from taxes t
       where t.company_id = v_doc.company_id
         and t.active
         and t.amount_type = 'percent'
         and t.amount = v_rate
         and t.applies_to in (v_scope, 'both')
         and t.valid_from <= v_doc.document_date
         and (t.valid_to is null or t.valid_to >= v_doc.document_date);
      if v_ids is null then
        raise exception 'unknown_tax_rate: no tax of this company is at % %% on a % on %. The taxes resource of the company lists them; name one by tax_code.',
          v_rate, v_scope, v_doc.document_date
          using errcode = '22023';
      end if;
      if cardinality(v_ids) > 1 then
        raise exception 'ambiguous_tax: % taxes of this company are at % %% on a % on %: %. Several taxes share a rate; name the one meant by tax_code.',
          cardinality(v_ids), v_rate, v_scope, v_doc.document_date, array_to_string(v_codes, ', ')
          using errcode = '22023';
      end if;
      v_tax := v_ids[1];
    elsif v_tax is null and v_rate is null then
      v_tax := case when v_sale then v_product.sale_tax_id else v_product.purchase_tax_id end;
    end if;

    -- A rate given beside a tax named otherwise is a check of it: the caller
    -- computed at that rate, and a tax at another one would book other sums.
    if v_rate is not null and v_tax is not null then
      select t.amount, t.amount_type, t.code into v_amount, v_type, v_code
        from taxes t where t.id = v_tax and t.company_id = v_doc.company_id;
      if found and (v_type <> 'percent' or v_amount <> v_rate) then
        raise exception 'tax_rate_mismatch: line % names the tax %, which is %, and the rate %. Name the tax, or the rate, and not two that disagree.',
          v_index, v_code,
          case when v_type = 'percent' then format('%s %%', v_amount) else format('a fixed %s', v_amount) end,
          v_rate
          using errcode = '22023';
      end if;
    end if;

    insert into document_lines (
      document_id, company_id, sequence, line_type, product_id, name, description,
      unit_code, unit_price, quantity, discount_percent, account_id, tax_id, attributes
    ) values (
      v_doc.id, v_doc.company_id, v_after + v_index * 10, 'product', v_product.id, v_name,
      coalesce(v_line ->> 'description', v_product.description),
      coalesce(v_line ->> 'unit_code', v_product.unit_code, 'C62'),
      v_price,
      coalesce((v_line ->> 'quantity')::numeric, 1),
      coalesce((v_line ->> 'discount_percent')::numeric, 0),
      v_account,
      v_tax,
      coalesce(nullif(v_line -> 'attributes', 'null'::jsonb), '{}'::jsonb)
    );
  end loop;

  select * into v_doc from documents d where d.id = p_document_id;
  return v_doc;
end;
$$;

comment on function add_document_lines(uuid, jsonb, boolean) is
  'Writes lines onto a draft document, after its last line or, with p_replace, in place of all of them (decision 0083). The only place a line a caller wrote becomes a document_lines row: a product named by product_id or product_code fills in name, description, unit, price and tax where the line is silent; the account is named by account_id or account_code, or resolved by resolve_line_account(); the tax by tax_id, tax_code, or tax_rate — the one active percentage tax of the company at that rate for the direction of the document on its date, ambiguous_tax when several are — or taken from the product. Needs documents.write; answers the document with the totals the lines gave it. Refusals: unknown_document, not_allowed, document_not_draft, bad_lines, unknown_line_field, unknown_product, unknown_product_code, missing_line_name, missing_unit_price, unknown_account, unknown_account_code, unknown_tax, unknown_tax_code, unknown_tax_rate, ambiguous_tax, tax_rate_mismatch.';

revoke execute on function add_document_lines(uuid, jsonb, boolean) from public, anon;
grant execute on function add_document_lines(uuid, jsonb, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. A document, header and lines, in one call
-- ---------------------------------------------------------------------------

create or replace function create_document(
  p_company_id         uuid,
  p_doc_type           doc_type,
  p_contact_id         uuid,
  p_document_date      date,
  p_lines              jsonb   default '[]'::jsonb,
  p_due_date           date    default null,
  p_accounting_date    date    default null,
  p_number             text    default null,
  p_supplier_reference text    default null,
  p_currency_code      char(3) default null,
  p_journal_id         uuid    default null,
  p_payment_reference  text    default null,
  p_client_ref         text    default null,
  out document_id      uuid,
  out number           text,
  out state            doc_state,
  out currency_code    char(3),
  out amount_untaxed   numeric,
  out amount_tax       numeric,
  out amount_total     numeric,
  out replayed         boolean
)
returns record
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_currency char(3);
  v_id       uuid;
  v_doc      documents;
begin
  -- A company the caller is not on is a company that does not exist.
  select c.currency_code into v_currency from companies c where c.id = p_company_id;
  if not found or not (is_installer() or is_company_member(p_company_id) or is_instance_admin()) then
    raise exception 'unknown_company: no company %. list_companies names the companies you are on, with their ids.', p_company_id
      using errcode = 'no_data_found';
  end if;

  if not is_installer() and not has_capability(p_company_id, 'documents.write') then
    raise exception 'not_allowed: creating a document in this company needs documents.write'
      using errcode = '42501';
  end if;

  replayed := false;
  if p_client_ref is not null then
    select d.id into v_id from documents d
     where d.company_id = p_company_id and d.client_ref = p_client_ref;
  end if;

  if v_id is null then
    insert into documents (
      company_id, doc_type, contact_id, document_date, due_date, accounting_date, number,
      supplier_reference, currency_code, journal_id, payment_reference, client_ref
    ) values (
      p_company_id, p_doc_type, p_contact_id, p_document_date, p_due_date, p_accounting_date, p_number,
      p_supplier_reference, coalesce(p_currency_code, v_currency), p_journal_id, p_payment_reference, p_client_ref
    )
    on conflict (company_id, client_ref) where client_ref is not null do nothing
    returning id into v_id;

    if v_id is not null then
      perform add_document_lines(v_id, coalesce(p_lines, '[]'::jsonb));
    else
      -- Another call under the same reference committed first: its document
      -- is the answer.
      select d.id into v_id from documents d
       where d.company_id = p_company_id and d.client_ref = p_client_ref;
      replayed := true;
    end if;
  else
    replayed := true;
    -- A draft left with no line by a client that created a document in two
    -- inserts, and dropped between them, is finished rather than answered
    -- empty.
    if exists (select 1 from documents d where d.id = v_id and d.state = 'draft')
       and not exists (select 1 from document_lines l where l.document_id = v_id)
       and jsonb_typeof(p_lines) = 'array' and jsonb_array_length(p_lines) > 0 then
      perform add_document_lines(v_id, p_lines);
    end if;
  end if;

  select * into v_doc from documents d where d.id = v_id;
  document_id    := v_doc.id;
  number         := v_doc.number;
  state          := v_doc.state;
  currency_code  := v_doc.currency_code;
  amount_untaxed := v_doc.amount_untaxed;
  amount_tax     := v_doc.amount_tax;
  amount_total   := v_doc.amount_total;
end;
$$;

comment on function create_document(uuid, doc_type, uuid, date, jsonb, date, date, text, text, char, uuid, text, text) is
  'Creates a draft document and its lines in one transaction (decision 0083), the lines written by add_document_lines(). The currency is the company''s unless one is given. With p_client_ref, a creation repeated under the same reference creates nothing and answers the first document, replayed true. Needs documents.write on the company, as a member or as a machine key. Answers the id, the number (null on a draft unless one was given), the state, the currency and the totals the database derived. Refusals: unknown_company, not_allowed, and those of add_document_lines().';

revoke execute on function create_document(uuid, doc_type, uuid, date, jsonb, date, date, text, text, char, uuid, text, text) from public, anon;
grant execute on function create_document(uuid, doc_type, uuid, date, jsonb, date, date, text, text, char, uuid, text, text) to authenticated, service_role;
