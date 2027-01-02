-- Ekwo OS — the schema this release defines is 0.39.0.
--
-- `ekwo_schema_version()` is the one place the number lives, and a migration
-- is the only thing that moves it. A database then answers for the files it
-- has actually run rather than for what somebody believed it had run: the
-- column default and `init_instance()` both call this function, so a fresh
-- install records the new number without a second edit, and `ekwo migrate`
-- reads it back onto `instance.schema_version` for a database that was
-- installed at an older one.
--
-- Between 0.38.0 and here, additive migrations only:
--
-- - `20261231070000_a_self_billing_agreement_is_held_on_the_contact` adds
--   `contact_tax_certificates.kind`, and has `buyer_certificate_for()` read
--   the certificates of buyers only;
-- - the module `contracts` replaces `contracts.recurring_yearly()`, with the
--   same signature (`20261229070000`);
-- - the module `einvoicing` adds `einvoicing.check_self_billing()` and
--   replaces `einvoicing.record_issue()`, with the same signature
--   (`20261231070100_einvoicing_self_billing`).
--
-- The packages read the new column and call the new function only on a schema
-- that has them (`SCHEMA_FEATURES.self_billing_agreements`), so the floor of
-- `ekwo-os`, `@ekwo-ai/core` and `@ekwo-ai/mcp` stays at 0.19.0.

create or replace function ekwo_schema_version()
returns text
language sql
immutable
as $$
  select '0.39.0'::text;
$$;

comment on function ekwo_schema_version() is
  'Schema version of the installed release. Bumped by a migration, never by hand.';

-- `create or replace` keeps the privileges the function already had, and the
-- revoke is what every file of this directory ends with.
revoke execute on all functions in schema ekwo from public;
grant execute on function ekwo_schema_version() to authenticated, service_role;
