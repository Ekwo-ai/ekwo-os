# `docs/firms.md` — an accounting firm and its clients

You keep **several companies that are not all yours**: an accounting firm, a
fiduciary, a bookkeeper with thirty customers, a group that keeps the books of
its three subsidiaries. Ekwo serves you out of the box. This page shows what
you get, where each piece lives, and what comes next.

A firm works with the same schema as every other installation: one
installation, one row per client company, and rights per person. You need no
special plan, no `tenant_id` and no `firms` table.

---

## The model in four sentences

1. **One installation belongs to one customer** — here, the firm. `instance` is
   that fact, in one row. (An operator may also share one installation between
   unrelated people, each with companies of their own and blind to the others:
   `share_instance()`. A firm does not need it.)
2. **Every client of the firm is a `companies` row** inside it, with its own
   chart, its own journals, its own locks and its own country pack. Forty
   clients in six countries is forty rows and six packs.
3. **A person has a role per company**, in `company_members`. A collaborator of
   the firm is `accountant` on the companies they keep; the person who runs a
   client company is `client` on that one and sees only that one — row level
   security answers them as if the installation held one company.
4. **The firm is the people who hold rights on several companies.** The word
   for what they keep is defined below.

## What "portfolio" means here

> **Portfolio** — the set of companies a caller may read, worked out at the
> moment of the call. For a collaborator of an accounting firm it is the
> clients they keep: the firm's *client portfolio*, in the sense the profession
> uses the word (*portefeuille de clients*, *klantenportefeuille*,
> *Mandantenstamm*). The word is about clients, and only clients.

The word appears in four functions, and means the same thing in all of them:

| Function | The question a firm asks on Monday morning |
|---|---|
| `portfolio_upcoming_filings(from, to)` | Across all my clients, which returns fall due between these two dates — and which have I not started? |
| `portfolio_filings_touched_since(from, to)` | Across all my clients, which returns that already went have had their period written to since? |
| `portfolio_overview(on)` | Across all my clients, who is paying late, and whom are they late to pay? |
| `portfolio_lines(from, to, on, company_ids)` | Across all my clients, one line each for my cockpit: what falls due, what waits to be posted or matched, and the figures of the year |

Each is the per-company reading (`upcoming_filings()`,
`filings_touched_since()`, `aged_balance()`) asked of every company of the
portfolio, with the company named on each row. `portfolio_overview()` is one
row per company: what customers owe it and what it owes its suppliers, the
part past its due date and the part more than ninety days past it, and how
many parties are late on each side, in the company's currency — rows in
different currencies are never added together. See [`filing.md`](filing.md#several-companies-at-once)
for the columns.

`portfolio_lines()` is the line a cockpit draws per company, in one call
instead of seven readings: the filings of the window, when the books were last
written to and last changed, the drafts and the bank lines still to match —
counted by the database — and `financial_analysis()` over the financial year
holding the day. Its portfolio is that of the filings, `filings.read`; a column
whose own capability the caller lacks on a company is null, never zero. Its
fourth argument narrows the answer to some companies, so that a large
installation is read in slices. See [`filing.md`](filing.md#one-line-per-company)
for the columns.

**Your portfolio keeps itself up to date.** It is "the companies on which the
caller holds the capability the reading needs", computed at each call:
`filings.read` for the declarations, `entries.read` for what is open in the
ledger. So it always matches the rights:

| Who calls | Their portfolio |
|---|---|
| A collaborator who is `accountant` on forty companies | those forty |
| A collaborator who joined last week and was given two | those two |
| The person who runs a client company (`client`) | that one company — the same function serves them |
| Somebody whose `filings.read` was revoked on a company | every company but that one |
| The administrator of the instance, member of no company | none: creating companies is not keeping their books |

The functions run as the caller (`security invoker`) and name the capability
they filter on, because a company's *row* is visible to people its
*declarations* are closed to.

**Every company of the portfolio is in every answer**, at least once. A company
with nothing due is a row that says `nothing_due`; one whose pack names no
deadline is listed without a date and says `no_deadline_rule`. You plan your
fortnight on a list that holds every client, dated or not.

## The client is a guest with narrow rights

The `client` preset is the person who runs a company whose books the firm
keeps. They **read** everything that is theirs — documents, the ledger, the
frozen declarations and the proofs of deposit — they **hand pieces over**
(`documents.deposit`: an attachment on their own company, signed by them,
insert only), and they write nothing else. Inviting one is one call:

```sql
select * from invite_member(:company, 'owner@client.example', 'client');
```

The client reads the ledger too: the books are the client's, and the firm is
the guest who keeps them. A firm that wants to show less revokes a capability
on that member; see *Who may do what* in the [README](../README.md).
`set_member_role()` moves a member to another preset, `remove_member()` takes
them off a company, and `company_members_list()` reads who is on it.

In the open core, your clients are free: never counted, licensed or charged for.

## The firm files in its own name, for all of them at once

Where the format of a country allows it, you deposit the returns of all your
clients in one file, as their representative. The Belgian periodic VAT return does: the brick
[`@ekwo-ai/ledger-formats/vat-consignment`](../packages/formats/ledger-formats/vat-consignment/README.md)
writes one `VATConsignment` holding as many declarations as it is given, under
the `Representative` who files them — each taken from the figures that company
froze, never recomputed.

Sending the file is an operated service
([`cloud-services.md`](cloud-services.md)). What comes back — the deposit
number, the acknowledgement, the administration's words — is recorded in each
client's own `tax_filing_deposits`, in the open core: a client who leaves keeps
every proof that their returns were filed.

## Two ways to arrange a firm and a client

| | A. The firm's installation | B. The client's installation |
|---|---|---|
| Who owns the installation | the firm | the client |
| The client is | a guest (`client`) | the owner; the firm's collaborator is invited as `accountant` |
| Suits | small businesses and the self-employed: the firm does everything | a company that keeps part of its own books |
| The portfolio | one call, in the firm's installation | crosses installations, so it is a control plane, which is operated, not installed |
| The client leaves | `export_company()`: their company, whole, as an archive another installation takes in | `pg_dump`, and nothing else |

Both are meant to exist. **A** is what this schema serves today.

## The client leaves with the books

In arrangement A, your client can always leave with their books. A company
leaves an installation as an archive — entries, documents, pieces, the bank,
the declarations with the figures they were frozen with and the proof each one
went, the trail — and arrives in another installation as a living company, with
its numbers, its locks and its identifiers. `ekwo company export` and
`ekwo company import` from a shell; `export_company()` and `import_company()`
underneath. The format and every check are in
[`company-archive.md`](company-archive.md).

**The client can do it themselves.** Leaving needs `company.export`, and the
`client` preset holds it as the `owner` preset does, so the right to leave
belongs to the client. The firm's
collaborators (`accountant`) do not hold it. A firm with a reason to withhold
it revokes it for that member, and the revocation is on the audit trail of the
company.

What stays in the firm's installation: who was a member, the invitations, the
machine keys and the shared links. The files the attachments point at are
listed in the manifest for somebody to copy.

## Not there yet

- **Carrying the files of the attachments** inside the archive, and
  **removing a company** once it has left.
- **The mandate as an object**: who may file for whom, with which
  administration, from when to when.
- **Groups of collaborators.** Giving somebody forty companies is forty rows of
  `company_members` today.
- **Separation of duties** between whoever prepares a return and whoever files
  it.
- **A machine key across a firm's whole portfolio.** A key belongs to the
  company it was issued on ([`machine-access.md`](machine-access.md)).
- **The portfolio across installations** (arrangement B), which is a control
  plane somebody operates ([`cloud-services.md`](cloud-services.md)).

Billing a firm's clients and tracking its time belong to the firm's own trade
and sit outside this page.
