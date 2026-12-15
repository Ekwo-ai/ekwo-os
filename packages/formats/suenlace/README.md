# @ekwo-ai/suenlace

The **SUENLACE.DAT** input link file, written in TypeScript: journal entries
and accounts as the fixed-width records an accounting application reads
through its *enlace contable de entrada*. Zero dependencies, MIT.

It is the file a3ASESOR | eco | con imports under *Utilidades > Importar/Exportar
> Enlace Contable*, so that a firm keeps its own production software while the
books are kept elsewhere.

## The format

Read from the publisher's description, « Enlace contable de entrada.
Descripción de registros » (Wolters Kluwer, a3responde): a sequential file of
records of **256 bytes** — 254 characters, then a carriage return and a line
feed. Position 15 says what a record is. This package writes two kinds:

| Record | What it carries | Fields written |
|---|---|---|
| `C` | An account created or updated | date (the financial year it goes in), account, name, *update the opening balance* `N`, tax number, e-mail |
| `0` | A line of an entry without VAT | date, account, account name, side `D` / `H`, document, `I` / `M` / `U`, description, amount |

Every record starts with `4` and the company code on five digits, and ends with
`E` (amounts in euros) and `N` at positions 253 and 254. An amount is a sign,
ten digits, a point and two decimals: `+0000001000.00`. Positions the document
reserves are spaces.

An entry is the run of consecutive lines sharing one `entry`: its first line is
marked `I`, its last `U`, the lines between `M`.

## Use

```ts
import { writeSuenlace } from '@ekwo-ai/suenlace';

const file = writeSuenlace(
  [
    { entry: '1', date: '2026-02-01', account: '43000001', accountName: 'Example customer', document: 'F-0001', description: 'Invoice F-0001', debit: '1210.00', credit: '0' },
    { entry: '1', date: '2026-02-01', account: '70000000', accountName: 'Sales', document: 'F-0001', description: 'Invoice F-0001', debit: '0', credit: '1000.00' },
    { entry: '1', date: '2026-02-01', account: '47700000', accountName: 'Output VAT', document: 'F-0001', description: 'Invoice F-0001', debit: '0', credit: '210.00' },
  ],
  { companyCode: 1, currency: 'EUR', accountDigits: 8 },
);

file.fileName;   // 'SUENLACE.DAT'
file.content;    // three records, each followed by \r\n
file.violations; // []
```

From Ekwo's ledger, the rows of `fec_lines(company, from, to)` give every
field: `ecriture_num` is the entry, `ecriture_date` the date, `compte_num` and
`compte_lib` the account, `piece_ref` the document, `ecriture_lib` the
description, `debit` and `credit` the amounts.
That join is `generateSuenlace()` of `@ekwo-ai/core`, which is
`ekwo export suenlace` on the command line and `generate_suenlace` in the MCP
server.

Options:

- `companyCode` — the company in the receiving application, 1 to 99999.
- `currency` — the currency of the amounts; the file carries euros only, and
  any other currency throws.
- `accountDigits` — the digits of an account in the receiving company, 6 to 12.
  A shorter code is completed with zeros on the right (`4300` becomes
  `43000000` for eight), and two codes that become one account are reported.
  Without it, codes are written as given and must already have 6 to 12 digits.
- `accounts` — accounts written as records `C` before the entries, with a tax
  number and an e-mail when they are known; the date of each defaults to the
  date of the first line.

## What it reports

What the receiving application would refuse or misread comes back in
`violations[]`, each with the zero-based index of its line, and the file is
written all the same:

| Rule | When |
|---|---|
| `account_digits` | An account that is not digits, or not 6 to 12 of them (or not `accountDigits`) |
| `account_collision` | Two codes completed into the same account |
| `entry_unbalanced` | An entry whose debits and credits differ |
| `entry_single_line` | An entry of one line, which cannot open with `I` and close with `U` |
| `entry_split` | Lines of one entry that are not consecutive |
| `both_sides` | A line with a debit and a credit; its net is written |
| `amount_scale` | An amount finer than the cent; it is rounded half away from zero |
| `no_date` | An account with no date, in a file with no line |

What cannot be written at all throws a `SuenlaceError`: a company code out of
range, a currency other than the euro, a date that is not `YYYY-MM-DD`, an
amount that is not a decimal, an amount past ten digits.

## What it does not write

- **Invoices with VAT** (records `1`, `2` and `9`), which fill the VAT books of
  the receiving application: their sub-type and their declaration are a
  country's rules, and come from its pack in a later version. An invoice
  travels here as the entry it was posted as.
- **Due dates, analytic distribution, comments** (records `V`, `B`, `A`, `D`,
  `3`, `4`).

Text is written in ASCII, as the document asks: accents are taken off (`ñ` is
written `n`) and any other character becomes a space; a field longer than its
width is cut.
