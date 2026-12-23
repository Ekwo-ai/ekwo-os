/**
 * The posted invoices and credit notes of a period with the lines of their
 * entries, as the files written for an accountant's own software read them:
 * `suenlace.ts` and `asientos.ts`. What a file can carry is each file's to say.
 */

import { BooksError, type Backend, type Filter, type Row } from './backend.js';
import { type PeriodArgs } from './reports.js';

/** A posted invoice of the period a file carries as a plain entry, and why. */
export interface InvoiceAsEntry {
  document: string;
  /** The number of its entry, whose lines the file holds as they stand. */
  entry: string;
  reason: string;
}

const INVOICE_TYPES = ['sale_invoice', 'sale_credit_note', 'purchase_invoice', 'purchase_credit_note'];

/** How many ids go in one `in` filter, so that a year of invoices never makes a request too long. */
const BATCH = 100;

async function selectIn(
  backend: Backend,
  table: string,
  columns: string[],
  column: string,
  ids: readonly string[],
  where: Filter[] = [],
): Promise<Row[]> {
  const out: Row[] = [];
  for (let i = 0; i < ids.length; i += BATCH) {
    out.push(
      ...(await backend.select<Row>({
        table,
        columns,
        where: [...where, { column, op: 'in', value: ids.slice(i, i + BATCH) as string[] }],
      })),
    );
  }
  return out;
}

/** A ledger amount as cents. `refusal` names the export that cannot carry it. */
export function ledgerCents(value: unknown, refusal: string): bigint {
  const match = /^(-)?(\d+)(?:\.(\d*))?$/.exec(String(value ?? '0').trim());
  if (match === null) throw new BooksError(`${refusal}: ${String(value)} is not an amount`);
  const fraction = (match[3] ?? '').padEnd(2, '0');
  if (/[1-9]/.test(fraction.slice(2))) throw new BooksError(`${refusal}: ${String(value)} is finer than the cent`);
  const magnitude = BigInt(match[2] as string) * 100n + BigInt(fraction.slice(0, 2));
  return match[1] === '-' ? -magnitude : magnitude;
}

/** Cents as a decimal string: `1500` is `15.00`. */
export function decimal(value: bigint): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(3, '0');
  return `${negative ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

export interface InvoiceLedger {
  entries: Map<string, Row>;
  documents: Map<string, Row>;
  lines: Map<string, Row[]>;
  accounts: Map<string, Row>;
  taxes: Map<string, Row>;
  contacts: Map<string, Row>;
  corrected: Map<string, Row>;
}

/** The posted invoices and credit notes of the period, with all their entries need. */
export async function readInvoiceLedger(backend: Backend, args: PeriodArgs): Promise<InvoiceLedger> {
  const entries = (
    await backend.select<Row>({
      table: 'entries',
      columns: ['id', 'number', 'entry_date::text', 'description', 'document_id'],
      where: [
        { column: 'company_id', op: 'eq', value: args.company_id },
        { column: 'state', op: 'eq', value: 'posted' },
        { column: 'entry_date', op: 'gte', value: args.from },
        { column: 'entry_date', op: 'lte', value: args.to },
      ],
    })
  ).filter((e) => e['document_id'] !== null && e['document_id'] !== undefined);
  const documents = (
    await selectIn(
      backend,
      'documents',
      ['id', 'doc_type', 'state', 'number', 'supplier_reference', 'document_date::text', 'contact_id', 'reversed_document_id', 'entry_id'],
      'id',
      [...new Set(entries.map((e) => String(e['document_id'])))],
      [{ column: 'doc_type', op: 'in', value: INVOICE_TYPES }],
    )
  ).filter((d) => d['entry_id'] !== null);
  // An invoice is the entry its document names; a reversal of it is a plain entry.
  const invoiceEntries = entries.filter((e) => documents.some((d) => d['id'] === e['document_id'] && d['entry_id'] === e['id']));
  const lines = await selectIn(
    backend,
    'entry_lines',
    ['entry_id', 'sequence', 'account_id', 'debit::text', 'credit::text', 'tax_id', 'tax_line', 'posting_type', 'contact_id'],
    'entry_id',
    invoiceEntries.map((e) => String(e['id'])),
  );
  const accounts = await selectIn(backend, 'accounts', ['id', 'code', 'name'], 'id', [...new Set(lines.map((l) => String(l['account_id'])))]);
  const taxes = await backend.select<Row>({
    table: 'taxes',
    columns: ['id', 'code', 'amount_type', 'amount::text', 'treatment', 'tax_kind'],
    where: [{ column: 'company_id', op: 'eq', value: args.company_id }],
  });
  const contacts = await selectIn(
    backend,
    'contacts',
    ['id', 'name', 'tax_number', 'postal_code'],
    'id',
    [...new Set(documents.map((d) => d['contact_id']).filter((c): c is string => typeof c === 'string'))],
  );
  const corrected = await selectIn(
    backend,
    'documents',
    ['id', 'number', 'supplier_reference', 'document_date::text'],
    'id',
    [...new Set(documents.map((d) => d['reversed_document_id']).filter((c): c is string => typeof c === 'string'))],
  );

  const byId = (rows: Row[]): Map<string, Row> => new Map(rows.map((r) => [String(r['id']), r]));
  const grouped = new Map<string, Row[]>();
  for (const line of lines.sort((a, b) => Number(a['sequence']) - Number(b['sequence']))) {
    const key = String(line['entry_id']);
    grouped.set(key, [...(grouped.get(key) ?? []), line]);
  }
  return {
    entries: byId(invoiceEntries),
    documents: byId(documents),
    lines: grouped,
    accounts: byId(accounts),
    taxes: byId(taxes),
    contacts: byId(contacts),
    corrected: byId(corrected),
  };
}

/** The number an invoice is known by: ours on a sale, the supplier's on a purchase. */
export function documentNumber(doc: Row, purchase: boolean): string {
  const own = doc['number'] === null ? null : String(doc['number']);
  const theirs = doc['supplier_reference'] === null ? null : String(doc['supplier_reference']);
  return (purchase ? (theirs ?? own) : (own ?? theirs)) ?? '';
}
