-- Ekwo OS — the schema this release defines is 0.30.0.
--
-- `ekwo_schema_version()` is the one place the number lives, and a migration
-- is the only thing that moves it. A database then answers for the files it
-- has actually run rather than for what somebody believed it had run: the
-- column default and `init_instance()` both call this function, so a fresh
-- install records the new number without a second edit, and `ekwo migrate`
-- reads it back onto `instance.schema_version` for a database that was
-- installed at an older one.
--
-- 0.29.0 added no migration and kept the schema at 0.28.0. Between 0.28.0 and
-- here, the socle received one migration after the last one 0.28.0 shipped,
-- additive: `20261130073112_a_form_names_the_month_its_periods_start` — the
-- column `tax_report_templates.period_anchor_month`, the default and the
-- not-null constraint taken off `company_filing_periods.anchor_month`, and
-- `upcoming_filings()` replaced with the same arguments and the same answer.
-- The command line writes the new column when it installs a pack whose form
-- names one, and only then, so every other pack still loads on an older
-- schema.
--
-- The floor of `ekwo-os`, `@ekwo-ai/core` and `@ekwo-ai/mcp` stays at 0.19.0.

create or replace function ekwo_schema_version()
returns text
language sql
immutable
as $$
  select '0.30.0'::text;
$$;

comment on function ekwo_schema_version() is
  'Schema version of the installed release. Bumped by a migration, never by hand.';

-- `create or replace` keeps the privileges the function already had, and the
-- revoke is what every file of this directory ends with.
revoke execute on all functions in schema ekwo from public;
grant execute on function ekwo_schema_version() to authenticated, service_role;
