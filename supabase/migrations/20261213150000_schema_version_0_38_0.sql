-- Ekwo OS — the schema this release defines is 0.38.0.
--
-- `ekwo_schema_version()` is the one place the number lives, and a migration
-- is the only thing that moves it. A database then answers for the files it
-- has actually run rather than for what somebody believed it had run: the
-- column default and `init_instance()` both call this function, so a fresh
-- install records the new number without a second edit, and `ekwo migrate`
-- reads it back onto `instance.schema_version` for a database that was
-- installed at an older one.
--
-- Between 0.37.0 and here, one migration, and it is breaking:
-- `20261213140000_the_former_names_are_removed` drops the former names
-- 0.37.0 kept beside the renamed ones — the functions `vat_return()`,
-- `contact_statement()` and `settle_from_statement()`, the views
-- `tax_report_templates` and `tax_report_box_templates`, the columns
-- `vat_number`, `vat_scheme`, `vat_category` and `vat_rate` — and the legacy
-- columns `companies.vat_period` and `country_defaults.vat_period_default`.
-- The floor of `ekwo-os`, `@ekwo-ai/core` and `@ekwo-ai/mcp` rises to
-- 0.38.0: their reads name the new columns and tables only.

create or replace function ekwo_schema_version()
returns text
language sql
immutable
as $$
  select '0.38.0'::text;
$$;

comment on function ekwo_schema_version() is
  'Schema version of the installed release. Bumped by a migration, never by hand.';

-- `create or replace` keeps the privileges the function already had, and the
-- revoke is what every file of this directory ends with.
revoke execute on all functions in schema ekwo from public;
grant execute on function ekwo_schema_version() to authenticated, service_role;
