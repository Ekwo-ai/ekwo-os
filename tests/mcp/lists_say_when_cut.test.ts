/**
 * A list tool says when its answer was cut, and filters the way the screens
 * of the application do when it is asked to.
 *
 * Every list tool reads at most `limit` rows, and `count` is the number it
 * returned. On its own that cannot tell a company with fifty documents from
 * one with five hundred, so each list reads one row past its limit and says
 * `truncated: true` when that row came back. `count` keeps its meaning.
 *
 * The filters the screens apply — invoices only, contacts not merged, active
 * bank accounts — are optional inputs here, and nothing a call without them
 * returned changes.
 */

import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cutAt } from '../../packages/core/src/index.js';
import { readTools, writeTools, type Backend } from '../../packages/mcp/src/index.js';
import { freshDatabase, one } from '../helpers/db.js';
import { newCompany, newContact, newDocument, type Fixture } from '../helpers/factory.js';
import { somePack } from '../helpers/packs.js';
import { backendFor, record } from './helpers.js';

const pack = somePack;

let db: PGlite;
let fx: Fixture;
let backend: Backend;
let customer: string;

beforeAll(async () => {
  db = await freshDatabase();
  fx = await newCompany(db, { country: pack.manifest.country, name: 'Lists that say when they are cut' });
  backend = backendFor(db, fx.ownerId);
  customer = await newContact(db, fx.companyId, { country: pack.manifest.country, name: 'Abernathy Cole' });
}, 180_000);

afterAll(async () => {
  await db.close();
});

describe('cutAt', () => {
  it('keeps the limit and says whether a row past it came back', () => {
    expect(cutAt([1, 2, 3], 2)).toEqual({ rows: [1, 2], truncated: true, next_offset: 2 });
    expect(cutAt([1, 2], 2)).toEqual({ rows: [1, 2], truncated: false, next_offset: null });
    expect(cutAt([], 2)).toEqual({ rows: [], truncated: false, next_offset: null });
  });

  it('names the offset of the next page, counted from the one the rows were read from', () => {
    expect(cutAt([5, 6, 7], 2, 4)).toEqual({ rows: [5, 6], truncated: true, next_offset: 6 });
    expect(cutAt([5], 2, 4)).toEqual({ rows: [5], truncated: false, next_offset: null });
  });
});

/**
 * Every row of a list, read page by page from offset 0 along `next_offset`
 * until it is null, with the number of pages it took.
 */
async function everyPage(
  read: (offset: number) => Promise<unknown>,
  key: string,
  idOf: (row: Record<string, unknown>) => string = (row) => String(row['id']),
): Promise<{ ids: string[]; pages: number }> {
  const ids: string[] = [];
  let offset: number | null = 0;
  let pages = 0;
  while (offset !== null) {
    const answer = record(await read(offset));
    const rows = answer[key] as Record<string, unknown>[];
    expect(answer['count']).toBe(rows.length);
    expect(answer['truncated']).toBe(answer['next_offset'] !== null);
    ids.push(...rows.map(idOf));
    offset = answer['next_offset'] as number | null;
    pages += 1;
    expect(pages).toBeLessThan(100);
  }
  return { ids, pages };
}

describe('list_documents', () => {
  beforeAll(async () => {
    await newDocument(db, fx.companyId, { docType: 'sale_invoice', contactId: customer, date: '2026-03-01', lines: [] });
    await newDocument(db, fx.companyId, { docType: 'sale_credit_note', contactId: customer, date: '2026-03-02', lines: [] });
    await newDocument(db, fx.companyId, { docType: 'sale_quote', contactId: customer, date: '2026-03-03', lines: [] });
  });

  it('says truncated when more documents match than the limit lets through, and count stays what it returned', async () => {
    const cut = record(await readTools.listDocuments(backend, { company_id: fx.companyId, limit: 2 }));
    expect(cut['count']).toBe(2);
    expect(cut['truncated']).toBe(true);
    expect((cut['documents'] as unknown[]).length).toBe(2);

    const whole = record(await readTools.listDocuments(backend, { company_id: fx.companyId, limit: 3 }));
    expect(whole).toMatchObject({ count: 3, truncated: false });
  });

  it('keeps every type of draft by default, and doc_types asks for the invoices and credit notes alone', async () => {
    const drafts = record(await readTools.listDocuments(backend, { company_id: fx.companyId, state: 'draft' }));
    expect((drafts['documents'] as { doc_type: string }[]).map((d) => d.doc_type).sort()).toEqual([
      'sale_credit_note',
      'sale_invoice',
      'sale_quote',
    ]);

    const invoices = record(
      await readTools.listDocuments(backend, {
        company_id: fx.companyId,
        state: 'draft',
        doc_types: ['sale_invoice', 'sale_credit_note'],
      }),
    );
    expect((invoices['documents'] as { doc_type: string }[]).map((d) => d.doc_type).sort()).toEqual([
      'sale_credit_note',
      'sale_invoice',
    ]);
    expect(invoices).toMatchObject({ count: 2, truncated: false });

    const both = record(
      await readTools.listDocuments(backend, {
        company_id: fx.companyId,
        doc_type: 'sale_invoice',
        doc_types: ['sale_invoice', 'sale_credit_note'],
      }),
    );
    expect((both['documents'] as { doc_type: string }[]).map((d) => d.doc_type)).toEqual(['sale_invoice']);
  });

  it('refuses an empty doc_types, which would ask for nothing', () => {
    expect(readTools.ListDocumentsInput.safeParse({ company_id: fx.companyId, doc_types: [] }).success).toBe(false);
  });
});

describe('search_contacts', () => {
  let kept: string;
  let absorbed: string;

  beforeAll(async () => {
    kept = await newContact(db, fx.companyId, { country: pack.manifest.country, name: 'Thornbury Vale' });
    absorbed = await newContact(db, fx.companyId, { country: pack.manifest.country, name: 'Thornbury Vale Ltd' });
    await writeTools.mergeContacts(backend, { keep_contact_id: kept, absorb_contact_id: absorbed });
  });

  it('returns a merged contact by default, naming the contact it was merged into', async () => {
    const found = record(await readTools.searchContacts(backend, { company_id: fx.companyId, query: 'thornbury' }));
    const contacts = found['contacts'] as { id: string; active: boolean; merged_into: string | null }[];
    expect(contacts.map((c) => c.id).sort()).toEqual([kept, absorbed].sort());
    expect(contacts.find((c) => c.id === absorbed)).toMatchObject({ active: false, merged_into: kept });
    expect(contacts.find((c) => c.id === kept)).toMatchObject({ merged_into: null });
    expect(found).toMatchObject({ count: 2, truncated: false });
  });

  it('leaves the merged contacts out with include_merged: false', async () => {
    const found = record(
      await readTools.searchContacts(backend, { company_id: fx.companyId, query: 'thornbury', include_merged: false }),
    );
    expect((found['contacts'] as { id: string }[]).map((c) => c.id)).toEqual([kept]);
  });

  it('says truncated when more contacts match than the limit', async () => {
    const cut = record(await readTools.searchContacts(backend, { company_id: fx.companyId, query: 'thornbury', limit: 1 }));
    expect(cut).toMatchObject({ count: 1, truncated: true });
  });
});

describe('list_bank_transactions', () => {
  let open: string;
  let closed: string;

  beforeAll(async () => {
    const account = async (name: string, active: boolean): Promise<string> =>
      (
        await one<{ id: string }>(
          db,
          `insert into bank_accounts (company_id, name, currency_code, journal_id, active)
           select c.id, $2, c.currency_code,
                  (select j.id from journals j where j.company_id = c.id and j.journal_type = 'bank' order by j.code limit 1),
                  $3
             from companies c where c.id = $1
           returning id`,
          [fx.companyId, name, active],
        )
      ).id;
    open = await account('Current account', true);
    closed = await account('Closed account', false);
    let sequence = 0;
    for (const [bankAccount, date] of [
      [open, '2026-04-01'],
      [open, '2026-04-02'],
      [closed, '2026-04-03'],
    ] as const) {
      await db.query(
        `insert into bank_transactions (company_id, bank_account_id, sequence, transaction_date, amount)
         values ($1, $2, $3, $4, 10)`,
        [fx.companyId, bankAccount, (sequence += 1), date],
      );
    }
  });

  it('reads every account by default, closed ones included, and says when the lines were cut', async () => {
    const all = record(await readTools.listBankTransactions(backend, { company_id: fx.companyId }));
    expect(all).toMatchObject({ count: 3, truncated: false });
    expect((all['bank_accounts'] as { id: string }[]).map((a) => a.id).sort()).toEqual([open, closed].sort());

    const cut = record(await readTools.listBankTransactions(backend, { company_id: fx.companyId, limit: 2 }));
    expect(cut).toMatchObject({ count: 2, truncated: true });
  });

  it('keeps the active accounts only with include_inactive_accounts: false', async () => {
    const active = record(
      await readTools.listBankTransactions(backend, { company_id: fx.companyId, include_inactive_accounts: false }),
    );
    expect((active['transactions'] as { bank_account_id: string }[]).map((t) => t.bank_account_id)).toEqual([open, open]);
    expect((active['bank_accounts'] as { id: string }[]).map((a) => a.id)).toEqual([open]);
    expect(active).toMatchObject({ count: 2, truncated: false });
  });
});

describe('the other list tools', () => {
  it('list_accounts says truncated when the chart is longer than the limit', async () => {
    const cut = record(await readTools.listAccounts(backend, { company_id: fx.companyId, include_all: true, limit: 1 }));
    expect(cut).toMatchObject({ count: 1, truncated: true });
  });

  it('search_products says truncated when the products read stopped at the limit', async () => {
    for (const code of ['P-1', 'P-2']) {
      await writeTools.createProduct(backend, { company_id: fx.companyId, code, name: `Product ${code}` });
    }
    expect(record(await readTools.searchProducts(backend, { company_id: fx.companyId, limit: 1 }))).toMatchObject({
      truncated: true,
    });
    expect(record(await readTools.searchProducts(backend, { company_id: fx.companyId, limit: 2 }))).toMatchObject({
      truncated: false,
    });
  });

  it('read_audit_log says truncated when more changes match than the limit', async () => {
    const cut = record(await readTools.readAuditLog(backend, { company_id: fx.companyId, table: 'contacts', limit: 1 }));
    expect(cut).toMatchObject({ count: 1, truncated: true });
  });
});

describe('a long list read page by page', () => {
  beforeAll(async () => {
    // Several documents and contacts sharing a date or a name: only an order
    // that ends on a unique column gives each of them exactly one page.
    for (let i = 0; i < 4; i += 1) {
      await newDocument(db, fx.companyId, { docType: 'sale_invoice', contactId: customer, date: '2026-05-05', lines: [] });
      await newContact(db, fx.companyId, { country: pack.manifest.country, name: 'Quillfeather Supplies' });
    }
  });

  it('list_documents: next_offset walks every document once, in the order of a single read', async () => {
    const whole = record(await readTools.listDocuments(backend, { company_id: fx.companyId, limit: 200 }));
    expect(whole).toMatchObject({ truncated: false, next_offset: null });
    const all = (whole['documents'] as { id: string }[]).map((d) => d.id);
    expect(all.length).toBeGreaterThanOrEqual(7);

    const paged = await everyPage((offset) => readTools.listDocuments(backend, { company_id: fx.companyId, limit: 2, offset }), 'documents');
    expect(paged.ids).toEqual(all);
    expect(paged.pages).toBe(Math.ceil(all.length / 2));
  });

  it('search_contacts: contacts of one name come once each across pages, with or without their balance', async () => {
    const whole = record(await readTools.searchContacts(backend, { company_id: fx.companyId, query: 'quillfeather', limit: 200 }));
    const all = (whole['contacts'] as { id: string }[]).map((c) => c.id);
    expect(all).toHaveLength(4);

    for (const with_balance of [false, true]) {
      const paged = await everyPage(
        (offset) => readTools.searchContacts(backend, { company_id: fx.companyId, query: 'quillfeather', limit: 3, offset, with_balance }),
        'contacts',
      );
      expect(paged.ids).toEqual(all);
      expect(paged.pages).toBe(2);
    }
  });

  it('list_bank_transactions, list_accounts and read_audit_log page the same way', async () => {
    const bank = record(await readTools.listBankTransactions(backend, { company_id: fx.companyId, state: 'all', limit: 200 }));
    const bankIds = (bank['transactions'] as { id: string }[]).map((t) => t.id);
    expect(bankIds.length).toBeGreaterThan(1);
    expect(
      (await everyPage((offset) => readTools.listBankTransactions(backend, { company_id: fx.companyId, state: 'all', limit: 1, offset }), 'transactions')).ids,
    ).toEqual(bankIds);

    const chart = record(await readTools.listAccounts(backend, { company_id: fx.companyId, include_all: true, limit: 2000 }));
    const accountIds = (chart['accounts'] as { id: string }[]).map((a) => a.id);
    expect(
      (await everyPage((offset) => readTools.listAccounts(backend, { company_id: fx.companyId, include_all: true, limit: 25, offset }), 'accounts')).ids,
    ).toEqual(accountIds);

    const trail = record(await readTools.readAuditLog(backend, { company_id: fx.companyId, table: 'contacts', limit: 200 }));
    // The trail returns no id: a change is its whole row.
    const change = (row: Record<string, unknown>): string => JSON.stringify(row);
    const changes = (trail['changes'] as Record<string, unknown>[]).map(change);
    expect(new Set(changes).size).toBe(changes.length);
    expect(changes.length).toBeGreaterThan(1);
    expect(
      (await everyPage((offset) => readTools.readAuditLog(backend, { company_id: fx.companyId, table: 'contacts', limit: 3, offset }), 'changes', change)).ids,
    ).toEqual(changes);
  });

  it('an offset past the end is an empty, whole page', async () => {
    expect(record(await readTools.listDocuments(backend, { company_id: fx.companyId, offset: 10_000 }))).toMatchObject({
      documents: [],
      count: 0,
      truncated: false,
      next_offset: null,
    });
  });

  it('refuses a negative offset', () => {
    expect(readTools.ListDocumentsInput.safeParse({ company_id: fx.companyId, offset: -1 }).success).toBe(false);
  });
});
