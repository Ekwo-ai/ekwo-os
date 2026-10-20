/**
 * Documents: drafts and their lines, and the one call that books them.
 *
 * One rule holds everywhere here: the ledger is written by the schema, never
 * by this package. `post_document` carries the accounting rules — balance,
 * numbering, period locks, the counterpart that is the difference of
 * everything else — and this file calls it. Nothing here inserts an `entries`
 * or an `entry_lines` row. A draft and its lines are written by
 * `create_document()` and `add_document_lines()`, which resolve every line the
 * same way for this package and for any other caller of the API.
 */

import { BooksError, type Backend, type Filter, type Row } from './backend.js';
import * as columns from './columns.js';
import { amountIn, moneyFields } from './format.js';
import type { DocType } from '../types.js';
import { socleCode } from '../refusal.js';
import { namesOf, only, onlyVisible } from './shared.js';

export const DOC_TYPES = [
  'sale_invoice',
  'sale_credit_note',
  'sale_quote',
  'purchase_invoice',
  'purchase_credit_note',
  'purchase_order',
] as const satisfies readonly DocType[];

export const DOCUMENT_STATES = ['draft', 'posted', 'cancelled'] as const;
export const PAYMENT_STATES = ['not_paid', 'partially_paid', 'paid', 'overpaid', 'reversed'] as const;

/** A line as a caller writes it: codes or ids, and whatever a product can fill in. */
export interface LineArgs {
  name?: string | undefined;
  description?: string | undefined;
  quantity?: string | number | undefined;
  unit_code?: string | undefined;
  unit_price?: string | number | undefined;
  discount_percent?: string | number | undefined;
  product_id?: string | undefined;
  product_code?: string | undefined;
  account_id?: string | undefined;
  account_code?: string | undefined;
  tax_id?: string | undefined;
  tax_code?: string | undefined;
  /**
   * What an electronic invoice format asks of this line that no other field
   * says, by the name its brick reads: `{"<name>": "<value>"}`. The product
   * fills in the names the line does not give; the line's win over the
   * country pack's.
   */
  attributes?: Record<string, string> | undefined;
}

export interface CreateDocumentArgs {
  company_id: string;
  doc_type: DocType;
  contact_id: string;
  document_date: string;
  due_date?: string | undefined;
  accounting_date?: string | undefined;
  number?: string | undefined;
  supplier_reference?: string | undefined;
  currency_code?: string | undefined;
  journal_id?: string | undefined;
  payment_reference?: string | undefined;
  /** Your own reference. Creating twice under one reference creates once. */
  client_ref?: string | undefined;
  lines: LineArgs[];
}

export interface UpdateDocumentLinesArgs {
  document_id: string;
  lines: LineArgs[];
}

export interface AddDocumentLineArgs {
  document_id: string;
  line: LineArgs;
}

export interface PostDocumentArgs {
  document_id: string;
  /** Ask the database what posting would write, and write nothing. */
  dry_run?: boolean | undefined;
}

export interface ListDocumentsArgs {
  company_id: string;
  doc_type?: DocType | undefined;
  state?: (typeof DOCUMENT_STATES)[number] | undefined;
  payment_state?: (typeof PAYMENT_STATES)[number] | undefined;
  contact_id?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  /** Posted and still owed: not paid, or partially. Drafts are owed by nobody. */
  unpaid?: boolean | undefined;
  limit?: number | undefined;
}

export interface GetDocumentArgs {
  document_id: string;
}

export async function createDocument(
  backend: Backend,
  args: CreateDocumentArgs,
): Promise<unknown> {
  // One call, one transaction: the header, its lines resolved by the
  // database, and the answer of the first creation when this reference was
  // used before (decision 0083).
  const created = only(
    await asCallerMistake(() =>
      backend.rpc<Row>('create_document', {
        p_company_id: args.company_id,
        p_doc_type: args.doc_type,
        p_contact_id: args.contact_id,
        p_document_date: args.document_date,
        p_lines: args.lines.map(lineArgument),
        p_due_date: args.due_date ?? null,
        p_accounting_date: args.accounting_date ?? null,
        p_number: args.number ?? null,
        p_supplier_reference: args.supplier_reference ?? null,
        p_currency_code: args.currency_code ?? null,
        p_journal_id: args.journal_id ?? null,
        p_payment_reference: args.payment_reference ?? null,
        p_client_ref: args.client_ref ?? null,
      }),
    ),
    'the document could not be created',
  );
  const document = (await getDocument(backend, { document_id: created['document_id'] as string })) as Row;
  return created['replayed'] === true ? { ...document, replayed: true } : document;
}

/**
 * A line as `add_document_lines()` takes it: the fields the caller gave, the
 * amounts as decimal strings. Everything else — codes turned into ids, what a
 * product fills in, the account a line left out — is the database's, so every
 * caller of the API gets the same line from the same input.
 */
function lineArgument(line: LineArgs): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(line)) {
    if (value === undefined) continue;
    out[key] = key === 'quantity' || key === 'unit_price' || key === 'discount_percent'
      ? amountIn(value as string | number)
      : value;
  }
  return out;
}

/**
 * The refusals of a line that are a mistake of the call — a code that names
 * nothing, a line with no name — rather than the books declining. Raised by
 * the database, they keep the meaning they had when the core raised them.
 */
const CALLER_MISTAKES = new Set([
  'bad_lines',
  'unknown_line_field',
  'unknown_product',
  'unknown_product_code',
  'missing_line_name',
  'missing_unit_price',
  'unknown_account',
  'unknown_account_code',
  'unknown_tax',
  'unknown_tax_code',
  'unknown_tax_rate',
  'ambiguous_tax',
  'tax_rate_mismatch',
  'document_not_draft',
]);

async function asCallerMistake<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof BooksError || !(error instanceof Error)) throw error;
    const code = socleCode(error.message);
    if (code !== undefined && CALLER_MISTAKES.has(code)) throw new BooksError(error.message, { code });
    throw error;
  }
}

/** One more line at the end of a draft. The lines already there are untouched. */
export async function addDocumentLine(backend: Backend, args: AddDocumentLineArgs): Promise<unknown> {
  await asCallerMistake(() =>
    backend.rpc('add_document_lines', { p_document_id: args.document_id, p_lines: [lineArgument(args.line)] }),
  );
  return getDocument(backend, { document_id: args.document_id });
}

export async function updateDocumentLines(
  backend: Backend,
  args: UpdateDocumentLinesArgs,
): Promise<unknown> {
  await asCallerMistake(() =>
    backend.rpc('add_document_lines', {
      p_document_id: args.document_id,
      p_lines: args.lines.map(lineArgument),
      p_replace: true,
    }),
  );
  return getDocument(backend, { document_id: args.document_id });
}

export async function postDocument(
  backend: Backend,
  args: PostDocumentArgs,
): Promise<unknown> {
  if (args.dry_run === true) {
    // The database posts for real and takes it back, so what comes out is
    // what posting would write and a refusal is the one posting would give.
    const rehearsed = only(
      await backend.rpc<Row>('rehearse_post_document', { p_document_id: args.document_id }),
      `document ${args.document_id} produced no entry`,
    );
    return {
      dry_run: true,
      entry: rehearsed['entry'] ?? null,
      entry_lines: rehearsed['entry_lines'] ?? [],
      note: 'Nothing was written. The number is the one the entry would take now; somebody posting first takes it instead.',
    };
  }

  const entries = await backend.rpc<Row>('post_document', { p_document_id: args.document_id });
  const entry = only(
    moneyFields(entries, ['total_debit', 'total_credit']),
    `document ${args.document_id} produced no entry`,
  );

  return {
    entry,
    entry_lines: await entryLinesWithAccounts(backend, entry['id'] as string),
    note: 'The document is posted and carries the entry number. A mistake is undone by cancel_document: back to draft where the country allows it and nothing about the document has left, and otherwise by the credit note that names it.',
  };
}

/** The lines of an entry, each beside the account it is on. */
export async function entryLinesWithAccounts(backend: Backend, entryId: string): Promise<Row[]> {
  const lines = await backend.select<Row>({
    table: 'entry_lines',
    columns: columns.ENTRY_LINE,
    where: [{ column: 'entry_id', op: 'eq', value: entryId }],
    order: [{ column: 'sequence' }],
  });
  const accounts = await backend.select<{ id: string; code: string; name: string }>({
    table: 'accounts',
    columns: ['id', 'code', 'name'],
    where: [
      {
        column: 'id',
        op: 'in',
        value: lines.map((line) => line['account_id']).filter((id): id is string => typeof id === 'string'),
      },
    ],
  });
  const byId = new Map(accounts.map((account) => [account.id, account]));
  return lines.map((line) => ({ ...line, account: byId.get(line['account_id'] as string) ?? null }));
}

export interface CancelDocumentArgs {
  document_id: string;
  /** The day the credit note is issued on. Left out: the invoice's, while its period is open. */
  date?: string | undefined;
}

/**
 * Undoes a posted invoice through `cancel_document()`: the credit note that
 * names it is written, posted and matched against it, and the invoice is
 * cancelled — all in the database, in one statement. What comes back is read
 * afterwards: the credit note as `get_document` shows a document, and the
 * invoice as it now stands.
 */
export async function cancelDocument(backend: Backend, args: CancelDocumentArgs): Promise<unknown> {
  const credited = only(
    await backend.rpc<Row>('cancel_document', {
      p_document_id: args.document_id,
      ...(args.date === undefined ? {} : { p_date: args.date }),
    }),
    `document ${args.document_id} produced no credit note`,
  );
  const creditNote = (await getDocument(backend, { document_id: credited['id'] as string })) as Row;
  const cancelled = onlyVisible(
    moneyFields(
      await backend.select<Row>({
        table: 'documents',
        columns: ['id', 'doc_type', 'number', 'state', 'payment_state', 'amount_total::text', 'amount_residual::text'],
        where: [{ column: 'id', op: 'eq', value: args.document_id }],
      }),
      ['amount_total', 'amount_residual'],
    ),
    `document ${args.document_id}`,
  );
  return {
    cancelled,
    credit_note: creditNote['document'],
    lines: creditNote['lines'],
    entry: creditNote['entry'],
    entry_lines: creditNote['entry_lines'],
    note: 'The credit note is posted and names the invoice, the two are matched, and the invoice is cancelled. Its own number and entry stay as they were: nothing issued is deleted.',
  };
}

export interface UnpostDocumentArgs {
  document_id: string;
}

/**
 * Puts a posted document back to draft through `unpost_document()`, where its
 * country allows it and nothing about it has left. The entry is gone, the
 * number back with the counter where it was the last drawn, and the draft is
 * read afterwards as `get_document` shows a document — beside the record of
 * the act, which says which entry went and whether its number was given back.
 */
export async function unpostDocument(backend: Backend, args: UnpostDocumentArgs): Promise<unknown> {
  only(
    await backend.rpc<Row>('unpost_document', { p_document_id: args.document_id }),
    `document ${args.document_id} did not come back as a draft`,
  );
  const draft = (await getDocument(backend, { document_id: args.document_id })) as Row;
  const unpostings = await backend.select<Row>({
    table: 'document_unpostings',
    columns: ['entry_id', 'entry_number', 'entry_date::text', 'number_returned', 'unposted_at::text'],
    where: [{ column: 'document_id', op: 'eq', value: args.document_id }],
    order: [{ column: 'unposted_at', ascending: false }],
    limit: 1,
  });
  const unposting = unpostings[0] ?? null;
  return {
    draft: draft['document'],
    lines: draft['lines'],
    unposting,
    note:
      unposting !== null && unposting['number_returned'] === false
        ? `The document is a draft again and its entry ${String(unposting['entry_number'])} is gone. Its number was not the last one drawn and stays unused, which this country allows; posting again draws the next one.`
        : 'The document is a draft again and its entry is gone. Its number went back to the counter, and posting again draws it once more.',
  };
}

export interface UndoDocumentArgs {
  document_id: string;
  /** The day a credit note is issued on. Given, it asks for the credit note: a draft has no date to undo on. */
  date?: string | undefined;
  /** True: a credit note, even where the document could go back to draft. */
  credit_note?: boolean | undefined;
}

/**
 * Undoes a posted document the one way its country and its facts allow, and
 * says which.
 *
 * Back to draft where `unpost_refusal()` finds nothing against it — the
 * country's `posted_edit_policy` allows it, the document was never sent, is
 * not settled or declared, its period is open and, where numbering is gapless,
 * its number is the last one drawn. A credit note otherwise, through
 * `cancel_document()`, with the sentence that ruled the draft out. The choice
 * is the database's: this asks it, and never works the rules out again.
 *
 * A date, or `credit_note: true`, asks for the credit note outright. A date
 * says when a correction is booked, which only a credit note has; asking to go
 * back to draft on a given day would be asking for something else.
 */
export async function undoDocument(backend: Backend, args: UndoDocumentArgs): Promise<unknown> {
  let why: string | null;
  if (args.credit_note === true) {
    why = 'A credit note was asked for.';
  } else if (args.date !== undefined) {
    why = `A date was given (${args.date}), and a date is when a credit note is booked.`;
  } else {
    const [refusal] = await backend.rpc<string | null>('unpost_refusal', { p_document_id: args.document_id });
    why = refusal ?? null;
  }

  if (why === null) {
    return { undone_by: 'draft', why: null, ...((await unpostDocument(backend, args)) as Row) };
  }
  return {
    undone_by: 'credit_note',
    why,
    ...((await cancelDocument(backend, { document_id: args.document_id, date: args.date })) as Row),
  };
}

export async function listDocuments(
  backend: Backend,
  args: ListDocumentsArgs,
): Promise<unknown> {
  const where: Filter[] = [{ column: 'company_id', op: 'eq', value: args.company_id }];
  if (args.doc_type !== undefined) where.push({ column: 'doc_type', op: 'eq', value: args.doc_type });
  if (args.state !== undefined) where.push({ column: 'state', op: 'eq', value: args.state });
  if (args.unpaid === true) {
    if (args.state === undefined) where.push({ column: 'state', op: 'eq', value: 'posted' });
    where.push({ column: 'payment_state', op: 'in', value: ['not_paid', 'partially_paid'] });
  }
  if (args.payment_state !== undefined) where.push({ column: 'payment_state', op: 'eq', value: args.payment_state });
  if (args.contact_id !== undefined) where.push({ column: 'contact_id', op: 'eq', value: args.contact_id });
  if (args.from !== undefined) where.push({ column: 'document_date', op: 'gte', value: args.from });
  if (args.to !== undefined) where.push({ column: 'document_date', op: 'lte', value: args.to });

  const documents = await backend.select<Row>({
    table: 'documents',
    columns: columns.DOCUMENT,
    where,
    order: [{ column: 'document_date', ascending: false }],
    limit: args.limit ?? 50,
  });
  const names = await namesOf(backend, 'contacts', documents.map((doc) => doc['contact_id'] as string));

  return {
    documents: documents.map((doc) => ({
      ...doc,
      contact_name: names[doc['contact_id'] as string] ?? null,
    })),
    count: documents.length,
  };
}

export async function getDocument(
  backend: Backend,
  args: GetDocumentArgs,
): Promise<unknown> {
  const document = onlyVisible(
    await backend.select<Row>({
      table: 'documents',
      columns: columns.DOCUMENT,
      where: [{ column: 'id', op: 'eq', value: args.document_id }],
    }),
    `document ${args.document_id}`,
  );

  const lines = await backend.select<Row>({
    table: 'document_lines',
    columns: columns.DOCUMENT_LINE,
    where: [{ column: 'document_id', op: 'eq', value: args.document_id }],
    order: [{ column: 'sequence' }],
  });

  const [contact, accounts, taxes] = await Promise.all([
    namesOf(backend, 'contacts', [document['contact_id'] as string]),
    backend.select<{ id: string; code: string; name: string }>({
      table: 'accounts',
      columns: ['id', 'code', 'name'],
      where: [
        {
          column: 'id',
          op: 'in',
          value: lines.map((line) => line['account_id']).filter((id): id is string => typeof id === 'string'),
        },
      ],
    }),
    backend.select<{ id: string; code: string; amount: string }>({
      table: 'taxes',
      columns: ['id', 'code', 'amount::text'],
      where: [
        {
          column: 'id',
          op: 'in',
          value: lines.map((line) => line['tax_id']).filter((id): id is string => typeof id === 'string'),
        },
      ],
    }),
  ]);
  const accountById = new Map(accounts.map((account) => [account.id, account]));
  const taxById = new Map(taxes.map((tax) => [tax.id, tax]));

  const entryId = document['entry_id'];
  let entry: Row | null = null;
  let entryLines: Row[] = [];
  if (typeof entryId === 'string') {
    entry = (
      await backend.select<Row>({
        table: 'entries',
        columns: columns.ENTRY,
        where: [{ column: 'id', op: 'eq', value: entryId }],
      })
    )[0] as Row;
    entryLines = await backend.select<Row>({
      table: 'entry_lines',
      columns: columns.ENTRY_LINE,
      where: [{ column: 'entry_id', op: 'eq', value: entryId }],
      order: [{ column: 'sequence' }],
    });
  }

  const ledgerAccounts = await namesOf(
    backend,
    'accounts',
    entryLines.map((line) => line['account_id'] as string),
  );

  // What the law of the document's country asks of it. The mentions come from
  // the view, which already decided which of them apply from the treatments of
  // the taxes on the lines; the rules come from the country model, reached
  // through the company's fiscal country — the country whose VAT applies, not
  // the address. Both are null-tolerant: a country that has said nothing
  // returns nothing, and the caller is never handed another country's answer.
  const [mentions, headers] = await Promise.all([
    backend.select<Row>({
      table: 'document_legal_mentions',
      columns: columns.DOCUMENT_LEGAL_MENTION,
      where: [{ column: 'document_id', op: 'eq', value: args.document_id }],
      order: [{ column: 'sequence' }],
    }),
    backend.select<Row>({
      table: 'document_header',
      columns: columns.DOCUMENT_HEADER,
      where: [{ column: 'document_id', op: 'eq', value: args.document_id }],
    }),
  ]);
  const header = headers[0] ?? null;

  // The country rules used to be fetched here, company then country_defaults,
  // which is what `document_header` now does in one read. They keep their own
  // key in the answer because that is what a caller asks for by name — but
  // they are a slice of the header and not a second query.
  const countryRules =
    header === null
      ? null
      : Object.fromEntries(
          columns.COUNTRY_DOCUMENT_RULES.map((column) => {
            const name = column.split('::')[0] as string;
            return [name, header[name] ?? null];
          }),
        );

  return {
    document: { ...document, contact_name: contact[document['contact_id'] as string] ?? null },
    lines: lines.map((line) => ({
      ...line,
      account: accountById.get(line['account_id'] as string) ?? null,
      tax: taxById.get(line['tax_id'] as string) ?? null,
    })),
    header,
    legal_mentions: mentions,
    country_rules: countryRules,
    entry,
    entry_lines: entryLines.map((line) => ({
      ...line,
      account_name: ledgerAccounts[line['account_id'] as string] ?? null,
    })),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The document a person means: its id, its number, or the reference its
 * creator gave it. A draft has no number yet, which is what the third is for.
 */
export async function resolveDocument(backend: Backend, company: string, wanted: string): Promise<string> {
  if (UUID.test(wanted)) return wanted.toLowerCase();
  for (const column of ['number', 'client_ref']) {
    const found = await backend.select<{ id: string }>({
      table: 'documents',
      columns: ['id'],
      where: [
        { column: 'company_id', op: 'eq', value: company },
        { column, op: 'eq', value: wanted },
      ],
      limit: 2,
    });
    if (found.length > 1) {
      throw new BooksError(`ambiguous_document: ${found.length} documents of this company carry the ${column} ${wanted}. Name one by its id.`);
    }
    if (found[0] !== undefined) return found[0].id;
  }
  throw new BooksError(`unknown_document: no document of this company has the number or the reference ${wanted}.`, {
    hint: 'list_documents (ekwo doc list) gives the documents of the company with their ids and numbers.',
  });
}
