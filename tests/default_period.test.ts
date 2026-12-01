/**
 * One "today" and one default period, for every surface.
 *
 * A report of the ledger asked without dates reads the financial year that
 * holds today, from its first day to today: `defaultPeriod()` of the core
 * says so once, and the command line (`readPeriod()`) and the MCP server
 * (`inPeriod()`) both call it. What is asserted is that they read the same
 * period from the same flags, that the year is the company's own, that a day
 * no year of the company holds falls back on the bounds its pack declares,
 * and that "today" is the UTC date — the day the database calls
 * `current_date` on Supabase.
 */

import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultPeriod, today } from '../packages/core/src/index.js';
import { parseArgs } from '../packages/cli/src/args.js';
import { readPeriod } from '../packages/cli/src/books.js';
import { readTools, type Backend } from '../packages/mcp/src/index.js';
import { freshDatabase, one } from './helpers/db.js';
import { newCompany, type Fixture } from './helpers/factory.js';
import { somePack } from './helpers/packs.js';
import { backendFor, record } from './mcp/helpers.js';

let db: PGlite;
let fx: Fixture;
let backend: Backend;

beforeAll(async () => {
  db = await freshDatabase();
  // A year that does not follow the calendar, so the first day is the
  // company's and never a 1 January taken for granted.
  fx = await newCompany(db, {
    country: somePack.manifest.country,
    name: 'Period Company',
    fiscalYear: { name: 'FY 2026', start: '2026-04-01', end: '2027-03-31' },
  });
  await db.query(`insert into auth.users (id, email) values ($1, $2) on conflict do nothing`, [fx.ownerId, `${fx.ownerId}@example.test`]);
  backend = backendFor(db, fx.ownerId);
});

afterAll(async () => {
  await db?.close();
});

/** The period the command line reads from these flags. */
async function cli(argv: string[]): Promise<{ from: string; to: string }> {
  const { from, to } = await readPeriod(parseArgs(['balance', ...argv]), backend, fx.companyId);
  return { from, to };
}

/** The period the MCP server reads from these arguments. */
async function mcp(args: { from?: string; to?: string }): Promise<{ from: string; to: string }> {
  const { from, to } = await readTools.inPeriod(backend, { company_id: fx.companyId, ...args });
  return { from, to };
}

describe('today', () => {
  it('is the UTC date', () => {
    expect(today(new Date('2026-12-31T23:30:00-05:00'))).toBe('2027-01-01');
    expect(today()).toBe(new Date().toISOString().slice(0, 10));
  });
});

describe('the default period', () => {
  it('runs from the first day of the company year that holds the day to that day', async () => {
    expect(await defaultPeriod(backend, fx.companyId, { to: '2026-12-15' })).toEqual({
      from: '2026-04-01',
      to: '2026-12-15',
      defaulted: ['from'],
    });
  });

  it('keeps what was given', async () => {
    expect(await defaultPeriod(backend, fx.companyId, { from: '2026-05-01', to: '2026-05-31' })).toEqual({
      from: '2026-05-01',
      to: '2026-05-31',
      defaulted: [],
    });
  });

  it('falls back on the bounds the pack declares where no year of the company holds the day', async () => {
    const day = '2027-08-15';
    const bounds = await one<{ start_date: string }>(
      db,
      `select start_date::text from fiscal_year_bounds($1, 2027)`,
      [somePack.manifest.country],
    );
    const expected =
      bounds.start_date <= day
        ? bounds.start_date
        : (await one<{ start_date: string }>(db, `select start_date::text from fiscal_year_bounds($1, 2026)`, [somePack.manifest.country])).start_date;
    expect((await defaultPeriod(backend, fx.companyId, { to: day })).from).toBe(expected);
  });

  it('is the same on the command line and in the MCP server', async () => {
    for (const [argv, args] of [
      [[], {}],
      [['--to', '2026-12-15'], { to: '2026-12-15' }],
      [['--from', '2026-06-01'], { from: '2026-06-01' }],
      [['--from', '2026-06-01', '--to', '2026-06-30'], { from: '2026-06-01', to: '2026-06-30' }],
    ] as Array<[string[], { from?: string; to?: string }]>) {
      expect(await cli(argv)).toEqual(await mcp(args));
    }
    expect((await mcp({})).to).toBe(today());
  });

  it('is the period a report without dates states', async () => {
    const asked = await readTools.inPeriod(backend, { company_id: fx.companyId, to: '2026-12-15' });
    const answer = record(await readTools.trialBalance(backend, asked));
    expect(answer['period']).toEqual({ from: '2026-04-01', to: '2026-12-15' });
  });

  it('says which bound the command line filled in', async () => {
    const said = (await readPeriod(parseArgs(['balance', '--to', '2026-12-15']), backend, fx.companyId)).said;
    expect(said).toBe('from the first day of the financial year, 2026-04-01: no --from was given');
    expect((await readPeriod(parseArgs(['balance', '--from', '2026-05-01', '--to', '2026-05-31']), backend, fx.companyId)).said).toBeUndefined();
  });
});
