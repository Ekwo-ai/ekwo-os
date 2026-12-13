-- Ekwo OS — a merge repoints a table that names a contact without a company.
--
-- `merge_contacts()` (`20261019090000`, last rewritten by `20261124091000`)
-- reads from the catalogue every foreign key to `contacts` and moves each
-- column from the absorbed contact to the kept one with
-- `update … where <column> = absorbed and company_id = <company>`. Every
-- table of Ekwo OS carries `company_id`; a table of another application on
-- the same database may not. One that references `contacts(id)` alone made
-- every merge fail, from the screen, the command line or the MCP tool:
-- `42703: column "company_id" does not exist`.
--
-- The walk now asks the catalogue whether the table has a `company_id`
-- column. Where it has one, the statement is the one it was. Where it has
-- none, the column is repointed on the contact alone: the absorbed contact is
-- of one company, so no row of another company names it.
--
-- And where moving a column onto the kept contact would give a table two rows
-- its unique constraint allows only one of — a row naming each contact, in a
-- table that holds one per contact — the merge is refused by name,
-- `merge_conflict`, saying the table, the column and the constraint, instead
-- of the bare constraint error. The code stays 23505. A constraint checked
-- at the end of the transaction (deferred) is not caught here.
--
-- Rewritten from the catalogue, the way `20261124091000` was, so nothing else
-- of the latest definition moves. Same signature. Additive.

set search_path = ekwo, pg_temp;

do $$
declare
  v_oid oid := 'ekwo.merge_contacts(uuid, uuid)'::regprocedure;
  v_def text := pg_get_functiondef(v_oid);
  v_new text;
begin
  v_new := replace(v_def,
    $old$  v_record   contact_merges;
begin$old$,
    $new$  v_record   contact_merges;
  v_constraint text;
begin$new$);
  v_new := replace(v_new,
    $old$    select c.conrelid::regclass as tbl, a.attname
      from pg_constraint c$old$,
    $new$    select c.conrelid::regclass as tbl, a.attname,
           -- A table of another application may name a contact without a company.
           exists (select 1 from pg_attribute h
                    where h.attrelid = c.conrelid and h.attname = 'company_id'
                      and h.attnum > 0 and not h.attisdropped) as by_company
      from pg_constraint c$new$);
  v_new := replace(v_new,
    $old$    execute format('update %s set %I = $1 where %I = $2 and company_id = $3', r.tbl, r.attname, r.attname)
      using p_keep, p_absorb, v_company;
    get diagnostics v_n = row_count;$old$,
    $new$    begin
      if r.by_company then
        execute format('update %s set %I = $1 where %I = $2 and company_id = $3', r.tbl, r.attname, r.attname)
          using p_keep, p_absorb, v_company;
      else
        -- The absorbed contact is of one company: no row of another names it.
        execute format('update %s set %I = $1 where %I = $2', r.tbl, r.attname, r.attname)
          using p_keep, p_absorb;
      end if;
      get diagnostics v_n = row_count;
    exception when unique_violation then
      get stacked diagnostics v_constraint = constraint_name;
      raise exception 'merge_conflict: % holds a row naming % and one naming % in %, and its constraint % allows only one: settle those rows in % before merging',
        r.tbl, v_keep.name, v_absorb.name, r.attname, coalesce(v_constraint, '?'), r.tbl
        using errcode = '23505';
    end;$new$);
  if position('as by_company' in v_new) = 0
     or position('where %I = $2'', r.tbl' in v_new) = 0
     or position('merge_conflict:' in v_new) = 0
     or position('v_constraint text;' in v_new) = 0 then
    raise exception 'a_merge_repoints_a_table_without_company: merge_contacts no longer walks the references it was written against.';
  end if;
  execute v_new;
end;
$$;

comment on function merge_contacts(uuid, uuid) is
  'Merges two contacts of one company (decision 0074): every reference of p_absorb — every foreign key to contacts, read from the catalogue, posted lines and issued documents included, the branches whose parent it was, the files attached to it — moves onto p_keep in one transaction; its learned motifs are folded into the kept contact''s; the kept contact''s empty fields are filled from the absorbed one, never overwritten; and the absorbed contact is retired, inactive with merged_into = p_keep, never deleted. A referencing table without company_id — another application''s, on the same database — is repointed on the contact alone. Needs contacts.write and reconcile.write. Refuses unknown_contact, same_contact, already_merged, different_identifiers (two VAT or registration numbers), matching_across_parties, merge_conflict (a referencing table whose unique constraint would hold two rows for the kept contact, named with its column and constraint) and not_allowed by name. Recorded in contact_merges, which the two guards of what was posted read in this transaction alone, and written to the trail as contacts_merged, with line_contact_merged and document_contact_merged for each posted row moved. Answers the row of contact_merges: the two contacts, who merged them, what moved, table by table, and what was filled.';
