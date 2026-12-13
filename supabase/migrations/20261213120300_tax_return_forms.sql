-- Ekwo OS — the forms of a tax return are `tax_return_forms` and their boxes
-- `tax_return_form_boxes`.
--
-- `tax_report_templates` and `tax_report_box_templates` hold the forms of the
-- periodic tax return a pack declares, and the boxes of each. The glossary
-- calls the declaration a tax return (`docs/glossary.md`), and the tables now
-- say so, announced in `docs/releasing.md` ("Names that change before 1.0").
--
-- The tables are renamed in place — every row, key, index, policy and grant
-- kept, and the foreign keys that point at them follow — and their
-- constraints, indexes and policies take the new name as their prefix. Under
-- the former names, for one minor release, a view of the same columns stays:
-- `security_invoker`, so the policies of the table judge the reader, and
-- simple enough for Postgres to write through, so a seed or a client of an
-- earlier release reads and writes it as it did. The functions of the socle
-- that named the former tables read the new ones. Additive.

set search_path = ekwo, pg_temp;

alter table tax_report_templates rename to tax_return_forms;
alter table tax_report_box_templates rename to tax_return_form_boxes;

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
  -- The constraints, and with them the indexes that carry them.
  for r in
    select c.conrelid::regclass as tbl, c.conname, f.former, f.current
      from pg_constraint c
      join (values ('tax_return_forms'::regclass, 'tax_report_templates_', 'tax_return_forms_'),
                   ('tax_return_form_boxes'::regclass, 'tax_report_box_templates_', 'tax_return_form_boxes_'))
        as f(tbl, former, current) on f.tbl = c.conrelid
     where starts_with(c.conname, f.former)
  loop
    execute format('alter table %s rename constraint %I to %I',
                   r.tbl, r.conname, r.current || substr(r.conname, length(r.former) + 1));
  end loop;

  -- The indexes that carry no constraint.
  for r in
    select i.indexrelid::regclass::text as idx, ic.relname, f.former, f.current
      from pg_index i
      join pg_class ic on ic.oid = i.indexrelid
      join (values ('tax_return_forms'::regclass, 'tax_report_templates_', 'tax_return_forms_'),
                   ('tax_return_form_boxes'::regclass, 'tax_report_box_templates_', 'tax_return_form_boxes_'))
        as f(tbl, former, current) on f.tbl = i.indrelid
     where starts_with(ic.relname, f.former)
  loop
    execute format('alter index %s rename to %I', r.idx, r.current || substr(r.relname, length(r.former) + 1));
  end loop;

  for r in
    select p.polrelid::regclass as tbl, p.polname, f.former, f.current
      from pg_policy p
      join (values ('tax_return_forms'::regclass, 'tax_report_templates_', 'tax_return_forms_'),
                   ('tax_return_form_boxes'::regclass, 'tax_report_box_templates_', 'tax_return_form_boxes_'))
        as f(tbl, former, current) on f.tbl = p.polrelid
     where starts_with(p.polname, f.former)
  loop
    execute format('alter policy %I on %s rename to %I',
                   r.polname, r.tbl, r.current || substr(r.polname, length(r.former) + 1));
  end loop;

  -- Every function of the socle whose body names a former table.
  for r in
    select p.oid::regprocedure as fn
      from pg_proc p
     where p.pronamespace = 'ekwo'::regnamespace
       and p.prosrc ~ '\m(tax_report_templates|tax_report_box_templates)\M'
  loop
    v_def := pg_get_functiondef(r.fn);
    v_new := regexp_replace(v_def, '\mtax_report_templates\M', 'tax_return_forms', 'g');
    v_new := regexp_replace(v_new, '\mtax_report_box_templates\M', 'tax_return_form_boxes', 'g');
    execute v_new;
  end loop;

  execute format('comment on function tax_return(uuid, date, date, text) is %L',
                 regexp_replace(obj_description('ekwo.tax_return(uuid, date, date, text)'::regprocedure, 'pg_proc'),
                                '\mtax_report_templates\M', 'tax_return_forms', 'g'));
end;
$$;

create view tax_report_templates with (security_invoker = true) as
  select * from tax_return_forms;

create view tax_report_box_templates with (security_invoker = true) as
  select * from tax_return_form_boxes;

comment on view tax_report_templates is
  'Deprecated: the former name of tax_return_forms, the same rows and columns, read and written through. Read tax_return_forms; this name is removed in 0.38.0.';
comment on view tax_report_box_templates is
  'Deprecated: the former name of tax_return_form_boxes, the same rows and columns, read and written through. Read tax_return_form_boxes; this name is removed in 0.38.0.';

grant select on tax_report_templates to authenticated, service_role;
grant select on tax_report_box_templates to authenticated, service_role;
