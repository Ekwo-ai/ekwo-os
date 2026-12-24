# REPORT — create_document over the API, for a machine key

Branch `feat/create-document-machine-key`, commit `4104b73b` (not pushed).

## What was built

- **`create_document(...)`** (SQL, security definer, `search_path = public, pg_temp`):
  header + lines in one transaction. Callable over PostgREST by a member or a
  machine key holding `documents.write`. Idempotent by `client_ref`: the same
  reference creates nothing and answers the first document with
  `replayed = true` (a concurrent race is settled by the unique index,
  `on conflict … do nothing`, then the winner's document is read). Answers one
  record: `document_id, number, state, currency_code, amount_untaxed,
  amount_tax, amount_total, replayed`. Currency defaults to the company's.
- **`add_document_lines(document, lines jsonb, replace default false)`** (SQL,
  security definer): the only place a line becomes a `document_lines` row,
  used by `create_document()` and by the core for adding and replacing lines.
  Same resolution as the core had: product by id then code fills name,
  description, unit, price, tax; account by id/code, or left to
  `resolve_line_account()`; tax by id, code, product. New: **`tax_rate`** —
  active percentage taxes of the company, for the direction of the document
  (sale/purchase, `applies_to` sale|purchase|both), valid on the document date;
  exactly one must match.
- **Named refusals** (message starts with the name):
  `unknown_company` / `unknown_document` (`P0002`), `not_allowed` (`42501`),
  `document_not_draft` (`55006`), and `22023` for the line mistakes:
  `bad_lines`, `unknown_line_field`, `unknown_product`, `unknown_product_code`,
  `missing_line_name`, `missing_unit_price`, `unknown_account`,
  `unknown_account_code`, `unknown_tax`, `unknown_tax_code`, `unknown_tax_rate`,
  `ambiguous_tax` (lists the codes), `tax_rate_mismatch`.
- **Core (one path)**: `createDocument()`, `addDocumentLine()`,
  `updateDocumentLines()` now call these functions; the JS resolution
  (`resolveLineInputs`, `productsFor`, `insertLines`, `draftOf`) is deleted.
  Public signatures unchanged; output unchanged (`replayed: true` only on a
  replay). The line refusals above are re-thrown as `BooksError` so the CLI
  keeps classifying them as usage errors (exit 2), as before.
- **Docs**: decision 0083 *A document is created in one call*; section
  *Issuing invoices from another application* in `docs/machine-access.md`
  (capabilities a key needs, curl for `create_document`, `post_document`,
  `share_document`, table of refusals); a pointer in `docs/agents.md`;
  CHANGELOG entry.

## Files

- `supabase/migrations/20261020181633_a_document_is_created_in_one_call.sql` (new)
- `packages/core/src/books/documents.ts`
- `tests/create_document.test.ts` (new, 9 tests: totals, client_ref replay,
  tax by rate, ambiguous rate, unknown rate/code, mismatch, unknown field,
  unknown company P0002, viewer 42501, machine key create + replay, key without
  `documents.write` 42501)
- `tests/mcp/guards.test.ts` (a viewer is now refused by the named
  `not_allowed` of the function rather than by the RLS message)
- `tests/client_preset.test.ts` (the two new volatile functions classified as
  refused for the client preset)
- `tests/shared_instance.test.ts` (`add_document_lines` registered among the
  functions that read ids inside JSON; probes account_id/product_id/tax_id)
- `docs/decisions/0083-a-document-is-created-in-one-call.md`, `docs/decisions/README.md`,
  `docs/machine-access.md`, `docs/agents.md`, `CHANGELOG.md`
- Generated: `docs/schema.md`, `packages/cli/assets/expected-objects.json`

## Tests run

- Full suite once (`npx vitest run`, local PGlite): 259/260 files passed,
  1 failure in `tests/shared_instance.test.ts` — it detected that an
  `account_id`/`tax_id` of another company inside the lines JSON was not
  answered as an id nobody holds. Corrected (explicit company checks,
  `unknown_account` / `unknown_tax`) and the function registered in the test.
- After the fix, targeted run: `shared_instance`, `create_document`, `grants`,
  `schema`, `client_preset`, `cli/status-doctor`, `cli/migrations`,
  `cli/catalogue`, all of `tests/mcp`, `cli/books`, `decision_records`:
  **37 files, 670 tests, all passed**. The full suite was not run a second time
  (one-run rule); CI runs it.
- `tsc --noEmit` clean; `check:no-private-data`, `check:rounding`,
  `check:no-country-literals`, `check:no-conflict-markers`, `check:no-bare-eu`,
  `check:no-competitor-names` all pass.
- Not run: the PostgREST route against a real Supabase project (no production
  writes allowed). The functions are plain RPCs with named parameters; the
  only HTTP-specific claim in the docs is the header pair already documented.

## Open questions

1. **Header fields.** `create_document()` takes exactly the fields the core
   took (dates, number, supplier reference, currency, journal, payment
   reference, client_ref). An application issuing e-invoices will often need
   `buyer_reference` (BT-10), `order_reference`, `note`, `payment_terms`,
   delivery fields. Today it PATCHes the draft before posting. Add them as
   optional parameters? (Recommended: yes, as a follow-up — additive.)
2. **The contact.** The caller must hold a `contact_id`. Another application
   will typically want to find-or-create the customer by its own reference
   first (`contacts.client_ref` exists; a key can insert a contact over
   PostgREST with `contacts.write`). A `p_contact` object in
   `create_document()` was left out to keep one responsibility per call.
3. **Amounts in the answer** are `numeric`, which PostgREST serialises as JSON
   numbers. The core reads the document again and keeps its decimal strings;
   an HTTP caller gets numbers. Switch the OUT columns to `text` for
   "decimal strings both ways"?
4. **`tax_rate` and the MCP tool.** `tax_rate` is accepted by the database
   (and passes through `LineArgs` if a caller sends it), but it is not added
   to the MCP tool schema: AGENTS.md tells agents to name taxes by code.

## Next: send_einvoice

Issuing an e-invoice for a key holder cannot be a SQL function today: the
UBL/CII file is written by the JS format bricks (`packages/core/src/einvoicing/issue.ts`
→ `issueEinvoice()`), and the database only records it
(`einvoicing.record_issue(document, profile, text, checksum, …)`,
`einvoicing.record_transmission…`). A key holder over HTTP would have to build
the XML itself. What is needed is a server-side endpoint, not a migration:

- `POST /einvoice/issue { document_id, send?: boolean }` on the hosted HTTP
  surface (the MCP HTTP server `packages/mcp/src/http.ts` already acts as a
  caller with a key), authenticated by `apikey` + `X-Ekwo-Api-Key`, which runs
  `issueEinvoice(backend, …)` with a backend acting through that key, so the
  checks stay `has_capability()` and the records stay `einvoicing.record_*`.
- Capabilities it would need on the key: those `einvoicing.record_issue()`
  and `record_transmission()` ask (to be read from
  `modules/einvoicing/supabase/migrations/20261018015212_einvoicing_fiscalisation.sql`),
  plus `documents.read`.
- The transport (Peppol access point) is an operated service not offered yet
  (`docs/cloud-services.md`), so `send: true` stays out until it is.
