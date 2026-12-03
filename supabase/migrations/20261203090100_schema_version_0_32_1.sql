-- Ekwo OS — the schema this release defines is 0.32.1.
--
-- `ekwo_schema_version()` is the one place the number lives, and a migration
-- is the only thing that moves it. A database then answers for the files it
-- has actually run rather than for what somebody believed it had run: the
-- column default and `init_instance()` both call this function, so a fresh
-- install records the new number without a second edit, and `ekwo migrate`
-- reads it back onto `instance.schema_version` for a database that was
-- installed at an older one.
--
-- Between 0.32.0 and here, two migrations, all of functions only:
--
-- - `20261203070000_sure_pairs_are_weighed_within_their_group` redefines
--   `matchable_lines()` and `suggest_sure_pairs()` — the same signatures,
--   columns and rows, computed faster;
-- - `20261203090000_an_analysis_reads_its_periods_in_one_pass` adds
--   `financial_analysis_of_periods()` and the four-argument
--   `financial_analysis_by_month(company, from, to, aggregates)`, and
--   redefines `financial_analysis()` and the three-argument
--   `financial_analysis_by_month()` with the same signatures, rows and
--   refusals.
--
-- No table, no column. No package reads or calls anything an older schema
-- lacks, so the floor of `ekwo-os`, `@ekwo-ai/core` and `@ekwo-ai/mcp` stays
-- at 0.19.0.

create or replace function ekwo_schema_version()
returns text
language sql
immutable
as $$
  select '0.32.1'::text;
$$;

comment on function ekwo_schema_version() is
  'Schema version of the installed release. Bumped by a migration, never by hand.';

-- `create or replace` keeps the privileges the function already had, and the
-- revoke is what every file of this directory ends with.
revoke execute on all functions in schema ekwo from public;
grant execute on function ekwo_schema_version() to authenticated, service_role;
