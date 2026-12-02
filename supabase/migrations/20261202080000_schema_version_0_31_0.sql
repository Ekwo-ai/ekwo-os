-- Ekwo OS — the schema this release defines is 0.31.0.
--
-- `ekwo_schema_version()` is the one place the number lives, and a migration
-- is the only thing that moves it. A database then answers for the files it
-- has actually run rather than for what somebody believed it had run: the
-- column default and `init_instance()` both call this function, so a fresh
-- install records the new number without a second edit, and `ekwo migrate`
-- reads it back onto `instance.schema_version` for a database that was
-- installed at an older one.
--
-- Between 0.30.0 and here, two migrations, both of functions only:
--
-- - the socle's `20261201070000_a_sale_gives_its_base_to_two_forms` redefines
--   `vat_return()` — a base posting may name a box of another form of its
--   pack; every list written before reads as it did;
-- - the `crm` module's `20261202060000_crm_deal_amount_from_its_quote` adds
--   `crm.deal_amount()` and reads the amount of a deal through it in
--   `crm.board()`, `crm.card_of()` and `crm.deal_of_document()`, each of which
--   keeps its shape and gains one key, `amount_document_id`.
--
-- No table, no column. No package reads or calls anything an older schema
-- lacks, so the floor of `ekwo-os`, `@ekwo-ai/core` and `@ekwo-ai/mcp` stays
-- at 0.19.0.

create or replace function ekwo_schema_version()
returns text
language sql
immutable
as $$
  select '0.31.0'::text;
$$;

comment on function ekwo_schema_version() is
  'Schema version of the installed release. Bumped by a migration, never by hand.';

-- `create or replace` keeps the privileges the function already had, and the
-- revoke is what every file of this directory ends with.
revoke execute on all functions in schema ekwo from public;
grant execute on function ekwo_schema_version() to authenticated, service_role;
