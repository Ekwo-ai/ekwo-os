-- Ekwo OS — the schema this release defines is 0.35.0.
--
-- `ekwo_schema_version()` is the one place the number lives, and a migration
-- is the only thing that moves it. A database then answers for the files it
-- has actually run rather than for what somebody believed it had run: the
-- column default and `init_instance()` both call this function, so a fresh
-- install records the new number without a second edit, and `ekwo migrate`
-- reads it back onto `instance.schema_version` for a database that was
-- installed at an older one.
--
-- Between 0.34.0 and here, additive migrations only:
--
-- - `20261209070000_reporting_bank_lines` adds the view
--   `reporting_bank_lines`;
-- - `20261210070000_reporting_document_lines` adds the view
--   `reporting_document_lines`;
-- - `20261211070000_reporting_open_amounts` adds two columns at the end of
--   the view `reporting_entry_lines`;
-- - `20261211080000_documents_are_counted_by_month` adds
--   `document_counts_by_month()`;
-- - the module `contracts` adds `contracts.counts_by_month()`
--   (`20261211080100_contracts_counted_by_month`).
--
-- The packages call `document_counts_by_month()` only on a schema that has
-- it (`SCHEMA_FEATURES.document_counts`), and a module's function where the
-- module has it, so the floor of `ekwo-os`, `@ekwo-ai/core` and
-- `@ekwo-ai/mcp` stays at 0.19.0.

create or replace function ekwo_schema_version()
returns text
language sql
immutable
as $$
  select '0.35.0'::text;
$$;

comment on function ekwo_schema_version() is
  'Schema version of the installed release. Bumped by a migration, never by hand.';

-- `create or replace` keeps the privileges the function already had, and the
-- revoke is what every file of this directory ends with.
revoke execute on all functions in schema ekwo from public;
grant execute on function ekwo_schema_version() to authenticated, service_role;
