/**
 * SUENLACE.DAT of a period — the input link file an accounting application
 * imports through its *enlace contable* — so that a firm keeps its own
 * production software while the books are kept here. The lines are the ones
 * `fec_lines()` returns, every entry of the period on the accounts of the
 * books, and `@ekwo-ai/suenlace` writes them.
 *
 * A posted invoice is written as an invoice, so that the receiving
 * application fills its VAT books: its head, a record `1` (`2` for a credit
 * note), and a record `9` per sales or purchases account and tax, read from
 * the entry itself — the base lines and the tax lines the posting wrote. Its
 * entry then leaves the plain records `0`. An invoice whose entry the file
 * cannot carry as an invoice without guessing stays a plain entry, and
 * `invoices_as_entries` says which and why: the books are whole either way.
 *
 * Two values belong to the receiving application, never to these books: the
 * number of the company there, and how many digits its accounts have. Both
 * are asked for; neither is guessed.
 */

import { type FecQueryRow } from '@ekwo-ai/fec';
import {
  SUENLACE_CURRENCY,
  SuenlaceError,
  writeSuenlace,
  type SuenlaceInvoice,
  type SuenlaceInvoiceKind,
  type SuenlaceInvoiceLine,
  type SuenlaceLine,
  type SuenlaceViolation,
} from '@ekwo-ai/suenlace';
import { BooksError, type Backend, type Filter, type Row } from './backend.js';
import { type PeriodArgs } from './reports.js';
import { onlyVisible as only } from './shared.js';

export interface GenerateSuenlaceArgs extends PeriodArgs {
  /** The number of the company in the receiving application, 1 to 99999. */
  company_code: number;
  /** How many digits an account has there, 6 to 12; a shorter code is completed with zeros on the right. */
  account_digits?: number | undefined;
}

/** A posted invoice of the period written as a plain entry, and why. */
export interface SuenlaceInvoiceAsEntry {
  document: string;
  /** The number of its entry, whose lines are the records `0` it is written as. */
  entry: string;
  reason: string;
}

export interface SuenlaceExport {
  period: { from: string; to: string };
  /** How many lines of entries the file holds, plain or as invoices. */
  lines: number;
  /** How many posted invoices and credit notes are written as invoices, with their VAT. */
  invoices: number;
  /** Posted invoices and credit notes written as plain entries instead, each with its reason. */
  invoices_as_entries: SuenlaceInvoiceAsEntry[];
  /** What the receiving application would refuse or misread; empty when the file is clean. */
  violations: SuenlaceViolation[];
  /** The name the receiving application looks for. */
  filename: string;
  file: string;
}

/** A `fec_lines()` row as a line of the file: the account, its name, the entry. */
function toLine(row: FecQueryRow): SuenlaceLine {
  return {
    entry: row.ecriture_num,
    date: row.ecriture_date,
    account: row.compte_num,
    accountName: row.compte_lib,
    document: row.piece_ref,
    description: row.ecriture_lib,
    debit: row.debit,
    credit: row.credit,
  };
}

/**
 * The sub-type of a record `9`, position 100, from the treatment of the tax
 * of the line. The codes are the ones « Enlace contable de entrada.
 * Descripción de registros » lists for each kind of invoice; a treatment is
 * here only where its code says the same thing in so many words:
 *
 * - a sale — `01` operaciones interiores sujetas a IVA, `02` operaciones
 *   exentas sin derecho a deducción, `03` entregas intracomunitarias, `04`
 *   entregas intracomunitarias, operaciones triangulares, `06`
 *   exportaciones, `08` inversión del sujeto pasivo con derecho a deducción;
 * - a purchase — `01` operaciones interiores, IVA deducible, `06`
 *   importaciones.
 *
 * Not here, so written as a plain entry: a service to another Member State
 * and an operation not subject by the rules of place (`08`, or `07` in the
 * older edition of the document — the treatment does not say which), the
 * self-charged VAT of a purchase (the document does not say how the total of
 * such an invoice reads), an exempt purchase, and a tax that is not a VAT.
 */
const SUBTYPE: Readonly<Record<SuenlaceInvoiceKind, Readonly<Record<string, string>>>> = {
  sale: {
    domestic: '01',
    exempt: '02',
    intracom_goods: '03',
    intracom_triangular: '04',
    export: '06',
    domestic_reverse_charge: '08',
  },
  purchase: {
    domestic: '01',
    import: '06',
  },
  investment: {},
};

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

/** A ledger amount as cents. The company keeps its books in euros, two decimals. */
function cents(value: unknown): bigint {
  const match = /^(-)?(\d+)(?:\.(\d*))?$/.exec(String(value ?? '0').trim());
  if (match === null) throw new BooksError(`suenlace_refused: ${String(value)} is not an amount`);
  const fraction = (match[3] ?? '').padEnd(2, '0');
  if (/[1-9]/.test(fraction.slice(2))) throw new BooksError(`suenlace_refused: ${String(value)} is finer than the cent`);
  const magnitude = BigInt(match[2] as string) * 100n + BigInt(fraction.slice(0, 2));
  return match[1] === '-' ? -magnitude : magnitude;
}

/** `n / d` to the nearest whole number, half away from zero. */
function rounded(n: bigint, d: bigint): bigint {
  const [num, den] = d < 0n ? [-n, -d] : [n, d];
  return (2n * num + (num >= 0n ? den : -den)) / (2n * den);
}

function decimal(value: bigint): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(3, '0');
  return `${negative ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

interface Ledger {
  entries: Map<string, Row>;
  documents: Map<string, Row>;
  lines: Map<string, Row[]>;
  accounts: Map<string, Row>;
  taxes: Map<string, Row>;
  contacts: Map<string, Row>;
  corrected: Map<string, Row>;
}

/** The posted invoices and credit notes of the period, with all their entries need. */
async function readLedger(backend: Backend, args: GenerateSuenlaceArgs): Promise<Ledger> {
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
function documentNumber(doc: Row, purchase: boolean): string {
  const own = doc['number'] === null ? null : String(doc['number']);
  const theirs = doc['supplier_reference'] === null ? null : String(doc['supplier_reference']);
  return (purchase ? (theirs ?? own) : (own ?? theirs)) ?? '';
}

/**
 * The invoice an entry records, or the reason it stays a plain entry. The
 * total is the counterpart — the customer or supplier; each record `9` is a
 * base on one account under one tax, the tax of that tax spread over its
 * bases in proportion when there are several, the last one taking the cent
 * left over.
 */
function readInvoice(entry: Row, ledger: Ledger): SuenlaceInvoice | string {
  const doc = ledger.documents.get(String(entry['document_id'])) as Row;
  if (doc['state'] !== 'posted') return `the document is ${String(doc['state'])}`;
  const type = String(doc['doc_type']);
  const purchase = type.startsWith('purchase_');
  const credit = type.endsWith('_credit_note');
  const kind: SuenlaceInvoiceKind = purchase ? 'purchase' : 'sale';
  // The side a base sits on in this document: a sale credits it, a purchase
  // debits it, and a credit note — a record 2, positive when it lowers the
  // invoice — the other way round.
  const baseOnDebit = purchase !== credit;
  const towards = (line: Row): bigint => {
    const net = cents(line['debit']) - cents(line['credit']);
    return baseOnDebit ? net : -net;
  };

  const lines = ledger.lines.get(String(entry['id'])) ?? [];
  const counterparts = lines.filter((l) => l['tax_id'] === null && l['posting_type'] === null);
  // A tax at a rate of zero may post no base line of its own (an exempt
  // supply): the line still names it, and is its base.
  const zeroRated = (l: Row): boolean =>
    l['posting_type'] === null && l['tax_id'] !== null && l['tax_line'] === false &&
    ledger.taxes.get(String(l['tax_id']))?.['amount_type'] === 'percent' &&
    Number(ledger.taxes.get(String(l['tax_id']))?.['amount']) === 0;
  const bases = lines.filter((l) => l['posting_type'] === 'base' || zeroRated(l));
  const taxLines = lines.filter((l) => l['posting_type'] === 'tax');
  if (counterparts.length + bases.length + taxLines.length !== lines.length) {
    return 'a line is neither the counterpart, a base nor a tax (a non-deductible share or a line without its posting)';
  }
  if (bases.length === 0) return 'the entry has no base line';
  const counterpartAccounts = new Set(counterparts.map((l) => String(l['account_id'])));
  if (counterpartAccounts.size !== 1) return 'the counterpart is not on one account';
  const total = -counterparts.reduce((sum, l) => sum + towards(l), 0n);

  const account = ledger.accounts.get([...counterpartAccounts][0] as string);
  const contact = ledger.contacts.get(String(doc['contact_id']));
  if (account === undefined) return 'the counterpart account is not readable';

  const groups = new Map<string, { account: Row; tax: Row; base: bigint; vat: bigint }>();
  const byTax = new Map<string, bigint>();
  for (const line of bases) {
    const tax = ledger.taxes.get(String(line['tax_id']));
    const lineAccount = ledger.accounts.get(String(line['account_id']));
    if (tax === undefined || lineAccount === undefined) return 'a base names a tax or an account that is not readable';
    if (tax['tax_kind'] !== 'vat' || tax['amount_type'] !== 'percent') return `${String(tax['code'])} is not a VAT at a rate`;
    if (SUBTYPE[kind][String(tax['treatment'])] === undefined) {
      return `${String(tax['code'])} (${String(tax['treatment'])}) has no sub-type the file names beyond doubt for a ${kind}`;
    }
    const key = `${String(line['tax_id'])} ${String(line['account_id'])}`;
    const group = groups.get(key) ?? { account: lineAccount, tax, base: 0n, vat: 0n };
    group.base += towards(line);
    groups.set(key, group);
    byTax.set(String(line['tax_id']), (byTax.get(String(line['tax_id'])) ?? 0n) + towards(line));
  }
  const vatByTax = new Map<string, bigint>();
  for (const line of taxLines) {
    if (!byTax.has(String(line['tax_id']))) return 'a tax line has no base under the same tax';
    vatByTax.set(String(line['tax_id']), (vatByTax.get(String(line['tax_id'])) ?? 0n) + towards(line));
  }
  for (const [taxId, vat] of vatByTax) {
    const shares = [...groups.values()].filter((g) => String(g.tax['id']) === taxId);
    const base = byTax.get(taxId) as bigint;
    if (base === 0n) return 'a tax is charged on bases that come to zero';
    let left = vat;
    shares.forEach((g, i) => {
      // Half away from zero, the last share taking what is left.
      const share = i === shares.length - 1 ? left : rounded(vat * g.base, base);
      g.vat = share;
      left -= share;
    });
  }

  const written: SuenlaceInvoiceLine[] = [];
  for (const g of groups.values()) {
    if (g.base !== 0n && g.vat !== 0n && g.base > 0n !== g.vat > 0n) return 'a base and its tax are on opposite sides';
    const allowance = g.base < 0n || (g.base === 0n && g.vat < 0n);
    const abs = (v: bigint): bigint => (allowance ? -v : v);
    written.push({
      account: String(g.account['code']),
      accountName: String(g.account['name']),
      ...(allowance ? { side: 'allowance' as const } : {}),
      subtype: SUBTYPE[kind][String(g.tax['treatment'])] as string,
      base: decimal(abs(g.base)),
      vatRate: String(g.tax['amount']),
      vat: decimal(abs(g.vat)),
    });
  }

  let corrects: SuenlaceInvoice['corrects'] = null;
  if (credit) {
    const original = ledger.corrected.get(String(doc['reversed_document_id']));
    if (original === undefined) return 'the credit note names no invoice it corrects';
    corrects = { document: documentNumber(original, purchase), date: String(original['document_date']) };
  }
  const number = documentNumber(doc, purchase);
  const documentDate = String(doc['document_date']);
  return {
    date: String(entry['entry_date']),
    kind,
    account: String(account['code']),
    accountName: String(account['name']),
    document: number,
    description: entry['description'] === null ? number : String(entry['description']),
    total: decimal(total),
    // One account holds every customer, or every supplier: the record names
    // the party, which the receiving application keeps on the invoice.
    ...(contact !== undefined && typeof contact['tax_number'] === 'string' && contact['tax_number'] !== ''
      ? {
          taxNumber: contact['tax_number'],
          partyName: String(contact['name']),
          postalCode: typeof contact['postal_code'] === 'string' ? contact['postal_code'] : null,
        }
      : {}),
    ...(documentDate !== String(entry['entry_date']) ? { invoiceDate: documentDate } : {}),
    corrects,
    lines: written,
  };
}

/**
 * The file, how many lines it holds and what the receiving application would
 * refuse. A company that keeps its books in another currency than the one the
 * file carries is refused by name, as is a company code or a number of digits
 * the file cannot hold.
 */
export async function generateSuenlace(backend: Backend, args: GenerateSuenlaceArgs): Promise<SuenlaceExport> {
  const company = only(
    await backend.select<Row>({
      table: 'companies',
      columns: ['id', 'currency_code'],
      where: [{ column: 'id', op: 'eq', value: args.company_id }],
    }),
    `company ${args.company_id}`,
  );
  const currency = String(company['currency_code']);
  if (currency !== SUENLACE_CURRENCY) {
    throw new BooksError(
      `suenlace_currency: the file carries amounts in ${SUENLACE_CURRENCY}, and this company keeps its books in ${currency}`,
    );
  }

  const rows = await backend.rpc<FecQueryRow>('fec_lines', {
    p_company_id: args.company_id,
    p_from: args.from,
    p_to: args.to,
  });
  const ledger = await readLedger(backend, args);
  const invoices: SuenlaceInvoice[] = [];
  const asEntries: SuenlaceInvoiceAsEntry[] = [];
  const asInvoice = new Set<string>();
  for (const entry of ledger.entries.values()) {
    const read = readInvoice(entry, ledger);
    if (typeof read === 'string') {
      const doc = ledger.documents.get(String(entry['document_id'])) as Row;
      asEntries.push({
        document: documentNumber(doc, String(doc['doc_type']).startsWith('purchase_')),
        entry: String(entry['number']),
        reason: read,
      });
    } else {
      invoices.push(read);
      asInvoice.add(String(entry['number']));
    }
  }
  invoices.sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.document.localeCompare(b.document));

  try {
    const written = writeSuenlace(
      rows.filter((r) => !asInvoice.has(r.ecriture_num)).map(toLine),
      {
        companyCode: args.company_code,
        currency,
        ...(args.account_digits === undefined ? {} : { accountDigits: args.account_digits }),
        invoices,
      },
    );
    return {
      period: { from: args.from, to: args.to },
      lines: rows.length,
      invoices: invoices.length,
      invoices_as_entries: asEntries,
      violations: written.violations,
      filename: written.fileName,
      file: written.content,
    };
  } catch (error) {
    if (error instanceof SuenlaceError) throw new BooksError(`suenlace_refused: ${error.message}`);
    throw error;
  }
}
