# An issued line that names no product is given its product once

> Status: accepted

## Context

A posted document is frozen with its lines
([0015](0015-a-posted-document-is-frozen.md)): no column of an issued line
moves, `product_id` included, and most of the time it should — the product of
an invoice is part of what was issued.

A connector breaks the assumption that every line was written knowing what
it sold. It brings the sales of another system in as posted invoices whose
lines name no product, and learns later, from a second export or a second
call, which product each line was for. `product_report()` reads the product
of a line to say what each offer brought in and cost
([0044](0044-a-product-is-a-catalogue-entry-in-the-core.md)); a line that
names none is never counted, and with the column frozen the only correction
left — crediting the invoice and issuing it again — rewrites a document to
add a fact it never contradicted.

The product of a line moves no entry, no total and no tax. Posting reads the
account, the tax and the amounts of the line, which were resolved when it was
written; the product only said where they came from. It is a name on the
line, as the contact of a ledger line is, and
[0070](0070-a-line-that-names-nobody-is-named-once.md) settled how such a name
is given after posting.

## Decision

**The product of an issued product line that names none may be named once,
from nothing to a product of the same company, through
`set_line_product()`, while the financial year of its document is open.** The
document is posted, the line is a product line — a section or a note names
nothing — and its `product_id` is null. A line that names a product keeps it:
changing what was issued is a correction, and a correction is a credit note.
A draft needs no function: its lines are the caller's until it is posted, and
the function says so.

**A closed financial year is refused, by name; a locked period of an open
year is not.** A management axis is reclassified while the books of its year
are open, as accounting software commonly has it, and the closing of a year
is what says they are no longer: `product_report()` of a closed year must not
change after its closing. The year of a line is the year its document is
booked in — the year its accounting date (`coalesce(accounting_date,
document_date)`, the date of its entry) falls in, the date the split of its
ledger lines is judged by. Such a naming is refused `fiscal_year_closed`, in
the sentence `assert_period_open()` already says it with, and the sentence
names the way: reopening the year with `reopen_fiscal_year()`, which an
ordinary close allows and a final close does not. A lock date is not a
closing: it protects amounts and declarations, and naming a product moves
none, so a line booked on or before the lock date of an open year is still
named. The rule sits in the guard as well as in the function, as the other
conditions of the naming do.

**Nothing else of the line moves, and nothing of its document or its entry.**
The guard of an issued line (`document_lines_guard_posted`) lets exactly
`product_id` through, from null to a value, on exactly the line the function
named, under a setting local to the transaction, and for a caller who holds
`documents.write`, the capability that writes a line — the pattern of every
controlled exemption of this schema, because any session may raise a setting.
The triggers that react to a product — its attributes merged into the line's,
its default analytic value added as a split, the account and the amounts
derived again — stand aside on that line, by the same setting: the line keeps
the attributes, the split, the account and the amounts it was issued with. The
function compares the line before and after its update and refuses any other
column that moved, so a trigger added later cannot widen the naming.

**The act is in the trail.** The guard that lets it through writes it,
`line_product_named`, with the line, the product and who did it.

**A connector names many lines in one call, each answered on its own.**
`set_line_products(lines, products)` calls `set_line_product()` for each pair,
in a subtransaction of its own, and answers one row per pair: named, or
refused with the sentence the single function gave — a pair in a closed year
with `fiscal_year_closed`, on its own row. It adds no rule. An error that is
not one of those refusals stops the call.

## Consequences

- `product_report()` counts the sales a connector brought in once their
  products are named, and stays the one reader of what each product brought
  in and cost.
- Naming does not touch an amount, an account, a tax or a period: it is
  allowed in a locked period of an open year, as naming the contact of a
  ledger line is. The report of a past period of an open year may then count
  a product it did not count before; the report of a closed year does not
  change after its closing.
- A connector that learns the products of a year already closed asks for the
  year to be reopened, names them, and the year is closed again. A year under
  a final close keeps its lines as they were closed.
- The default analytic value of a product is not applied to an issued line.
  The split of the ledger line is corrected on the ledger line, in an open
  period ([0076](0076-an-analytic-value-is-entered-on-the-line.md)).
- A wrong naming is not edited. The document is credited and issued again, as
  for any issued line.
- The same pairs sent twice name what was left: a line already named answers
  `line_has_product`.

## See also

- `supabase/migrations/20261204124528_an_issued_line_names_its_product_once.sql`
- `supabase/migrations/20261204141715_an_issued_line_is_not_named_in_a_closed_year.sql`
- `tests/line_product.test.ts`, `tests/mcp/line_products.test.ts`
- [0015](0015-a-posted-document-is-frozen.md) — A posted document is frozen
- [0044](0044-a-product-is-a-catalogue-entry-in-the-core.md) — A product is a catalogue entry in the core, not stock
- [0070](0070-a-line-that-names-nobody-is-named-once.md) — A third-party line that names nobody is named once
- [0031](0031-opening-and-closing-are-parameters.md) — Opening and closing are parameters, not code
