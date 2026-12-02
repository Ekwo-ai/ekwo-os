/**
 * An archive sorts in memory, whatever `work_mem` the session runs with.
 *
 * `20261202183000` gives the functions that sort a whole company a `work_mem`
 * of their own, as a setting of the function. This file holds three things:
 *
 * - the five functions say it, and keep the settings they already said;
 * - the setting holds for the call only: the session's `work_mem` is the same
 *   after the call as before it;
 * - on the same books, the archive is the same text before and after the
 *   migration, and is made without writing temporary files where it wrote
 *   some before. The session is given 64 kB, the smallest `work_mem`
 *   Postgres accepts, so that a company of a test spills the way a company of
 *   a real installation spills at 2 MB.
 *
 * The database is the one without the migration; the migration is applied
 * inside the transaction, between the two exports, as
 * `tests/export_fits_a_key_request.test.ts` does, so `now()` is the same on
 * both sides and a savepoint takes back the first `company_exported` the
 * trail records.
 */

import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pack } from '../packages/cli/src/index.js';
import { filers, furnish, type Furnished } from './helpers/company-archive.js';
import { freshDatabase, one, readMigration, rows } from './helpers/db.js';

const MIGRATION = '20261202183000_an_archive_sorts_in_memory.sql';

const SORTING = [
  'export_company(uuid)',
  'export_company_manifest(uuid)',
  'export_company_page(uuid,text,jsonb,integer)',
  'export_company_table(uuid,text)',
  'export_company_tables(uuid)',
];

let db: PGlite;
let furnished: Furnished;

/** The largest number of temporary blocks a node of the plan of `sql` wrote. */
async function tempWritten(sql: string, params: unknown[]): Promise<number> {
  const [row] = (await db.query<{ 'QUERY PLAN': unknown }>(`explain (analyze, buffers, format json) ${sql}`, params)).rows;
  let most = 0;
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return;
    const written = (node as Record<string, unknown>)['Temp Written Blocks'];
    if (typeof written === 'number') most = Math.max(most, written);
    for (const value of Object.values(node)) walk(value);
  };
  walk(row!['QUERY PLAN']);
  return most;
}

/** What the five functions answer for the company, and the temporary blocks the two largest wrote. */
async function reading(): Promise<{ archive: string; table: string; page: string; manifest: string; tables: string; temp: Record<string, number> }> {
  const id = furnished.companyId;
  await db.query('savepoint reading');
  const temp = {
    export_company: await tempWritten(`select export_company($1)`, [id]),
    export_company_table: await tempWritten(`select count(*) from export_company_table($1, 'ekwo.entry_lines')`, [id]),
  };
  const out = {
    archive: (await one<{ t: string }>(db, `select export_company($1)::text as t`, [id])).t,
    table: (await one<{ t: string }>(db, `select string_agg(r::text, E'\\n') as t from export_company_table($1, 'ekwo.entry_lines') r`, [id])).t,
    page: (await one<{ t: string }>(db, `select export_company_page($1, 'ekwo.entry_lines', null, 50)::text as t`, [id])).t,
    manifest: (await one<{ t: string }>(db, `select export_company_manifest($1)::text as t`, [id])).t,
    tables: (await one<{ t: string }>(db, `select export_company_tables($1)::text as t`, [id])).t,
    temp,
  };
  await db.query('rollback to savepoint reading');
  return out;
}

describe('an archive sorts in memory', () => {
  beforeAll(async () => {
    db = await freshDatabase({ withoutMigrations: [MIGRATION] });
    furnished = await furnish(db, filers[0] as Pack, 'Sorts in memory', 'SORTS');
  }, 240_000);

  afterAll(async () => {
    await db?.close();
  });

  it('makes the same archive, without the temporary files it wrote before', async () => {
    await db.query('begin');
    try {
      await db.exec(`
        select set_config('request.jwt.claims', '${JSON.stringify({ sub: furnished.ownerId, role: 'authenticated' })}', true);
        select set_config('ekwo.installing', '', true);
        set local work_mem = '64kB';
        set local role authenticated;
      `);
      const before = await reading();
      await db.exec('reset role');
      await db.exec(await readMigration(db, MIGRATION));
      await db.exec('set local role authenticated');
      const after = await reading();
      const session = await one<{ work_mem: string }>(db, `select current_setting('work_mem') as work_mem`);

      expect(before.temp.export_company, 'the archive spilled before').toBeGreaterThan(0);
      expect(before.temp.export_company_table, 'the table spilled before').toBeGreaterThan(0);
      expect(after.temp).toEqual({ export_company: 0, export_company_table: 0 });
      const { temp: _b, ...sameBefore } = before;
      const { temp: _a, ...sameAfter } = after;
      expect(sameAfter).toEqual(sameBefore);
      // The function's setting is given back when it returns.
      expect(session.work_mem).toBe('64kB');
    } finally {
      await db.query('rollback');
    }
  });

  it('is said by each function that sorts a whole company, beside the settings it already said', async () => {
    await db.exec(await readMigration(db, MIGRATION));
    const settings = await rows<{ fn: string; config: string[] }>(
      db,
      `select replace(p.oid::regprocedure::text, ' ', '') as fn, p.proconfig as config
         from pg_proc p
        where p.pronamespace = 'ekwo'::regnamespace
          and exists (select 1 from unnest(p.proconfig) c where c like 'work\\_mem=%')
        order by 1`,
    );
    expect(settings.map((s) => s.fn.replace(/^ekwo\./, ''))).toEqual(SORTING);
    for (const { fn, config } of settings) {
      expect(config, fn).toEqual(
        expect.arrayContaining(['work_mem=32MB', 'statement_timeout=5min', 'search_path=ekwo, pg_temp', 'TimeZone=UTC']),
      );
    }
  });
});
