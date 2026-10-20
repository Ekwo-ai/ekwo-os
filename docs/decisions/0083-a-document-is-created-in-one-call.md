# A document is created in one call

> Status: accepted

## Context

A draft invoice or credit note was created by the core in two inserts — the
header, then its lines — after the core had turned every code of the lines
into an id and filled in what a product offers. Posting was already one call,
`post_document()`, and sharing one more, `share_document()`.

A caller that is not the core had no such call for creating. Another
application that wants Ekwo to issue its invoices — it computes the amounts,
Ekwo numbers, books, renders and sends them — holds a machine key
([0006](0006-a-machine-key-is-a-narrow-caller.md),
[0062](0062-a-key-reaches-the-api.md)) and speaks HTTP. It would have had to
rewrite the two inserts and the resolution of the lines in its own language,
and a connection that dropped between the inserts left a draft with no line.

## Decision

**A document, header and lines, is created by one function of the schema.**
`create_document()` writes both in one transaction and answers the id, the
number, the state, the currency and the three totals the database derived.
The currency is the company's unless the caller names one.

**A line is resolved in one place.** `add_document_lines()` is where a line a
caller wrote becomes a `document_lines` row, for `create_document()` and for
the lines added to or replaced on a draft afterwards. A product named by id or
code fills in what the line is silent on; what the line says wins. The account
and the tax are named by id or by code, and an account left out is resolved by
`resolve_line_account()`, as before.

**A tax may be named by its rate, and the database does not choose.** A
caller that computed its amounts at a rate may send `tax_rate`. It is matched
among the active percentage taxes of the company that apply to the direction
of the document — a sale or a purchase — on its date. Exactly one must answer;
two or more is `ambiguous_tax`, with their codes, because several taxes share
a rate and choosing the nearest is inventing a tax rule. A rate given beside a
tax named otherwise is a check of it (`tax_rate_mismatch`).

**`client_ref` makes it idempotent.** A creation repeated under a reference
already used on the company creates nothing and answers the first document,
with `replayed` true. The unique index on `(company_id, client_ref)` decides
between two callers racing each other; the slower one is answered the
faster one's document.

**The same rules for a person and for a key.** Both functions are `security
definer`, and their first lines are the checks the policies of `documents` and
`document_lines` make: `documents.write` on the company, through
`has_capability()`, which bounds a key by its own list and by what its issuer
still holds. A company or a document the caller is not on is one that does not
exist (`unknown_company`, `unknown_document`, SQLSTATE `P0002`); a capability
missing is `not_allowed` (`42501`); a line that names nothing is a mistake of
the call (`22023`), with the name of what was wrong. What is written is
recorded against `acting_user()` ([0064](0064-a-key-writes-as-its-issuer.md)).

**The core calls them.** `createDocument()`, `addDocumentLine()` and
`updateDocumentLines()` of the core, the MCP tools and the command line built
on them send the lines as the caller wrote them and resolve nothing
themselves, so every route gives the same line from the same input.

## Consequences

- Issuing an invoice from another application is three calls over the API:
  `create_document`, `post_document`, `share_document`
  ([`machine-access.md`](../machine-access.md#issuing-invoices-from-another-application)).
- A refusal of a line that the core raised before asking the database —
  `unknown_account_code`, `unknown_product_code`, `missing_unit_price` — is now
  raised by the database, in the same words; the core still presents it as a
  mistake of the call rather than a refusal of the books.
- A draft a client left without lines, under a reference, is finished by the
  next creation under that reference rather than answered empty.
- The header takes the fields the core took. A field an electronic invoice
  needs on the header — a buyer reference, an order reference — is still set
  on the draft by an update before posting.

## See also

- `supabase/migrations/20261020181633_a_document_is_created_in_one_call.sql`
- `tests/create_document.test.ts`
- [0006 A machine key is a narrow caller](0006-a-machine-key-is-a-narrow-caller.md)
- [0008 Documents and entries are two joined layers](0008-documents-and-entries-are-two-layers.md)
- [0062 A machine key reaches the API](0062-a-key-reaches-the-api.md)
- [0064 A key writes as the person who issued it](0064-a-key-writes-as-its-issuer.md)
- [0078 A line names what was sold](0078-a-line-names-what-was-sold.md)
