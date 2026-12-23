# @ekwo-ai/core

Build on the memory of your company from TypeScript. This package gives you
the row types and a typed client for the
[Ekwo OS](https://github.com/Ekwo-ai/ekwo-os) schema: ERP, CRM and Finance in
one database you own.

- **Types of the whole schema**, hand written so they stay readable: accounts,
  journals, entries and lines, documents and lines, taxes and tax postings,
  and the row shapes the report functions return.
- **The French FEC lives in [`@ekwo-ai/ledger-formats/fec`](../formats/ledger-formats/fec/)**, which is MIT
  and depends on nothing. Import it from there.
- **A thin client** over the functions that carry the accounting rules —
  `post_document`, `reconcile`, `trial_balance`, `tax_return`, `fec_lines`.
  Everything else is a table, and Supabase already exposes those as REST.
- **The functions the command line and the MCP server share** — keeping the
  books, issuing an electronic invoice, proving a filing by its hash — so a
  rule exists once.
- **Light to install.** The package has no runtime dependency of its own.
  `@supabase/supabase-js` is an optional peer; `@ekwo-ai/ledger-formats/fec` is there because `generateFec()` on the client writes
  the file it has just fetched.

## Install

```sh
npm install @ekwo-ai/core
```

## Usage

```ts
import { EkwoClient } from '@ekwo-ai/core';
import { fecFileName } from '@ekwo-ai/ledger-formats/fec';
import { createClient } from '@supabase/supabase-js';

// The project URL and its publishable key; the person signs in, and row level
// security decides what the client reads.
const supabase = createClient(url, publishableKey);
await supabase.auth.signInWithPassword({ email, password });
const ekwo = new EkwoClient(supabase);

const entry = await ekwo.postDocument(documentId);
await ekwo.reconcile(receivableLineId, bankLineId);

const balance = await ekwo.trialBalance({ companyId, from: '2026-01-01', to: '2026-12-31' });
const boxes   = await ekwo.taxReturn({ companyId, from: '2026-07-01', to: '2026-09-30' });
const aged    = await ekwo.agedBalance(companyId, '2026-09-30', 'receivable');

const fec = await ekwo.generateFec({ companyId, from: '2026-01-01', to: '2026-12-31' });
await writeFile(fecFileName('123456789', '2026-12-31'), fec, 'utf8');
```

The client finds the books in their own schema, `ekwo`, by itself — the
project serves that schema through its Data API — and every method answers
through the same functions as the command line and the MCP server: the rows it
always returned, amounts as decimal strings, and the rest of their answer on
the array (`balance.totals`, `boxes.period`). `ekwo.backend` hands any other
function of this package the same connection:
`listDocuments(ekwo.backend, { company_id: companyId })`.

Without a Supabase client, format the file yourself from the rows of
`fec_lines()`:

```ts
import { checkFec, fromQueryRow, generateFec } from '@ekwo-ai/ledger-formats/fec';

const lines = rows.map(fromQueryRow);
const violations = checkFec(lines);   // [] when the file is clean
const file = generateFec(lines, { decimalSeparator: ',', fieldSeparator: '|' });
```

## API

| Export | Description |
|---|---|
| `EkwoClient` | Wrapper over the accounting functions of the schema. |
| `initInstance`, `claimInstanceAdmin` | Record the installation and take the first administrator seat. |
| `registerInstance`, `unregisterInstance` | Opt into being reachable by Ekwo, and out again. Never required. |
| `ACCOUNT_TYPES`, `internalGroup(type)` | The eighteen account types and their balance-sheet group. |
| `isRegistered(instance)` | Whether the operator opted into registering with Ekwo. |
| `isSale`, `isCreditNote`, `isAccountable` | Document type predicates. |
| `createContact`, `createDocument`, `addDocumentLine`, `updateDocumentLines`, `postDocument`, `recordPayment`, `reconcile`, `settleFromBankStatement`, `listDocuments`, `getDocument`, … | Keeping the books, once for every surface: the functions the MCP server and the `ekwo` command line both call. Each takes a `Backend` — five operations, `select` `insert` `update` `remove` `rpc` — that the caller implements over whatever reaches the database as a user. No accounting rule is in them; the schema holds those. |
| `validateEinvoice`, `issueEinvoice`, `einvoiceStatus`, `listEinvoiceTransmissions`, `EinvoiceTransport`, `directoryTransport` | The electronic invoice of a posted sale, through the `einvoicing` module, and the contract a transport implements — `send`, `status`, `receive`, `lookup`, with no credential crossing it. The one transport that ships writes files to a folder. |
| `proveFile`, `upgradeFilingProofs`, `lookupFilingProof`, `checkProof` | The sha256 of a filed file committed to Bitcoin through the public OpenTimestamps calendars, and checked later by anybody holding the file ([`docs/filing-proofs.md`](../../docs/filing-proofs.md)). |
| `BooksError`, `isRefusalState`, `socleCode`, `isServiceRoleKey` | What an error of that layer looks like, what counts as the database refusing, and the one key no surface accepts. |
| Types | `Instance`, `InstanceAdmin`, `MemberRole`, `CompanyRole`, `Account`, `Journal`, `Entry`, `EntryLine`, `EkwoDocument`, `DocumentLine`, `Tax`, `TaxPosting`, `Contact`, `TrialBalanceRow`, `AgedBalanceRow`, `VatReturnRow`, … |

Amounts keep every digit. They come back from Postgres as strings, and the
types say so: `numeric` is carried as `Decimal = string`, so no float rounds
them on the way in.

## Licence

[AGPL-3.0-only](../../LICENSE) © Ekwo AI.
