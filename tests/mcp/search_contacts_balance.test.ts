/**
 * `search_contacts` says where each contact's account stands, when asked.
 *
 * An agent asked "find X, and where does their account stand" used to call
 * `search_contacts`, then `contact_statement`. With `with_balance: true` the
 * search answers both: each contact returned carries `balance` and
 * `open_items`, read from `subledger()` once for the whole search.
 *
 * The test is the reconciliation: for every contact, the balance the search
 * gives is, to the string, the `closing_balance` of `contact_statement` for a
 * period ending on the same day — a customer, a supplier, a contact that is
 * both, a contact with nothing posted, a draft left out, a line after the day
 * left out. Then the cost: one call of `subledger()` whatever the number of
 * contacts, none without the argument, the contacts beyond `limit` never
 * read, a server that caps its answers read to its last row, and an
 * installation older than `subledger()` answered with the contacts alone.
 */

import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SCHEMA_FEATURES, type Backend } from '../../packages/core/src/index.js';
import { readTools } from '../../packages/mcp/src/index.js';
import { freshDatabase, one } from '../helpers/db.js';
import { newCompany, newContact, type Fixture } from '../helpers/factory.js';
import { roleOf, somePack } from '../helpers/packs.js';
import { backendFor, record } from './helpers.js';

const AT = '2026-03-31';

let db: PGlite;
let fx: Fixture;
let backend: Backend;
let alpha: string;
let beta: string;
let gamma: string;
let delta: string;

/** An entry keyed by hand, posted unless told otherwise; each line is [role, debit, credit, contact]. */
async function book(date: string, lines: [string, number, number, string | null][], state = 'posted'): Promise<string[]> {
  const entry = await one<{ id: string }>(
    db,
    `insert into entries (company_id, journal_id, entry_date, description, state, currency_code)
     select c.id, c.miscellaneous_journal_id, $2::date, 'Search balance', 'draft', c.currency_code
       from companies c where c.id = $1
     returning id`,
    [fx.companyId, date],
  );
  const ids: string[] = [];
  for (const [index, [role, debit, credit, contact]] of lines.entries()) {
    const line = await one<{ id: string }>(
      db,
      `insert into entry_lines (entry_id, company_id, account_id, sequence, name, debit, credit, contact_id)
       values ($1, $2, account_id_by_code($2, $3), $4, 'Search balance', $5, $6, $7) returning id`,
      [entry.id, fx.companyId, roleOf(somePack, role), (index + 1) * 10, debit, credit, contact],
    );
    ids.push(line.id);
  }
  if (state === 'posted') await db.query(`select post_entry($1)`, [entry.id]);
  return ids;
}

/** The backend, counting the functions it is asked to call; a cap makes it page as PostgREST does. */
function watched(inner: Backend, cap?: number): Backend & { calls: string[] } {
  const calls: string[] = [];
  return new Proxy(inner, {
    get(target, property) {
      if (property === 'calls') return calls;
      if (property === 'rpc') {
        return async (fn: string, args?: Record<string, unknown>, schema?: string) => {
          calls.push(fn);
          return target.rpc(fn, args, schema);
        };
      }
      if (property === 'rpcPage' && cap !== undefined) {
        return async (fn: string, args: Record<string, unknown>, schema: string | undefined, page: { offset: number; limit: number }) => {
          calls.push(fn);
          const all = await target.rpc(fn, args, schema);
          return { rows: all.slice(page.offset, page.offset + Math.min(page.limit, cap)), total: all.length };
        };
      }
      const value = Reflect.get(target, property) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  }) as Backend & { calls: string[] };
}

interface Found {
  id: string;
  name: string;
  balance?: string | null;
  open_items?: number | null;
}

async function search(on: Backend, args: Record<string, unknown> = {}): Promise<Record<string, unknown> & { contacts: Found[] }> {
  return record(
    await readTools.searchContacts(on, { company_id: fx.companyId, query: 'balance', ...args } as never),
  ) as Record<string, unknown> & { contacts: Found[] };
}

async function closingOf(contact: string, to: string): Promise<string> {
  const statement = record(
    await readTools.statementOfAccount(backend, { company_id: fx.companyId, contact_id: contact, from: '2000-01-01', to }),
  );
  return String(statement['closing_balance']);
}

beforeAll(async () => {
  db = await freshDatabase();
  fx = await newCompany(db, { country: somePack.manifest.country, name: 'Search Balance Company' });
  backend = backendFor(db, fx.ownerId);
  const country = somePack.manifest.country;
  alpha = await newContact(db, fx.companyId, { name: 'Balance Alpha', country });
  beta = await newContact(db, fx.companyId, { name: 'Balance Beta', type: 'supplier', country });
  gamma = await newContact(db, fx.companyId, { name: 'Balance Gamma', country });
  delta = await newContact(db, fx.companyId, { name: 'Balance Delta', country });

  // Alpha: invoiced 100, paid 40 with no matching yet — two open lines, 60
  // owed at AT. A draft of 999 and a line after AT are not part of it.
  await book('2026-01-10', [['receivable', 100, 0, alpha], ['sales', 0, 100, alpha]]);
  await book('2026-02-01', [['bank', 40, 0, alpha], ['receivable', 0, 40, alpha]]);
  await book('2026-03-01', [['receivable', 999, 0, alpha], ['sales', 0, 999, alpha]], 'draft');
  await book('2026-04-15', [['receivable', 30, 0, alpha], ['sales', 0, 30, alpha]]);
  // Beta: the company owes it 80.
  await book('2026-01-20', [['purchase', 80, 0, beta], ['payable', 0, 80, beta]]);
  // Gamma: a customer owing 50 and a supplier owed 20, on two accounts.
  await book('2026-02-10', [['receivable', 50, 0, gamma], ['sales', 0, 50, gamma]]);
  await book('2026-02-11', [['purchase', 20, 0, gamma], ['payable', 0, 20, gamma]]);
  // Delta: nothing posted.
}, 120_000);

afterAll(async () => {
  await db.close();
});

describe('search_contacts with_balance', () => {
  it("gives each contact the closing balance of its statement for the same day, to the string", async () => {
    const found = await search(backend, { with_balance: true, balance_at: AT });
    expect(found['balance_at']).toBe(AT);
    expect(found.contacts).toHaveLength(4);
    for (const contact of found.contacts) {
      expect(contact.balance, contact.name).toBe(await closingOf(contact.id, AT));
    }
    const byId = new Map(found.contacts.map((contact) => [contact.id, contact]));
    expect(Number(byId.get(alpha)?.balance)).toBe(60);
    expect(Number(byId.get(beta)?.balance)).toBe(-80);
    expect(Number(byId.get(gamma)?.balance)).toBe(30);
    expect(byId.get(alpha)?.open_items).toBe(2);
    expect(byId.get(gamma)?.open_items).toBe(2);
  });

  it('gives a contact with no posted line a zero written as its statement writes it, and nothing open', async () => {
    const found = await search(backend, { with_balance: true, balance_at: AT });
    const nothing = found.contacts.find((contact) => contact.id === delta);
    expect(nothing?.balance).toBe(await closingOf(delta, AT));
    expect(Number(nothing?.balance)).toBe(0);
    expect(nothing?.open_items).toBe(0);
  });

  it('leaves drafts out, and reads today when no day is given', async () => {
    const found = await search(backend, { with_balance: true });
    const today = new Date().toISOString().slice(0, 10);
    expect(found['balance_at']).toBe(today);
    const first = found.contacts.find((contact) => contact.id === alpha);
    // 100 − 40 + 30, the draft of 999 nowhere.
    expect(Number(first?.balance)).toBe(90);
    expect(first?.balance).toBe(await closingOf(alpha, today));
  });

  it('asks for the balance when balance_at alone is given', async () => {
    const found = await search(backend, { balance_at: AT });
    expect(found.contacts.find((contact) => contact.id === beta)?.balance).toBe(await closingOf(beta, AT));
  });

  it('reads subledger() once for the whole search, and not at all without the argument', async () => {
    const names = watched(backend);
    const plain = await search(names);
    expect(names.calls).toEqual([]);
    expect(plain).not.toHaveProperty('balance_at');
    expect(plain.contacts.every((contact) => !('balance' in contact))).toBe(true);

    const figures = watched(backend);
    await search(figures, { with_balance: true, balance_at: AT });
    expect(figures.calls).toEqual(['subledger']);
  });

  it('gives the balance of the contacts the limit lets through, and of them only', async () => {
    const found = await search(backend, { with_balance: true, balance_at: AT, limit: 2 });
    expect(found).toMatchObject({ count: 2, truncated: true });
    expect(found.contacts.map((contact) => contact.name)).toEqual(['Balance Alpha', 'Balance Beta']);
    for (const contact of found.contacts) expect(contact.balance).toBe(await closingOf(contact.id, AT));
  });

  it('reads a subsidiary ledger longer than what the server returns at once to its last row', async () => {
    // A server that returns one row per request, as PostgREST cuts at max_rows.
    const paged = watched(backend, 1);
    const found = await search(paged, { with_balance: true, balance_at: AT });
    for (const contact of found.contacts) expect(contact.balance, contact.name).toBe(await closingOf(contact.id, AT));
    expect(paged.calls.every((fn) => fn === 'subledger')).toBe(true);
  });

  it('answers with the contacts alone on an installation older than subledger()', async () => {
    const version = await db.query<{ definition: string }>(
      `select pg_get_functiondef('ekwo.ekwo_schema_version()'::regprocedure) as definition`,
    );
    await db.query(
      `create or replace function ekwo.ekwo_schema_version() returns text language sql immutable as $$ select '0.25.0'::text $$`,
    );
    // A contact of that schema keeps its tax number under the former name,
    // which the core reads there (`nameOnSchema()`).
    await db.query(`alter table ekwo.contacts add column vat_number text`);
    try {
      const older = watched(backendFor(db, fx.ownerId));
      const found = await search(older, { with_balance: true, balance_at: AT });
      expect(found.contacts).toHaveLength(4);
      expect(found.contacts.every((contact) => !('balance' in contact))).toBe(true);
      expect(String(found['balance_note'])).toContain(SCHEMA_FEATURES.subledger.since);
      expect(older.calls).not.toContain('subledger');
    } finally {
      await db.query(`alter table ekwo.contacts drop column vat_number`);
      await db.exec(version.rows[0]!.definition);
    }
  });
});
