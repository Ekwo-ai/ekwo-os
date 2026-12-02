-- Ekwo OS — the schema this release defines is 0.32.0.
--
-- `ekwo_schema_version()` is the one place the number lives, and a migration
-- is the only thing that moves it. A database then answers for the files it
-- has actually run rather than for what somebody believed it had run: the
-- column default and `init_instance()` both call this function, so a fresh
-- install records the new number without a second edit, and `ekwo migrate`
-- reads it back onto `instance.schema_version` for a database that was
-- installed at an older one.
--
-- Between 0.31.0 and here, five migrations, all of functions only:
--
-- - `20261202160800_duplicates_are_grouped_by_passing_labels` redefines
--   `suggest_duplicate_contacts()` — the same signature, columns and rows,
--   computed faster;
-- - `20261202163012_what_the_documents_still_owe` adds `owed_on_documents()`;
-- - `20261202163013_an_analysis_reads_its_months_at_once` adds
--   `financial_analysis_by_month()`;
-- - `20261202183000_an_archive_sorts_in_memory` gives the functions of the
--   archive their own `work_mem`, and changes nothing they answer;
-- - `20261202201500_the_lines_that_name_nobody_are_weighed_together` adds
--   `contact_candidates_of()` and redefines `name_agreement()`,
--   `contact_candidates()` and `suggest_line_contacts()` with the same
--   signatures and columns.
--
-- No table, no column. No package reads or calls anything an older schema
-- lacks, so the floor of `ekwo-os`, `@ekwo-ai/core` and `@ekwo-ai/mcp` stays
-- at 0.19.0.

create or replace function ekwo_schema_version()
returns text
language sql
immutable
as $$
  select '0.32.0'::text;
$$;

comment on function ekwo_schema_version() is
  'Schema version of the installed release. Bumped by a migration, never by hand.';

-- `create or replace` keeps the privileges the function already had, and the
-- revoke is what every file of this directory ends with.
revoke execute on all functions in schema ekwo from public;
grant execute on function ekwo_schema_version() to authenticated, service_role;
