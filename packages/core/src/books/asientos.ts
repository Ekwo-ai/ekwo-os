/**
 * The entries of a period as the text file a Spanish accounting application
 * imports under *Herramientas > Procesos > Importador de Asientos* (which one:
 * `docs/compatibility.md`), so that a firm keeps its own production software
 * while the books are kept here. The lines are the ones `fec_lines()` returns:
 * every entry of the period, on the accounts of the books.
 *
 * The format is the « Formato Estándar » of the publisher's manual of the
 * *Importador de Asientos*: ASCII text, one line per line of an entry, seventeen fields separated by `|` — entry, date `dd/mm/aa`, account,
 * description of 50 characters at most, `D` or `H`, amount, reference,
 * secondary account, account name, invoice number, VAT base, surcharge,
 * withholding type, bank, `C` / `P`, year of the invoice, receipt number.
 *
 * The invoice number and the base go on the VAT lines, from which the
 * application fills its VAT books. The file names no kind of operation: the
 * application knows it from the VAT account alone. So a posted invoice carries
 * them only where every line of its VAT is domestic and has its own tax line;
 * any other one is the same entry without them, and `invoices_as_entries` says
 * which and why: the books are whole either way. The manual does not say how
 * the base of a corrective invoice is signed, so a credit note is among those.
 *
 * Left empty: the surcharge, the withholding and what links a payment to its
 * receipts (fields 12 to 17), which depend on the records kept there.
 */

import { type FecQueryRow } from '@ekwo-ai/ledger-formats/fec';
import { BooksError, type Backend, type Row } from './backend.js';
import {
  decimal,
  documentNumber,
  ledgerCents,
  readInvoiceLedger,
  type InvoiceAsEntry,
  type InvoiceLedger,
} from './posted-invoices.js';
import { type PeriodArgs } from './reports.js';
import { onlyVisible as only } from './shared.js';

/** The fields of a line, all seventeen of them written. */
const FIELDS = 17;

/** « Definición del apunte contable, máximo 50 caracteres ». */
const DESCRIPTION_LENGTH = 50;

export interface GenerateAsientosArgs extends PeriodArgs {
  /** How many digits an account has there, 1 to 12; a shorter code is completed with zeros on the right. */
  account_digits?: number | undefined;
}

export interface AsientosViolation {
  /** The line of the file, counted from 1. */
  line: number;
  rule: 'account_digits' | 'account_collision' | 'entry_unbalanced';
  message: string;
}

export interface AsientosExport {
  period: { from: string; to: string };
  /** The currency of the amounts. The file does not name it: the company there must keep the same one. */
  currency: string;
  lines: number;
  /** How many posted invoices carry their number and their bases, for the VAT books. */
  invoices: number;
  /** Posted invoices and credit notes written as plain entries instead, each with its reason. */
  invoices_as_entries: InvoiceAsEntry[];
  /** What the receiving application would refuse or misread; empty when the file is clean. */
  violations: AsientosViolation[];
  filename: string;
  file: string;
}

interface VatLine {
  account: string;
  /** Debit less credit, as the ledger holds the line. */
  net: bigint;
  document: string;
  base: bigint;
}

const cents = (value: unknown): bigint => ledgerCents(value, 'asientos_refused');

const net = (line: { debit?: unknown; credit?: unknown }): bigint => cents(line.debit) - cents(line.credit);

/** ASCII, accents taken off, and never the separator. */
function text(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]|\|/g, ' ')
    .trim();
}

/** `2026-08-31` is `31/08/26`. */
function day(value: unknown): string {
  const match = /^\d{2}(\d{2})-(\d{2})-(\d{2})/.exec(value instanceof Date ? value.toISOString() : String(value));
  if (match === null) throw new BooksError(`asientos_refused: ${String(value)} is not a date`);
  return `${match[3]}/${match[2]}/${match[1]}`;
}

/** The VAT lines of the invoice an entry records, or the reason it stays a plain entry. */
function vatLines(entry: Row, ledger: InvoiceLedger): VatLine[] | string {
  const doc = ledger.documents.get(String(entry['document_id'])) as Row;
  const type = String(doc['doc_type']);
  if (doc['state'] !== 'posted') return `the document is ${String(doc['state'])}`;
  if (type.endsWith('_credit_note')) return 'the format does not say how the base of a credit note is signed';
  const purchase = type.startsWith('purchase_');
  const towards = (line: Row): bigint => (purchase ? net(line) : -net(line));

  const bases = new Map<string, bigint>();
  const taxes = new Map<string, Row[]>();
  for (const line of ledger.lines.get(String(entry['id'])) ?? []) {
    if (line['tax_id'] === null && line['posting_type'] === null) continue;
    const id = String(line['tax_id']);
    const tax = ledger.taxes.get(id);
    if (tax === undefined) return 'a line names a tax that is not readable';
    if (tax['tax_kind'] !== 'vat' || tax['amount_type'] !== 'percent') return `${String(tax['code'])} is not a VAT at a rate`;
    if (tax['treatment'] !== 'domestic') {
      return `${String(tax['code'])} (${String(tax['treatment'])}) is a kind of operation the file does not name`;
    }
    if (line['posting_type'] === 'tax') taxes.set(id, [...(taxes.get(id) ?? []), line]);
    else if (line['posting_type'] === 'base' || Number(tax['amount']) === 0) bases.set(id, (bases.get(id) ?? 0n) + towards(line));
    else return `${String(tax['code'])} has a share that is not deductible`;
  }
  if (bases.size === 0) return 'the entry has no base line';

  const document = text(documentNumber(doc, purchase));
  if (document === '') return 'the document has no number';
  const written: VatLine[] = [];
  for (const id of new Set([...bases.keys(), ...taxes.keys()])) {
    const code = String(ledger.taxes.get(id)?.['code']);
    const base = bases.get(id);
    const [line, ...others] = taxes.get(id) ?? [];
    if (base === undefined) return `${code} has a tax and no base`;
    if (line === undefined) return `${code} posts no tax line, the only one a base is written on`;
    if (others.length > 0) return `${code} is spread over several tax lines`;
    if (base <= 0n || towards(line) <= 0n) return `${code} has a base or a tax that is not positive`;
    const account = ledger.accounts.get(String(line['account_id']));
    if (account === undefined) return 'a tax is on an account that is not readable';
    written.push({ account: String(account['code']), net: net(line), document, base });
  }
  return written;
}

/**
 * The file, how many lines it holds and what the receiving application would
 * refuse. `account_digits` belongs to that application: asked for, never
 * guessed.
 */
export async function generateAsientos(backend: Backend, args: GenerateAsientosArgs): Promise<AsientosExport> {
  const digits = args.account_digits;
  if (digits !== undefined && (!Number.isInteger(digits) || digits < 1 || digits > 12)) {
    throw new BooksError(`asientos_refused: account_digits is 1 to 12, got ${String(digits)}`);
  }
  const company = only(
    await backend.select<Row>({
      table: 'companies',
      columns: ['id', 'currency_code'],
      where: [{ column: 'id', op: 'eq', value: args.company_id }],
    }),
    `company ${args.company_id}`,
  );
  const rows = await backend.rpc<FecQueryRow>('fec_lines', {
    p_company_id: args.company_id,
    p_from: args.from,
    p_to: args.to,
  });

  const ledger = await readInvoiceLedger(backend, args);
  const asEntries: InvoiceAsEntry[] = [];
  const vat = new Map<string, VatLine[]>();
  for (const entry of ledger.entries.values()) {
    const read = vatLines(entry, ledger);
    if (typeof read === 'string') {
      const doc = ledger.documents.get(String(entry['document_id'])) as Row;
      asEntries.push({
        document: documentNumber(doc, String(doc['doc_type']).startsWith('purchase_')),
        entry: String(entry['number']),
        reason: read,
      });
    } else vat.set(String(entry['number']), read);
  }
  const invoices = vat.size;

  const violations: AsientosViolation[] = [];
  const accounts = new Map<string, string>();
  const writtenAs = new Map<string, string>();
  // Without a number of digits, the first account sets the length the others are held to.
  let expected = digits;
  const account = (given: string, line: number): string => {
    const known = accounts.get(given);
    if (known !== undefined) return known;
    const written = digits !== undefined && /^\d+$/.test(given) ? given.padEnd(digits, '0') : text(given);
    expected ??= written.length;
    if (!/^\d+$/.test(written) || written.length !== expected) {
      violations.push({
        line,
        rule: 'account_digits',
        message: `account ${given} is not ${expected} digits${digits === undefined ? ', as the first account of the file is' : ''}`,
      });
    }
    const before = writtenAs.get(written);
    if (before === undefined) writtenAs.set(written, given);
    else violations.push({ line, rule: 'account_collision', message: `accounts ${before} and ${given} are both written ${written}` });
    accounts.set(given, written);
    return written;
  };

  let file = '';
  let number = 0;
  let balance = 0n;
  rows.forEach((row, i) => {
    const first = rows[i - 1]?.ecriture_num !== row.ecriture_num;
    if (first) {
      number += 1;
      balance = 0n;
    }
    const amount = net(row);
    balance += amount;

    const fields = Array.from({ length: FIELDS }, () => '');
    // The application gives its own number; ours is the reference.
    fields[0] = String(number);
    fields[1] = day(row.ecriture_date);
    fields[2] = account(row.compte_num, i + 1);
    fields[3] = text(row.ecriture_lib).slice(0, DESCRIPTION_LENGTH).trimEnd();
    fields[4] = amount < 0n ? 'H' : 'D';
    fields[5] = decimal(amount < 0n ? -amount : amount);
    fields[6] = text(row.ecriture_num);
    fields[8] = text(row.compte_lib);
    const pending = vat.get(row.ecriture_num) ?? [];
    const at = pending.findIndex((v) => v.account === row.compte_num && v.net === amount);
    if (at >= 0) {
      const [line] = pending.splice(at, 1) as [VatLine];
      fields[9] = line.document;
      fields[10] = decimal(line.base);
    }
    file += `${fields.join('|')}\r\n`;

    if (rows[i + 1]?.ecriture_num !== row.ecriture_num && balance !== 0n) {
      violations.push({ line: i + 1, rule: 'entry_unbalanced', message: `entry ${row.ecriture_num} is off by ${decimal(balance)}` });
    }
  });
  // A VAT line fec_lines() does not return would be a base lost without a word.
  for (const [entry, left] of vat) {
    if (left.length > 0) throw new BooksError(`asientos_refused: entry ${entry} has a VAT line that is not among the lines of the period`);
  }

  return {
    period: { from: args.from, to: args.to },
    currency: String(company['currency_code']),
    lines: rows.length,
    invoices,
    invoices_as_entries: asEntries,
    violations,
    filename: `asientos-${args.from}-${args.to}.txt`,
    file,
  };
}
