-- Ekwo OS — tax numbers, tax categories and tax rates under names that hold
-- in every country.
--
-- Announced in `docs/releasing.md` ("Names that change before 1.0"):
--
-- | Former column                    | Column from this release |
-- |----------------------------------|--------------------------|
-- | `companies.vat_number`           | `tax_number`             |
-- | `contacts.vat_number`            | `tax_number`             |
-- | `country_defaults.vat_scheme`    | `tax_number_scheme`      |
-- | `taxes.vat_category`             | `tax_category`           |
-- | `tax_templates.vat_category`     | `tax_category`           |
-- | `document_lines.vat_category`    | `tax_category`           |
-- | `document_lines.vat_rate`        | `tax_rate`               |
--
-- Each column is renamed in place, so its values, its checks, its indexes and
-- the views that read it stay where they are (a view keeps the name of its
-- own output columns: `document_header.seller_vat_number` and the others are
-- unchanged). The checks named after the former column take the new name.
--
-- **The former column stays, for one minor release, kept in step with its
-- successor.** It is added back under its former name and type, filled from
-- the new one, and `keep_former_names_in_step()` — a trigger that fires last
-- among the triggers before a write — holds the two equal: a writer that sets
-- either one sets both, and on an update the column that changed wins. A
-- client or a seed of an earlier release reads and writes the former name as
-- it did; the functions of the socle read and write the new one. The trigger
-- of `taxes` that carries a category to the draft lines also fires when the
-- former name is written.
--
-- **An archive carries either name.** `import_company()` switches the
-- triggers of a table off while it loads it, so the trigger above cannot fill
-- a column the archive does not carry. `archive_columns_under_current_names()`
-- does it, after the checksums are read: each pair of `archive_former_columns()`
-- is filled from whichever of the two the archive carries, and a former
-- column this installation no longer has is left out instead of being
-- refused. An archive written before this release, and one written after the
-- former columns are removed, are taken in alike.
--
-- Additive: every former name still reads and writes what it did.

set search_path = ekwo, pg_temp;

alter table companies        rename column vat_number   to tax_number;
alter table contacts         rename column vat_number   to tax_number;
alter table country_defaults rename column vat_scheme   to tax_number_scheme;
alter table taxes            rename column vat_category to tax_category;
alter table tax_templates    rename column vat_category to tax_category;
alter table document_lines   rename column vat_category to tax_category;
alter table document_lines   rename column vat_rate     to tax_rate;

do $$
declare
  r record;
begin
  for r in
    select c.conrelid::regclass as tbl, c.conname, replace(replace(c.conname, 'vat_scheme', 'tax_number_scheme'), 'vat_category', 'tax_category') as renamed
      from pg_constraint c
     where c.conname in ('country_defaults_vat_scheme_format', 'taxes_vat_category_format',
                         'tax_templates_vat_category_format', 'document_lines_vat_category_format')
       and c.connamespace = 'ekwo'::regnamespace
  loop
    execute format('alter table %s rename constraint %I to %I', r.tbl, r.conname, r.renamed);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- The former columns, filled from their successors with no trigger firing:
-- the values are the same, so no guard, audit row or timestamp has anything
-- to say. A trigger an operator had switched off stays off.
-- ---------------------------------------------------------------------------

alter table companies        add column vat_number   text;
alter table contacts         add column vat_number   text;
alter table country_defaults add column vat_scheme   text;
alter table taxes            add column vat_category text;
alter table tax_templates    add column vat_category text;
alter table document_lines   add column vat_category text;
alter table document_lines   add column vat_rate     numeric(7, 4);

do $$
declare
  r      record;
  v_name text;
  v_off  text[];
begin
  for r in
    select * from (values
      ('companies'::regclass,        'vat_number = tax_number'),
      ('contacts'::regclass,         'vat_number = tax_number'),
      ('country_defaults'::regclass, 'vat_scheme = tax_number_scheme'),
      ('taxes'::regclass,            'vat_category = tax_category'),
      ('tax_templates'::regclass,    'vat_category = tax_category'),
      ('document_lines'::regclass,   'vat_category = tax_category, vat_rate = tax_rate')
    ) as x(tbl, assignments)
  loop
    select coalesce(array_agg(t.tgname), '{}') into v_off
      from pg_trigger t where t.tgrelid = r.tbl and not t.tgisinternal and t.tgenabled = 'O';
    foreach v_name in array v_off loop
      execute format('alter table %s disable trigger %I', r.tbl, v_name);
    end loop;
    execute format('update %s set %s', r.tbl, r.assignments);
    foreach v_name in array v_off loop
      execute format('alter table %s enable trigger %I', r.tbl, v_name);
    end loop;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- The trigger that keeps each former column in step.
-- ---------------------------------------------------------------------------

create function keep_former_names_in_step()
returns trigger
language plpgsql
set search_path = ekwo, pg_temp
as $$
declare
  v_row    jsonb := to_jsonb(new);
  v_was    jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end;
  v_set    jsonb := '{}'::jsonb;
  v_name   text;
  v_former text;
  i        integer := 0;
begin
  -- The arguments go in pairs: the column, then its former name.
  while i + 1 < tg_nargs loop
    v_name   := tg_argv[i];
    v_former := tg_argv[i + 1];
    if tg_op = 'INSERT' then
      if jsonb_typeof(v_row -> v_name) = 'null' then
        v_set := v_set || jsonb_build_object(v_name, v_row -> v_former);
      else
        v_set := v_set || jsonb_build_object(v_former, v_row -> v_name);
      end if;
    elsif (v_row -> v_name) is distinct from (v_was -> v_name) then
      v_set := v_set || jsonb_build_object(v_former, v_row -> v_name);
    elsif (v_row -> v_former) is distinct from (v_was -> v_former) then
      v_set := v_set || jsonb_build_object(v_name, v_row -> v_former);
    end if;
    i := i + 2;
  end loop;
  return jsonb_populate_record(new, v_set);
end;
$$;

comment on function keep_former_names_in_step() is
  'Trigger before a write that keeps a column renamed before 1.0 and its former name equal, for the one minor release the former name is kept: its arguments are pairs (column, former column); a write that sets either sets both, and on an update the one that changed wins, the column itself when both did. Fires last among the triggers before a write of its table (its name sorts last), so what another trigger wrote is carried too.';

revoke execute on function keep_former_names_in_step() from public;

-- Named to sort after every other trigger before a write of its table.
create trigger companies_zz_former_names_in_step
  before insert or update on companies
  for each row execute function keep_former_names_in_step('tax_number', 'vat_number');
create trigger contacts_zz_former_names_in_step
  before insert or update on contacts
  for each row execute function keep_former_names_in_step('tax_number', 'vat_number');
create trigger country_defaults_zz_former_names_in_step
  before insert or update on country_defaults
  for each row execute function keep_former_names_in_step('tax_number_scheme', 'vat_scheme');
create trigger taxes_zz_former_names_in_step
  before insert or update on taxes
  for each row execute function keep_former_names_in_step('tax_category', 'vat_category');
create trigger tax_templates_zz_former_names_in_step
  before insert or update on tax_templates
  for each row execute function keep_former_names_in_step('tax_category', 'vat_category');
create trigger document_lines_zz_former_names_in_step
  before insert or update on document_lines
  for each row execute function keep_former_names_in_step('tax_category', 'vat_category', 'tax_rate', 'vat_rate');

-- A category written under the former name still reaches the draft lines.
-- (Every object this file rewrites is looked up by name first: a database
-- assembled out of order, as an upgrade test assembles one, may lack it.)
do $$
begin
  if to_regprocedure('ekwo.taxes_reach_draft_lines()') is not null then
    drop trigger if exists taxes_reach_draft_lines on taxes;
    create trigger taxes_reach_draft_lines
      after update of tax_category, vat_category, amount, amount_type on taxes
      for each row
      when (new.tax_category is distinct from old.tax_category
            or new.amount is distinct from old.amount
            or new.amount_type is distinct from old.amount_type)
      execute function taxes_reach_draft_lines();
  end if;
end;
$$;

comment on column companies.vat_number is
  'Deprecated: the former name of tax_number, kept equal to it by keep_former_names_in_step(). Read and write tax_number; this column is removed in 0.38.0.';
comment on column contacts.vat_number is
  'Deprecated: the former name of tax_number, kept equal to it by keep_former_names_in_step(). Read and write tax_number; this column is removed in 0.38.0.';
comment on column country_defaults.vat_scheme is
  'Deprecated: the former name of tax_number_scheme, kept equal to it by keep_former_names_in_step(). Read tax_number_scheme; this column is removed in 0.38.0.';
comment on column taxes.vat_category is
  'Deprecated: the former name of tax_category, kept equal to it by keep_former_names_in_step(). Read and write tax_category; this column is removed in 0.38.0.';
comment on column tax_templates.vat_category is
  'Deprecated: the former name of tax_category, kept equal to it by keep_former_names_in_step(). Read tax_category; this column is removed in 0.38.0.';
comment on column document_lines.vat_category is
  'Deprecated: the former name of tax_category, kept equal to it by keep_former_names_in_step(). Read tax_category; this column is removed in 0.38.0.';
comment on column document_lines.vat_rate is
  'Deprecated: the former name of tax_rate, kept equal to it by keep_former_names_in_step(). Read tax_rate; this column is removed in 0.38.0.';

-- ---------------------------------------------------------------------------
-- The functions of the socle read and write the new names. Each is rewritten
-- from the catalogue, so nothing else of its latest definition moves; the
-- names of what each answers — `ec_sales_list().vat_number`, the evidence
-- `vat_number` of a probable duplicate, the field filled by a merge, the
-- keys of an import — are unchanged.
-- ---------------------------------------------------------------------------

do $$
declare
  r     record;
  v_def text;
  v_new text;
begin
  -- The bodies are read from the catalogue, where they were checked when they
  -- were written: they are not checked again (as pg_dump restores them), so a
  -- database assembled out of order, as an upgrade test assembles one, takes
  -- them as they are.
  perform set_config('check_function_bodies', 'off', true);
  -- A column read through an alias: `c.vat_number`, `l.vat_category`.
  for r in
    select to_regprocedure(x.fn) as fn
      from (values ('ekwo.suggest_duplicate_contacts(uuid, contact_type[])'),
                   ('ekwo.upcoming_filings(uuid, date, date)'),
                   ('ekwo.assert_stated_taxes(uuid)'),
                   ('ekwo.merge_contacts(uuid, uuid)')) as x(fn)
     where to_regprocedure(x.fn) is not null
  loop
    v_def := pg_get_functiondef(r.fn);
    v_new := regexp_replace(v_def, '\.vat_number\M', '.tax_number', 'g');
    v_new := regexp_replace(v_new, '\.vat_category\M', '.tax_category', 'g');
    v_new := regexp_replace(v_new, '\.vat_rate\M', '.tax_rate', 'g');
    v_new := replace(v_new, 'set vat_number            = ', 'set tax_number            = ');
    if v_new ~ '\.vat_(number|category|rate)\M' or v_new ~ 'set vat_number\M' then
      raise exception 'tax_number_and_tax_category: % no longer reads the columns this migration was written against.', r.fn;
    end if;
    -- A definition older than the one this was written against may name none.
    continue when v_new = v_def;
    execute v_new;
  end loop;

  -- A column named where a row of the table is written or copied.
  for r in
    select to_regprocedure(x.fn) as fn
      from (values ('ekwo.install_country_template(uuid, character, character, text)'),
                   ('ekwo.pack_upgrade(uuid, character, boolean)'),
                   ('ekwo.taxes_reach_draft_lines()')) as x(fn)
     where to_regprocedure(x.fn) is not null
  loop
    v_def := pg_get_functiondef(r.fn);
    v_new := regexp_replace(v_def, '\mvat_category\M', 'tax_category', 'g');
    continue when v_new = v_def;
    execute v_new;
  end loop;

  -- The customer's number, read from the contact; the rows it answers keep
  -- their column `vat_number`, and the steps between them read it so.
  if to_regprocedure('ekwo.ec_sales_list(uuid, date, date, text)') is not null then
    v_def := pg_get_functiondef('ekwo.ec_sales_list(uuid, date, date, text)'::regprocedure);
    v_new := replace(v_def, 'coalesce(ct.vat_number, '''')', 'coalesce(ct.tax_number, '''')');
    if v_new = v_def or v_new ~ 'ct\.vat_number\M' then
      raise exception 'tax_number_and_tax_category: ec_sales_list() no longer reads the contact the way this migration expects.';
    end if;
    execute v_new;
  end if;

  if to_regprocedure('ekwo.import_books(uuid, jsonb, boolean, boolean, boolean)') is not null then
    v_def := pg_get_functiondef('ekwo.import_books(uuid, jsonb, boolean, boolean, boolean)'::regprocedure);
    v_new := replace(v_def,
      'vat_number, registration_number, email, country)',
      'tax_number, registration_number, email, country)');
    if v_new = v_def then
      raise exception 'tax_number_and_tax_category: import_books() no longer writes the contacts the way this migration expects.';
    end if;
    execute v_new;
  end if;
end;
$$;

-- The tax of a line, frozen from its tax while the line is a draft. Written
-- under both names, so the former one never disagrees with a value this
-- trigger cleared.
create or replace function document_lines_snapshot_tax()
returns trigger
language plpgsql
set search_path = ekwo, pg_temp
as $$
declare
  v_state doc_state;
begin
  select d.state into v_state from documents d where d.id = new.document_id;
  if tg_op = 'UPDATE' and v_state <> 'draft' then
    return new;
  end if;

  if new.line_type <> 'product' or new.tax_id is null then
    new.tax_category := null;
    new.tax_rate     := null;
  else
    select t.tax_category,
           case when t.amount_type = 'percent' then t.amount end
      into new.tax_category, new.tax_rate
      from taxes t where t.id = new.tax_id;
  end if;
  new.vat_category := new.tax_category;
  new.vat_rate     := new.tax_rate;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- An archive is read under the column names of today.
-- ---------------------------------------------------------------------------

create function archive_former_columns()
returns table (table_name text, former_name text, current_name text)
language sql
immutable
set search_path = ekwo, pg_temp
as $$
  values ('ekwo.companies'::text,  'vat_number'::text,   'tax_number'::text),
         ('ekwo.contacts',         'vat_number',         'tax_number'),
         ('ekwo.taxes',            'vat_category',       'tax_category'),
         ('ekwo.document_lines',   'vat_category',       'tax_category'),
         ('ekwo.document_lines',   'vat_rate',           'tax_rate');
$$;

comment on function archive_former_columns() is
  'The columns of a company''s tables that an archive may carry under a former name: the table as an archive names it, the former column and the column of today. Read by archive_columns_under_current_names().';

create function archive_columns_under_current_names(p_tables jsonb)
returns jsonb
language plpgsql
stable
set search_path = ekwo, pg_temp
as $$
declare
  v_out  jsonb := p_tables;
  v_pair record;
  v_keep boolean;
begin
  for v_pair in select * from archive_former_columns() loop
    continue when jsonb_typeof(v_out -> v_pair.table_name) is distinct from 'array'
               or jsonb_array_length(v_out -> v_pair.table_name) = 0
               or not ((v_out -> v_pair.table_name -> 0) ? v_pair.former_name
                       or (v_out -> v_pair.table_name -> 0) ? v_pair.current_name);
    -- Whether this installation still has the former column.
    v_keep := exists (select 1 from pg_attribute a
                       where a.attrelid = to_regclass(v_pair.table_name)
                         and a.attname = v_pair.former_name
                         and a.attnum > 0 and not a.attisdropped);
    v_out := jsonb_set(v_out, array[v_pair.table_name], (
      select jsonb_agg(
               case when v_keep then x.r || jsonb_build_object(v_pair.former_name, x.v)
                    else x.r - v_pair.former_name end
               order by x.n)
        from (select e.r || jsonb_build_object(v_pair.current_name, e.v) as r, e.v, e.n
                from (select r, n,
                             case when r ? v_pair.current_name then r -> v_pair.current_name
                                  else r -> v_pair.former_name end as v
                        from jsonb_array_elements(v_out -> v_pair.table_name) with ordinality as a(r, n)) e) x));
  end loop;
  return v_out;
end;
$$;

comment on function archive_columns_under_current_names(jsonb) is
  'The tables of an archive with every column of archive_former_columns() under the name of today: filled from whichever of the two names the archive carries, the former one kept beside it while this installation still has that column and left out once it does not. Called by import_company() after the checksums are read.';

revoke execute on function archive_former_columns() from public;
revoke execute on function archive_columns_under_current_names(jsonb) from public;
grant execute on function archive_former_columns() to authenticated, service_role;
grant execute on function archive_columns_under_current_names(jsonb) to authenticated, service_role;

do $$
declare
  v_def text := pg_get_functiondef('ekwo.import_company(jsonb, uuid)'::regprocedure);
  v_new text;
begin
  v_new := replace(v_def,
    $old$  -- First pass: the rows, in the order the registry names.$old$,
    $new$  -- A column renamed since the archive was written is read under the
  -- name of today, after the checksums, which were read on the archive as it
  -- was written.
  v_tables := archive_columns_under_current_names(v_tables);

  -- First pass: the rows, in the order the registry names.$new$);
  if v_new = v_def then
    raise exception 'tax_number_and_tax_category: import_company() no longer loads its tables the way this migration expects.';
  end if;
  execute v_new;
end;
$$;
