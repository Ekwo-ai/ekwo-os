-- Ekwo OS — the schema this release defines is 0.33.0.
--
-- `ekwo_schema_version()` is the one place the number lives, and a migration
-- is the only thing that moves it. A database then answers for the files it
-- has actually run rather than for what somebody believed it had run: the
-- column default and `init_instance()` both call this function, so a fresh
-- install records the new number without a second edit, and `ekwo migrate`
-- reads it back onto `instance.schema_version` for a database that was
-- installed at an older one.
--
-- Between 0.32.1 and here, migrations of functions only:
--
-- - `20261204071812_a_combination_walk_leaves_a_branch_with_no_answer`
--   redefines `combination_subsets()` with the same signature and answers;
-- - `20261204124528_an_issued_line_names_its_product_once` adds
--   `set_line_product()` and `set_line_products()`, and redefines
--   `document_lines_guard_posted()` and five other triggers of
--   `document_lines` with one exemption (decision 0101).
--
-- No table, no column. The packages call the two new functions only on a
-- schema that has them (`SCHEMA_FEATURES.line_product_naming`), so the floor
-- of `ekwo-os`, `@ekwo-ai/core` and `@ekwo-ai/mcp` stays at 0.19.0.

create or replace function ekwo_schema_version()
returns text
language sql
immutable
as $$
  select '0.33.0'::text;
$$;

comment on function ekwo_schema_version() is
  'Schema version of the installed release. Bumped by a migration, never by hand.';

-- `create or replace` keeps the privileges the function already had, and the
-- revoke is what every file of this directory ends with.
revoke execute on all functions in schema ekwo from public;
grant execute on function ekwo_schema_version() to authenticated, service_role;
