-- Ekwo OS — the former names are removed.
--
-- 0.37.0 renamed, before 1.0, the names that said value added tax or used
-- "statement" for three things (`docs/releasing.md`, "Names that change
-- before 1.0"), and kept every former name answering for one minor release.
-- This release removes them, as 0.37.0 announced:
--
-- - the functions `vat_return()`, `contact_statement()` and
--   `settle_from_statement()`, wrappers over `tax_return()`,
--   `statement_of_account()` and `settle_from_bank_statement()`;
-- - the views `tax_report_templates` and `tax_report_box_templates`, over
--   `tax_return_forms` and `tax_return_form_boxes`;
-- - the columns `companies.vat_number`, `contacts.vat_number`,
--   `country_defaults.vat_scheme`, `taxes.vat_category`,
--   `tax_templates.vat_category`, `document_lines.vat_category` and
--   `document_lines.vat_rate`, with `keep_former_names_in_step()` and its
--   triggers, which kept them equal to `tax_number`, `tax_number_scheme`,
--   `tax_category` and `tax_rate`.
--
-- And the three legacy fields of the periodic return, superseded since 0.4.0
-- and kept for older readers until now:
--
-- - `companies.vat_period`, with the two triggers that mirrored it to and
--   from `company_filing_periods` (`companies_vat_period_is_a_filing_period`,
--   `company_filing_periods_mirror`): the cadence of each declaration is read
--   from `company_filing_periods`, the periodic return's through
--   `filing_period(company, periodic_return_code(company))`;
-- - `country_defaults.vat_period_default`: the cadence each form proposes is
--   `tax_return_forms.period_default`.
--
-- (`defaults.vat_period` in a pack's `manifest.json` is refused by the pack
-- format of this release; no table held it.)
--
-- An archive written before this release still carries the former columns:
-- `archive_columns_under_current_names()` reads each under the name of today
-- and leaves out `companies.vat_period`, which `company_filing_periods`, in
-- the same archive, holds.
--
-- **Breaking**: a client that calls or reads a former name is refused by
-- Postgres. The packages of this release name each object as the schema they
-- reach does, so their schema floor stays at 0.19.0.

set search_path = ekwo, pg_temp;

drop function vat_return(uuid, date, date, text);
drop function contact_statement(uuid, uuid, date, date);
drop function settle_from_statement(uuid, uuid[], numeric[], jsonb);

drop view tax_report_templates;
drop view tax_report_box_templates;

-- ---------------------------------------------------------------------------
-- The former columns, and what kept them in step.
-- ---------------------------------------------------------------------------

drop trigger companies_zz_former_names_in_step on companies;
drop trigger contacts_zz_former_names_in_step on contacts;
drop trigger country_defaults_zz_former_names_in_step on country_defaults;
drop trigger taxes_zz_former_names_in_step on taxes;
drop trigger tax_templates_zz_former_names_in_step on tax_templates;
drop trigger document_lines_zz_former_names_in_step on document_lines;
drop function keep_former_names_in_step();

drop trigger taxes_reach_draft_lines on taxes;
create trigger taxes_reach_draft_lines
  after update of tax_category, amount, amount_type on taxes
  for each row
  when (new.tax_category is distinct from old.tax_category
        or new.amount is distinct from old.amount
        or new.amount_type is distinct from old.amount_type)
  execute function taxes_reach_draft_lines();

-- The tax of a line, frozen from its tax while the line is a draft, under
-- its one name.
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
    return new;
  end if;

  select t.tax_category,
         case when t.amount_type = 'percent' then t.amount end
    into new.tax_category, new.tax_rate
    from taxes t where t.id = new.tax_id;
  return new;
end;
$$;

alter table companies        drop column vat_number;
alter table contacts         drop column vat_number;
alter table country_defaults drop column vat_scheme;
alter table taxes            drop column vat_category;
alter table tax_templates    drop column vat_category;
alter table document_lines   drop column vat_category;
alter table document_lines   drop column vat_rate;

-- ---------------------------------------------------------------------------
-- The legacy fields of the periodic return.
-- ---------------------------------------------------------------------------

drop trigger companies_vat_period_is_a_filing_period on companies;
drop function companies_vat_period_is_a_filing_period();
drop trigger company_filing_periods_mirror on company_filing_periods;
drop function company_filing_periods_mirror();

alter table companies        drop column vat_period;
alter table country_defaults drop column vat_period_default;

-- ---------------------------------------------------------------------------
-- An archive is read under the column names of today.
-- ---------------------------------------------------------------------------

-- A former column with no successor (`current_name` null) is data an
-- installation holds elsewhere, and is left out.
create or replace function archive_former_columns()
returns table (table_name text, former_name text, current_name text)
language sql
immutable
set search_path = ekwo, pg_temp
as $$
  values ('ekwo.companies'::text,  'vat_number'::text,   'tax_number'::text),
         ('ekwo.contacts',         'vat_number',         'tax_number'),
         ('ekwo.taxes',            'vat_category',       'tax_category'),
         ('ekwo.document_lines',   'vat_category',       'tax_category'),
         ('ekwo.document_lines',   'vat_rate',           'tax_rate'),
         ('ekwo.companies',        'vat_period',         null);
$$;

comment on function archive_former_columns() is
  'The columns of a company''s tables that an archive may carry under a former name: the table as an archive names it, the former column and the column of today — null for a former column whose data the archive holds elsewhere (companies.vat_period, in company_filing_periods). Read by archive_columns_under_current_names().';

create or replace function archive_columns_under_current_names(p_tables jsonb)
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
                       or (v_out -> v_pair.table_name -> 0) ? coalesce(v_pair.current_name, v_pair.former_name));
    -- Whether this installation still has the former column.
    v_keep := exists (select 1 from pg_attribute a
                       where a.attrelid = to_regclass(v_pair.table_name)
                         and a.attname = v_pair.former_name
                         and a.attnum > 0 and not a.attisdropped);
    continue when v_keep and v_pair.current_name is null;
    v_out := jsonb_set(v_out, array[v_pair.table_name], (
      select jsonb_agg(
               case when v_keep then x.r || jsonb_build_object(v_pair.former_name, x.v)
                    else x.r - v_pair.former_name end
               order by x.n)
        from (select case when v_pair.current_name is null then e.r
                          else e.r || jsonb_build_object(v_pair.current_name, e.v) end as r,
                     e.v, e.n
                from (select r, n,
                             case when v_pair.current_name is not null and r ? v_pair.current_name
                                  then r -> v_pair.current_name
                                  else r -> v_pair.former_name end as v
                        from jsonb_array_elements(v_out -> v_pair.table_name) with ordinality as a(r, n)) e) x));
  end loop;
  return v_out;
end;
$$;
