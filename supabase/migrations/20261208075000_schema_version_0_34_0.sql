-- Ekwo OS — the schema this release defines is 0.34.0.
--
-- `ekwo_schema_version()` is the one place the number lives, and a migration
-- is the only thing that moves it. A database then answers for the files it
-- has actually run rather than for what somebody believed it had run: the
-- column default and `init_instance()` both call this function, so a fresh
-- install records the new number without a second edit, and `ekwo migrate`
-- reads it back onto `instance.schema_version` for a database that was
-- installed at an older one.
--
-- Between 0.33.0 and here, additive migrations only:
--
-- - `20261205083000_a_key_in_use_is_stamped_once_a_minute` redefines
--   `touch_api_key()` with the same signature;
-- - `20261207160000_a_pack_declares_the_obligations_of_the_year` adds
--   `tax_report_templates.deadline_months` and `filed_by`, the role
--   `obligation`, and redefines `filing_deadline()`, `upcoming_filings()` and
--   `portfolio_upcoming_filings()` with the same signatures and columns;
-- - `20261207160216_reporting_views` adds `api_keys.database_role`, the
--   reporting views and `reporting_companies()`, and gives `create_api_key()`
--   one more argument, which defaults to none;
-- - `20261207201000_a_portfolio_line_is_read_at_once` gives
--   `portfolio_upcoming_filings()` one more argument, which defaults to every
--   company, and adds `portfolio_lines()`;
-- - `20261208071000_reporting_documents` adds the view `reporting_documents`;
-- - the module `budgets` adds the view `budgets.reporting_lines`
--   (`20261207160217_budgets_reporting_lines`).
--
-- The packages read `api_keys.database_role` only on a schema that has it
-- (`SCHEMA_FEATURES.key_database_role`), and call the other functions as
-- before, so the floor of `ekwo-os`, `@ekwo-ai/core` and `@ekwo-ai/mcp` stays
-- at 0.19.0.

create or replace function ekwo_schema_version()
returns text
language sql
immutable
as $$
  select '0.34.0'::text;
$$;

comment on function ekwo_schema_version() is
  'Schema version of the installed release. Bumped by a migration, never by hand.';

-- `create or replace` keeps the privileges the function already had, and the
-- revoke is what every file of this directory ends with.
revoke execute on all functions in schema ekwo from public;
grant execute on function ekwo_schema_version() to authenticated, service_role;
