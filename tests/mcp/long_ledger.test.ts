/**
 * A long ledger is read to its last line over PostgREST, or says it is cut.
 *
 * PostgREST cuts the answer of every request at the `max_rows` of its server,
 * 1000 by default, and nothing in the body says so. `general_ledger()` and
 * `journal_book()` return their lines in a total order — the last key of each
 * is the line's own id — so `readWhole()` of the core asks them range after
 * range, with the exact count, until the count is reached; a ceiling of
 * requests stops a pathological call, and the answer then says
 * `truncated: true`. Over a Postgres connection there is no cap and `rpc` is
 * read as it always was.
 *
 * Proved here at cap + 1 rows, three ways: against a double of a backend, over
 * the command line's PostgREST client in front of a real ledger with a server
 * that caps, and over the MCP server's `supabase-js` route with a server that
 * caps at the default 1000.
 */

import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  generalLedger,
  journalBook,
  readWhole,
  WHOLE_READ_MAX_REQUESTS,
  type Backend,
  type Row,
} from '../../packages/core/src/index.js';
import { postgrestBackend } from '../../packages/mcp/src/index.js';
import { UserClient } from '../../packages/cli/src/rest.js';
import { ANON_KEY, FAKE_URL, fakeSupabase } from '../cli/fake-supabase.js';
import { freshDatabase } from '../helpers/db.js';
import { newCompany, newContact, newDocument, type Fixture } from '../helpers/factory.js';
import { plainSale } from '../helpers/integrity.js';
import { somePack } from '../helpers/packs.js';
import { backendFor, list, record } from './helpers.js';

/** A backend whose set-returning functions answer `rows`, cut at `cap` per request. */
function capped(rows: () => Row[], cap: number, options: { paged?: boolean } = {}): Backend & { requests: number } {
  const double = {
    mode: 'postgrest' as const,
    actingAs: undefined,
    requests: 0,
    async rpc<T>(): Promise<T[]> {
      double.requests += 1;
      return rows().slice(0, cap) as T[];
    },
    async rpcVoid(): Promise<void> {},
    async select<T>(): Promise<T[]> {
      return [];
    },
    async insert<T>(): Promise<T[]> {
      return [];
    },
    async update<T>(): Promise<T[]> {
      return [];
    },
    async remove(): Promise<void> {},
    async close(): Promise<void> {},
  };
  if (options.paged === false) return double;
  return Object.assign(double, {
    async rpcPage<T>(_fn: string, _args: Record<string, unknown>, _schema: string | undefined, page: { offset: number; limit: number }) {
      double.requests += 1;
      const all = rows();
      return { rows: all.slice(page.offset, page.offset + Math.min(page.limit, cap)) as T[], total: all.length };
    },
  });
}

const numbered = (n: number): Row[] => Array.from({ length: n }, (_, i) => ({ n: i }));

describe('readWhole', () => {
  it('reads cap + 1 rows whole, range after range, where one request alone is cut', async () => {
    const cap = 7;
    const cut = capped(() => numbered(cap + 1), cap, { paged: false });
    expect((await cut.rpc('general_ledger')).length).toBe(cap);

    const paged = capped(() => numbered(cap + 1), cap);
    const whole = await readWhole(paged, 'general_ledger', {});
    expect(whole).toEqual({ rows: numbered(cap + 1), truncated: false });
    expect(paged.requests).toBe(2);
  });

  it('answers in one request, as before, what fits under the cap', async () => {
    const paged = capped(() => numbered(3), 7);
    expect(await readWhole(paged, 'general_ledger', {})).toEqual({ rows: numbered(3), truncated: false });
    expect(paged.requests).toBe(1);
  });

  it('reads rpc untouched over a backend without a cap', async () => {
    const plain = capped(() => numbered(5), 100, { paged: false });
    expect(await readWhole(plain, 'general_ledger', {})).toEqual({ rows: numbered(5), truncated: false });
  });

  it('starts again when the count moves between two ranges', async () => {
    let size = 8;
    const paged = capped(() => numbered(size), 5);
    const inner = paged.rpcPage!.bind(paged);
    let first = true;
    paged.rpcPage = async (fn, args, schema, page) => {
      const answer = await inner(fn, args, schema, page);
      if (first) {
        first = false;
        size = 9; // a line posted during the read
      }
      return answer as never;
    };
    expect(await readWhole(paged, 'general_ledger', {})).toEqual({ rows: numbered(9), truncated: false });
  });

  it('stops at its ceiling of requests and says it is cut', async () => {
    const paged = capped(() => numbered(WHOLE_READ_MAX_REQUESTS * 2), 1);
    const answer = await readWhole(paged, 'general_ledger', {});
    expect(answer.truncated).toBe(true);
    expect(answer.rows).toEqual(numbered(WHOLE_READ_MAX_REQUESTS));
    expect(paged.requests).toBe(WHOLE_READ_MAX_REQUESTS);
  });

  it('gives general_ledger and journal_book truncated, and a note, when the ceiling stopped them', async () => {
    const lines = (): Row[] =>
      numbered(WHOLE_READ_MAX_REQUESTS + 1).map((row) => ({ ...row, journal_id: 'j', debit: '1.00', credit: '0.00', running_balance: '1.00' }));
    const ledger = record(await generalLedger(capped(lines, 1), { company_id: 'c', from: '2026-01-01', to: '2026-12-31' }));
    expect(ledger).toMatchObject({ count: WHOLE_READ_MAX_REQUESTS, truncated: true });
    expect(String(ledger['note'])).toMatch(/not the closing balance/);

    const book = record(await journalBook(capped(lines, 1), { company_id: 'c', from: '2026-01-01', to: '2026-12-31' }));
    expect(book['truncated']).toBe(true);
    expect(String(book['note'])).toMatch(/do not add up/);
  });
});

describe('over the command line PostgREST client, in front of a real ledger', () => {
  let db: PGlite;
  let fx: Fixture;
  let sql: Backend;
  const period = { from: '2026-01-01', to: '2026-12-31' };

  beforeAll(async () => {
    db = await freshDatabase();
    fx = await newCompany(db, { country: somePack.manifest.country, name: 'A ledger longer than a page' });
    sql = backendFor(db, fx.ownerId);
    const customer = await newContact(db, fx.companyId, { country: somePack.manifest.country, name: 'Marlow Pike' });
    const sale = await plainSale(db, fx.companyId);
    for (const [number, date] of [
      ['L-1', '2026-02-01'],
      ['L-2', '2026-02-01'],
      ['L-3', '2026-03-15'],
    ] as const) {
      const id = await newDocument(db, fx.companyId, {
        docType: 'sale_invoice',
        number,
        contactId: customer,
        date,
        lines: [{ unitPrice: 100, taxCode: sale.taxCode, accountCode: sale.accountCode }],
      });
      await db.query(`select post_document($1)`, [id]);
    }
  }, 180_000);

  afterAll(async () => {
    await db?.close();
  });

  /**
   * The lines as both routes can be compared: the stand-in serialises a date
   * and an amount the way its driver types them, not PostgREST's JSON.
   */
  const shape = (lines: unknown, keys: string[]): unknown[] =>
    list(lines).map((line) => [line['entry_line_id'], ...keys.map((key) => Number(line[key]))]);

  /** The client, against a server whose `max_rows` is `cap`. */
  async function overPostgrest(cap: number): Promise<Backend> {
    const instance = fakeSupabase(db, { maxRows: cap });
    instance.addUser(fx.ownerId, 'owner@example.test', 'a long passphrase');
    const signedIn = await instance.fetchImpl(`${FAKE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      body: JSON.stringify({ email: 'owner@example.test', password: 'a long passphrase' }),
    });
    const { access_token: accessToken } = (await signedIn.json()) as { access_token: string };
    const client = new UserClient({
      instance: { supabaseUrl: FAKE_URL, anonKey: ANON_KEY },
      fetchImpl: instance.fetchImpl,
      accessToken,
      signInAgain: '',
    });
    return client.backend(fx.ownerId);
  }

  it('answers general_ledger whole at cap + 1 lines, running balances included, as the Postgres route does', async () => {
    const direct = record(await generalLedger(sql, { company_id: fx.companyId, ...period }));
    const lines = list(direct['lines']).length;
    expect(lines).toBeGreaterThan(2);

    const rest = await overPostgrest(lines - 1);
    // The double cuts as PostgREST does: one plain call stops at the cap.
    expect((await rest.rpc('general_ledger', { p_company_id: fx.companyId, p_from: period.from, p_to: period.to })).length).toBe(lines - 1);

    const read = record(await generalLedger(rest, { company_id: fx.companyId, ...period }));
    expect(read).toMatchObject({ count: lines, truncated: false });
    expect(shape(read['lines'], ['debit', 'credit', 'running_balance'])).toEqual(shape(direct['lines'], ['debit', 'credit', 'running_balance']));
    expect(direct['truncated']).toBe(false);
  });

  it('answers journal_book whole at cap + 1 lines, and its lines add up to the totals of each journal', async () => {
    const direct = record(await journalBook(sql, { company_id: fx.companyId, ...period }));
    const lines = list(direct['lines']);
    const rest = await overPostgrest(lines.length - 1);
    const read = record(await journalBook(rest, { company_id: fx.companyId, ...period }));
    expect(read).toMatchObject({ count: lines.length, truncated: false });
    expect(shape(read['lines'], ['debit', 'credit'])).toEqual(shape(direct['lines'], ['debit', 'credit']));

    for (const journal of list(read['journals'])) {
      const of = list(read['lines']).filter((line) => line['journal_id'] === journal['journal_id']);
      const sum = (key: string): number => of.reduce((total, line) => total + Number(line[key]), 0);
      expect(sum('debit')).toBeCloseTo(Number(journal['debit']), 2);
      expect(sum('credit')).toBeCloseTo(Number(journal['credit']), 2);
    }
  });
});

describe('over the MCP server supabase-js route, with a server at the default max_rows', () => {
  const MAX_ROWS = 1000;
  const URL_ = 'https://capped.example.test';
  const lines: Row[] = Array.from({ length: MAX_ROWS + 1 }, (_, i) => ({
    entry_line_id: `line-${String(i).padStart(4, '0')}`,
    journal_id: 'journal-1',
    debit: '1.00',
    credit: '0.00',
    running_balance: `${i + 1}.00`,
  }));
  const asked: string[] = [];

  /** PostgREST as far as this read goes: the marker, the totals, and a set cut at `max_rows`. */
  const fetchDouble: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const reply = (body: unknown, extra: Record<string, string> = {}): Response =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json', ...extra } });
    if (url.pathname === '/auth/v1/user') return reply({ id: 'user-1' });
    const fn = url.pathname.replace('/rest/v1/rpc/', '');
    if (fn === 'ekwo_schema_version') return reply('0.28.0');
    if (fn === 'journal_totals') return reply([{ journal_id: 'journal-1', debit: `${lines.length}.00`, credit: '0.00' }]);
    if (fn === 'general_ledger' || fn === 'journal_book') {
      asked.push(`${fn}?${url.searchParams.toString()} ${headers.get('prefer') ?? ''}`);
      const offset = Number(url.searchParams.get('offset') ?? '0');
      const limit = Math.min(Number(url.searchParams.get('limit') ?? `${MAX_ROWS}`), MAX_ROWS);
      const page = lines.slice(offset, offset + limit);
      const total = (headers.get('prefer') ?? '').includes('count=exact') ? String(lines.length) : '*';
      return reply(page, { 'Content-Range': `${offset}-${offset + page.length - 1}/${total}` });
    }
    return new Response(JSON.stringify({ message: `not served: ${url.pathname}` }), { status: 404 });
  };

  it('reads general_ledger and journal_book to their 1001st line', async () => {
    const backend = await postgrestBackend({ supabaseUrl: URL_, anonKey: ANON_KEY, accessToken: 'token', fetch: fetchDouble });
    const ledger = record(await generalLedger(backend, { company_id: 'company-1', from: '2026-01-01', to: '2026-12-31' }));
    expect(ledger).toMatchObject({ count: MAX_ROWS + 1, truncated: false });
    expect(list(ledger['lines']).at(-1)?.['running_balance']).toBe(`${MAX_ROWS + 1}.00`);
    expect(asked.filter((a) => a.startsWith('general_ledger'))).toEqual([
      'general_ledger?offset=0&limit=1000 count=exact',
      'general_ledger?offset=1000&limit=1000 count=exact',
    ]);

    const book = record(await journalBook(backend, { company_id: 'company-1', from: '2026-01-01', to: '2026-12-31' }));
    expect(book).toMatchObject({ count: MAX_ROWS + 1, truncated: false });
    const debit = list(book['lines']).reduce((total, line) => total + Number(line['debit']), 0);
    expect(debit).toBe(Number(list(book['journals'])[0]?.['debit']));
  });
});
