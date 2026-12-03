import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, freshDatabase, readMigration, rows } from './helpers/db.js';
import { newCompany, type Fixture } from './helpers/factory.js';
import { newMember } from './helpers/integrity.js';
import { volumeBooks } from './helpers/volume-books.js';

// `financial_analysis_by_month()` on a year of books kept over two hundred
// accounts.
//
// `tests/financial_analysis.test.ts` and `tests/overview_readings.test.ts`
// say what an aggregate is and what a month reads. This file says the
// definitions of `20261203090000` give the same rows as the ones before them,
// on volume, and give the twelve months several times sooner.
//
// The definitions before it are the ones in the catalogue of a database
// built without that migration: `financial_analysis()` and
// `financial_analysis_by_month()` are copied under a name ending in
// `_before`, the second calling the copy of the first, in this test's
// database only, and the migration is then applied on top.
//
// The books are those of `tests/helpers/volume-books.ts` and, from the same
// fixed seed, 6 000 entries of three lines over two hundred accounts of the
// chart, dated over the twelve months read: about 27 000 posted lines.

const MIGRATION = '20261203090000_an_analysis_reads_its_periods_in_one_pass.sql';

/** The functions the migration redefines, in the order their copies are made. */
const REDEFINED = ['financial_analysis', 'financial_analysis_by_month'];

/**
 * How many times faster than the earlier definition the new one must read the twelve
 * months, on the same machine in the same run: measured at three and a half on a quiet
 * machine, the best of three calls each. No bound in milliseconds: a busy machine crosses
 * one with nothing wrong.
 */
const FASTER = 2;

/** The twelve months read, as an overview reads them. */
const FROM = '2025-12-01';
const TO = '2026-11-30';

const SPREAD = `
-- A year of movements over two hundred accounts of the chart: 6 000 entries
-- of two or three lines, a sale, a purchase or a bank movement, each on an
-- account picked by the fixed sequence, so that every aggregate reads many
-- accounts, as on books kept for a year.
create temp table chart as
select row_number() over (order by a.code) as n, a.id
  from accounts a, ids i
 where a.company_id = i.company and not a.reconcilable and a.account_type not in ('asset_cash')
   and a.id not in (i.income, i.expense)
 order by a.code limit 200;
create temp table spread as
select g, gen_random_uuid() as entry,
       (date '2025-12-01' + floor(pg_temp.h('sd' || g) * 365)::int) as at,
       round((10 + pg_temp.h('sa' || g) * 4000)::numeric, 2) as amount,
       (select id from chart where n = 1 + floor(pg_temp.h('sc' || g) * (select count(*) from chart))::int) as account,
       (select id from chart where n = 1 + floor(pg_temp.h('se' || g) * (select count(*) from chart))::int) as other
  from generate_series(1, 6000) g;
insert into entries (id, company_id, journal_id, entry_date, state, currency_code, description, reference)
select s.entry, i.company, i.journal, s.at, 'draft', i.currency, 'Movement ' || s.g, 'MV-' || s.g from spread s, ids i;
insert into entry_lines (entry_id, company_id, account_id, sequence, name, debit, credit)
select s.entry, i.company, s.account, 10, 'Movement', s.amount, 0 from spread s, ids i
union all
select s.entry, i.company, s.other, 20, 'Movement', 0, round(s.amount * 0.8, 2) from spread s, ids i
union all
select s.entry, i.company, i.bank, 30, 'Movement', 0, s.amount - round(s.amount * 0.8, 2) from spread s, ids i;
select count(post_entry(entry)) from (select entry from spread order by at, entry) x;
analyze;
`;

let db: PGlite;
let fx: Fixture;
let accountant: string;

/** Every row of a call, as text, in the order it came. */
async function answer(sql: string, params: unknown[]): Promise<string[]> {
  const found = await asUser(db, accountant, () => rows(db, sql, params));
  return found.map((row) => JSON.stringify(row));
}

/** The time a call takes, the best of three, so that one pause of the machine does not decide. */
async function timed(sql: string, params: unknown[]): Promise<number> {
  let best = Infinity;
  for (let i = 0; i < 3; i++) {
    const started = performance.now();
    await answer(sql, params);
    best = Math.min(best, performance.now() - started);
  }
  return best;
}

beforeAll(async () => {
  db = await freshDatabase({ withoutMigrations: [MIGRATION] });
  const definitions = await rows<{ definition: string }>(
    db,
    `select pg_get_functiondef(p.oid) as definition
       from pg_proc p
      where p.proname = any($1::text[])
      order by array_position($1::text[], p.proname::text)`,
    [REDEFINED],
  );
  expect(definitions).toHaveLength(REDEFINED.length);
  for (const { definition } of definitions) {
    let copy = definition;
    for (const name of REDEFINED) copy = copy.replace(new RegExp(`\\b${name}\\(`, 'g'), `${name}_before(`);
    await db.exec(copy);
  }
  await db.exec(await readMigration(db, MIGRATION));

  fx = await newCompany(db);
  accountant = await newMember(db, fx.companyId, 'accountant');
  await db.query(`select set_config('t.company', $1, false)`, [fx.companyId]);
  await db.exec(volumeBooks(1_500));
  await db.exec(SPREAD);
}, 600_000);

afterAll(async () => {
  await db?.close();
});

const MONTHLY = `select month::text, period_from::text, period_to::text, aggregate, amount::text, accounts, source`;

describe('financial_analysis_by_month() over a year of 27 000 lines and 205 accounts', () => {
  it('gives the rows of the previous definition, month by month, several times sooner', async () => {
    const before = await answer(`${MONTHLY} from financial_analysis_by_month_before($1, $2::date, $3::date)`, [fx.companyId, FROM, TO]);
    const now = await answer(`${MONTHLY} from financial_analysis_by_month($1, $2::date, $3::date)`, [fx.companyId, FROM, TO]);
    // The data is worth comparing on: twelve months, every aggregate, many accounts each.
    expect(before.length).toBeGreaterThanOrEqual(12 * 13);
    expect(before.join('\n').length).toBeGreaterThan(100_000);
    expect(now).toEqual(before);

    const tookBefore = await timed(`select * from financial_analysis_by_month_before($1, $2::date, $3::date)`, [fx.companyId, FROM, TO]);
    const tookNow = await timed(`select * from financial_analysis_by_month($1, $2::date, $3::date)`, [fx.companyId, FROM, TO]);
    expect(tookNow * FASTER, `earlier ${Math.round(tookBefore)} ms, now ${Math.round(tookNow)} ms`).toBeLessThan(tookBefore);
  }, 300_000);

  it('gives, for the aggregates named, the rows a full reading gives for them, sooner still', async () => {
    const wanted = ['revenue', 'net_result', 'cash'];
    const all = await asUser(db, accountant, () =>
      rows<{ aggregate: string }>(db, `select aggregate from financial_analysis_by_month($1, $2::date, $3::date)`, [fx.companyId, FROM, TO]),
    );
    const kept = wanted.filter((code) => all.some((row) => row.aggregate === code));
    expect(kept.length).toBeGreaterThanOrEqual(2);
    const full = await answer(`${MONTHLY} from financial_analysis_by_month($1, $2::date, $3::date) where aggregate = any($4::text[])`, [
      fx.companyId,
      FROM,
      TO,
      kept,
    ]);
    const named = await answer(`${MONTHLY} from financial_analysis_by_month($1, $2::date, $3::date, $4::text[])`, [fx.companyId, FROM, TO, kept]);
    expect(full.length).toBe(12 * kept.length);
    expect(named).toEqual(full);

    const tookAll = await timed(`select * from financial_analysis_by_month($1, $2::date, $3::date)`, [fx.companyId, FROM, TO]);
    const tookNamed = await timed(`select * from financial_analysis_by_month($1, $2::date, $3::date, $4::text[])`, [fx.companyId, FROM, TO, kept]);
    expect(tookNamed, `all ${Math.round(tookAll)} ms, named ${Math.round(tookNamed)} ms`).toBeLessThan(tookAll);
  }, 300_000);

  it('gives financial_analysis() the rows it gave, over a month, a quarter, the year and a day', async () => {
    for (const [from, to] of [
      ['2026-03-01', '2026-03-31'],
      ['2026-04-01', '2026-06-30'],
      [FROM, TO],
      ['2026-07-14', '2026-07-14'],
      ['2027-01-01', '2027-01-31'],
    ]) {
      const read = (fn: string) =>
        answer(`select aggregate, amount::text, accounts, source from ${fn}($1, $2::date, $3::date)`, [fx.companyId, from, to]);
      expect(await read('financial_analysis'), `${from} to ${to}`).toEqual(await read('financial_analysis_before'));
    }
  }, 300_000);
});
