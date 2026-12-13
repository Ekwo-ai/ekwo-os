-- Ekwo OS — the schema this release defines is 0.37.0.
--
-- `ekwo_schema_version()` is the one place the number lives, and a migration
-- is the only thing that moves it. A database then answers for the files it
-- has actually run rather than for what somebody believed it had run: the
-- column default and `init_instance()` both call this function, so a fresh
-- install records the new number without a second edit, and `ekwo migrate`
-- reads it back onto `instance.schema_version` for a database that was
-- installed at an older one.
--
-- Between 0.36.0 and here, the names renamed before 1.0 arrive beside the
-- former ones (`docs/releasing.md`, "Names that change before 1.0"), and
-- every former name keeps answering what it did:
--
-- - `20261213120000_tax_return_is_the_periodic_return` adds `tax_return()`;
--   `vat_return()` is a wrapper over it;
-- - `20261213120100_statement_of_account_is_its_name` adds
--   `statement_of_account()`; `contact_statement()` is a wrapper over it;
-- - `20261213120200_settle_from_bank_statement_is_its_name` adds
--   `settle_from_bank_statement()`; `settle_from_statement()` is a wrapper
--   over it;
-- - `20261213120300_tax_return_forms` renames `tax_report_templates` and
--   `tax_report_box_templates` to `tax_return_forms` and
--   `tax_return_form_boxes`, and leaves under the former names a view of the
--   same rows, written through;
-- - `20261213120400_tax_number_and_tax_category` renames `vat_number`,
--   `vat_scheme`, `vat_category` and `vat_rate` to `tax_number`,
--   `tax_number_scheme`, `tax_category` and `tax_rate`, and keeps each former
--   column in step with its successor;
-- - the modules `consolidation`, `contracts` and `crm` read `tax_number`
--   (`20261213120500`, `20261213120510`, `20261213120520`);
-- - and, before them, the additive migrations of the contracts and crm
--   modules and of the duplicates of contacts listed in the changelog.
--
-- The packages read the new columns only where `SCHEMA_FEATURES.tax_names`
-- says the schema has them, and call the functions under their former names,
-- which every schema at the floor has: no migration here is breaking, and the
-- floor of `ekwo-os`, `@ekwo-ai/core` and `@ekwo-ai/mcp` stays at 0.19.0.

create or replace function ekwo_schema_version()
returns text
language sql
immutable
as $$
  select '0.37.0'::text;
$$;

comment on function ekwo_schema_version() is
  'Schema version of the installed release. Bumped by a migration, never by hand.';

-- `create or replace` keeps the privileges the function already had, and the
-- revoke is what every file of this directory ends with.
revoke execute on all functions in schema ekwo from public;
grant execute on function ekwo_schema_version() to authenticated, service_role;
