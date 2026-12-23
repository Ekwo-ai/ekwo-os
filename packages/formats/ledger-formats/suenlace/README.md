# @ekwo-ai/ledger-formats/suenlace

The **SUENLACE.DAT** input link file, written in TypeScript: journal entries,
invoices with their VAT and accounts as the fixed-width records an accounting application reads
through its *enlace contable de entrada*. Zero dependencies, MIT.

It is the file a3ASESOR | eco | con imports under *Utilidades > Importar/Exportar
> Enlace Contable*, so that a firm keeps its own production software while the
books are kept elsewhere.

## The format

Read from the publisher's description, « Enlace contable de entrada.
Descripción de registros » (Wolters Kluwer, a3responde): a sequential file of
records of **256 bytes** — 254 characters, then a carriage return and a line
feed. Position 15 says what a record is. This package writes five kinds:

| Record | What it carries | Fields written |
|---|---|---|
| `C` | An account created or updated | date (the financial year it goes in), account, name, *update the opening balance* `N`, tax number, e-mail |
| `0` | A line of an entry without VAT | date, account, account name, side `D` / `H`, document, `I` / `M` / `U`, description, amount |
| `1`, `2` | The head of an invoice, or of a corrective invoice: it opens the entry | date, customer or supplier account and name, kind `1` sale / `2` purchase / `3` investment goods, invoice number, `I`, description, total, the tax number, name and postal code of the other party when they are not its account's, date of the operation, date of the invoice |
| `9` | A line of the invoice, which fills the VAT books | date, sales or purchases account and name, `C` charge / `A` allowance, invoice number, `M` / `U`, description, sub-type, base, VAT rate and amount, surcharge rate and amount, withholding rate and amount, return, subject to VAT `S` / `N`, cash basis, the accounts of the VAT, the surcharge and the withholding |
| `4` | The invoice a corrective invoice corrects | its date and its number |

Every record starts with `4` and the company code on five digits, and ends with
`E` (amounts in euros) and `N` at positions 253 and 254. An amount is a sign,
ten digits, a point and two decimals: `+0000001000.00`. Positions the document
reserves are spaces.

An entry is the run of consecutive lines sharing one `entry`: its first line is
marked `I`, its last `U`, the lines between `M`.

An invoice is one entry of its own: its head opens it with `I`, its lines
follow as `M`, the last one `U`, and the application posts the VAT from the
rates and amounts of each line. A rate is written `xx.xx` — `21.00`, `05.20`.
The record `4` of a corrective invoice is written right after its entry, the
place the document gives a comment on an entry (record `3`).

## Use

```ts
import { writeSuenlace } from '@ekwo-ai/ledger-formats/suenlace';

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
server. It writes each posted invoice and credit note as an invoice, read from
its own entry — the counterpart is the total, each base on an account under a
tax is a record `9`, the tax of a rate spread over its bases to the cent — and
takes the sub-type from the treatment of the tax where the document's code
says the same thing in so many words; any other invoice stays its plain entry,
and `invoices_as_entries` says why. A purchase is written as kind `2`: the
books do not tell investment goods (`3`) apart, which the firm sets in the
receiving application.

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
  date of the first line, or of the first invoice.
- `invoices` — invoices with VAT, written after the entries.

### Invoices with VAT

```ts
writeSuenlace([], {
  companyCode: 1,
  currency: 'EUR',
  invoices: [
    {
      date: '2026-02-01',
      kind: 'sale',
      account: '43000001',
      accountName: 'Example customer',
      document: 'F-0001',
      description: 'Invoice F-0001',
      total: '1210.00',
      lines: [
        { account: '70000000', accountName: 'Sales', subtype: '01', base: '1000.00', vatRate: '21', vat: '210.00' },
      ],
    },
  ],
});
```

The **number** of an invoice holds ten characters: a longer one keeps its
last ten, where the sequence that tells two invoices apart is, and two
invoices of one kind that come out the same are reported.

The **sub-type** of a line (`01` to `09`, position 100) and the **return** it
goes to (`form`, position 173) are the codes the document lists. Which one an
operation is belongs to the tax rules of the country, so the caller gives it;
`SUENLACE_SUBTYPES` lists the ones each kind of invoice accepts.

A **corrective invoice** names the invoice it corrects in `corrects`: its head
is a record `2`, the date of the corrected invoice is its date of operation,
and a record `4` carries that date and number. One that lowers the original
carries positive amounts, one that raises it negative ones.

A line is a **charge** by default — its base on the side an invoice of its
kind puts it — or an **allowance**, on the other side and counted against the
total. A line with VAT, surcharge or withholding is subject to VAT (`S`),
which is the default; `subjectToVat: false` writes `N`.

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
| `no_date` | An account with no date, in a file with no line and no invoice |
| `invoice_unbalanced` | An invoice whose lines — bases, VAT and surcharge, less withholding — do not come to its total |
| `invoice_no_lines` | An invoice without a line, whose entry cannot close with `U` |
| `invoice_subtype` | A sub-type the document does not list for the kind of invoice |
| `invoice_number_collision` | Two invoices of one kind whose numbers come out the same in ten characters |
| `subject_to_vat` | A line with a tax, said not subject to VAT |

A rule about an invoice carries `invoice`, the zero-based index of the invoice,
and `line: null`.

What cannot be written at all throws a `SuenlaceError`: a company code out of
range, a currency other than the euro, a date that is not `YYYY-MM-DD`, an
amount that is not a decimal, an amount past ten digits, a rate that is not 0
to 99.99, a return that is not two digits, a kind of invoice the file does not
know.

## What it does not write

- **The rest of the extension of an invoice** (record `4` beyond the corrected
  invoice: customs document, invoice key of the 340, legal representative,
  self-billed number, cash and real-estate amounts of the 347).
- **The extended format** of records of 512 bytes, which carries an invoice
  number of sixty characters for the immediate supply of VAT information.
- **Due dates, analytic distribution, comments** (records `V`, `B`, `A`, `D`,
  `3`).

Text is written in ASCII, as the document asks: accents are taken off (`ñ` is
written `n`) and any other character becomes a space; a field longer than its
width is cut.
