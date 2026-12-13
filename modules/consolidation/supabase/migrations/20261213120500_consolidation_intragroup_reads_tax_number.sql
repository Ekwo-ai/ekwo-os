-- Ekwo — the `consolidation` module reads a contact's tax number under its name.
--
-- The socle renamed `companies.vat_number` and `contacts.vat_number` to
-- `tax_number` (`20261213120400_tax_number_and_tax_category`), keeping the
-- former column in step until 0.38.0.
-- `consolidation.intragroup_parties(uuid, uuid, date, date)` reads the new column, so it
-- keeps working once the former one is removed. Rewritten from the catalogue:
-- the same signature, the same rows and the same grants — what it answers
-- keeps its keys, `vat_number` included. No table, no column, no index.

do $$
declare
  v_def text := pg_get_functiondef('consolidation.intragroup_parties(uuid, uuid, date, date)'::regprocedure);
  v_new text := regexp_replace(v_def, '\.vat_number\M', '.tax_number', 'g');
begin
  if not exists (select 1 from pg_attribute a
                  where a.attrelid = 'ekwo.contacts'::regclass and a.attname = 'tax_number'
                    and a.attnum > 0 and not a.attisdropped) then
    raise exception 'socle_too_old: the consolidation module needs socle migration 20261213120400 (tax_number_and_tax_category). Run ekwo migrate first.';
  end if;
  if v_new = v_def or v_new ~ '\.vat_number\M' then
    raise exception 'consolidation_intragroup_reads_tax_number: intragroup_parties() no longer reads the column this migration was written against.';
  end if;
  execute v_new;
end;
$$;
