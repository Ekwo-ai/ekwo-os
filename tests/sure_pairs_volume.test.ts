import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, freshDatabase, readMigration, rows } from './helpers/db.js';
import { newCompany, type Fixture } from './helpers/factory.js';
import { newMember } from './helpers/integrity.js';
import { volumeBooks } from './helpers/volume-books.js';

// `suggest_sure_pairs()` on a company of tens of thousands of contacts and
// thousands of open lines.
//
// `tests/sure_pairs.test.ts` says what a sure pair is, rule by rule. This
// file says the definitions of `20261203080000` give the same rows as the
// ones before them, on volume, and give them several times sooner.
//
// The definitions before it are the ones in the catalogue of a database
// built without that migration: `matchable_lines()` and
// `suggest_sure_pairs()` are copied under a name ending in `_before`, the
// one calling the other's copy, in this test's database only, and the
// migration is then applied on top. Both read the same books; every row of
// the one is a row of the other, column for column, in the same order.
//
// The books are those of `tests/helpers/volume-books.ts`, and on top of them,
// from the same fixed seed: a year of monthly subscriptions of 300 customers
// and their payments, the last month unpaid; the first bill of one supplier in
// two, paid for its amount; invoices paid under their number; and reversals
// of bills, posted with the trigger that matches them switched off, so that
// they stay open; and three customers made branches of a fourth. About
// 5 900 open lines, 2 500 sure pairs, every evidence.

const MIGRATION = '20261203080000_sure_pairs_are_weighed_together.sql';

/** The functions the migration redefines, in the order their copies are made. */
const REDEFINED = ['matchable_lines', 'suggest_sure_pairs'];

/**
 * How many times faster than the earlier definition the new one must answer, on the same
 * machine in the same run. Measured at twenty-five on a quiet machine. No bound in milliseconds: a busy machine crosses one with
 * nothing wrong.
 */
const FASTER = 5;

const SURE = `
-- Same document: a sale document on the first invoice of one customer in
-- three, and a payment that quotes its number.
create temp table sd as
select p.n, e.id as entry, l.debit as amount, e.entry_date as at
  from party p join entries e on e.reference = 'INV-' || p.n || '-1'
  join entry_lines l on l.entry_id = e.id and l.sequence = 10
 where p.n % 3 = 0 and p.n <= 120;
insert into documents (company_id, doc_type, contact_id, number, document_date, state, currency_code, entry_id)
select i.company, 'sale_invoice', (select id from party where n = sd.n), 'SD-' || sd.n, sd.at, 'draft', i.currency, sd.entry
  from sd, ids i;
create temp table sdp as
select sd.*, gen_random_uuid() as pay from sd;
insert into entries (id, company_id, journal_id, entry_date, state, currency_code, description, reference)
select sdp.pay, i.company, i.journal, sdp.at + 20, 'draft', i.currency, 'Settlement', 'SD-' || sdp.n from sdp, ids i;
insert into entry_lines (entry_id, company_id, account_id, sequence, name, debit, credit, contact_id)
select sdp.pay, i.company, i.receivable, 10, 'Settlement', 0, sdp.amount, (select id from party where n = sdp.n) from sdp, ids i
union all
select sdp.pay, i.company, i.bank, 20, 'Settlement', sdp.amount, 0, null from sdp, ids i;
select count(post_entry(pay)) from (select pay from sdp order by at) x;

-- Subscriptions: every month, an invoice of one of a few amounts for each
-- trading customer, and the payment of the same amount ten days later; the
-- last month unpaid. Several lines of one amount per party: the date order.
create temp table sub as
select p.id as contact, i.receivable as account, i.income as other, 'debit'::text as side,
       (array[29, 59, 99, 149])[1 + p.n % 4]::numeric as amount,
       (date '2026-01-05' + make_interval(months => m - 1))::date as at, 'SUB-' || p.n || '-' || m as ref,
       null::uuid as reverses
  from party p, ids i, generate_series(1, 12) m where p.contact_type in ('customer', 'both') and p.n <= 300
union all
select p.id, i.receivable, i.bank, 'credit',
       (array[29, 59, 99, 149])[1 + p.n % 4]::numeric,
       (date '2026-01-15' + make_interval(months => m - 1))::date, 'SUBPAY-' || p.n || '-' || m, null
  from party p, ids i, generate_series(1, 11) m where p.contact_type in ('customer', 'both') and p.n <= 300
union all
-- The first bill of one supplier in two, paid for its amount.
select l.contact_id, l.account_id, i.bank, 'debit', l.credit, e.entry_date + 15, 'PAID-' || e.reference, null
  from entries e join entry_lines l on l.entry_id = e.id and l.sequence = 10, ids i
 where e.reference like 'BILL-%-1' and split_part(e.reference, '-', 2)::int % 2 = 0
union all
-- The second bill of one supplier in ten, undone by an entry that names it.
select l.contact_id, l.account_id, i.expense, 'debit', l.credit, e.entry_date + 3, 'REV-' || e.reference, e.id
  from entries e join entry_lines l on l.entry_id = e.id and l.sequence = 10, ids i
 where e.reference like 'BILL-%-2' and split_part(e.reference, '-', 2)::int % 10 = 0;
alter table sub add column entry uuid default gen_random_uuid();
insert into entries (id, company_id, journal_id, entry_date, state, currency_code, description, reference, reversed_entry_id)
select s.entry, i.company, i.journal, s.at, 'draft', i.currency, 'Item ' || s.ref, s.ref, s.reverses from sub s, ids i;
insert into entry_lines (entry_id, company_id, account_id, sequence, name, debit, credit, contact_id)
select s.entry, i.company, s.account, 10, s.ref,
       case when s.side = 'debit' then s.amount else 0 end, case when s.side = 'credit' then s.amount else 0 end, s.contact
  from sub s, ids i
union all
select s.entry, i.company, s.other, 20, s.ref,
       case when s.side = 'credit' then s.amount else 0 end, case when s.side = 'debit' then s.amount else 0 end, null
  from sub s, ids i;
alter table entries disable trigger entries_match_reversal_on_posting;
select count(post_entry(entry)) from (select entry from sub order by at, entry) x;
alter table entries enable trigger entries_match_reversal_on_posting;

-- Three customers are branches of a fourth, and one is the branch of a
-- branch: their lines are of one party.
update contacts set parent_id = (select id from party where n = 6) where id in (select id from party where n in (9, 12));
update contacts set parent_id = (select id from party where n = 9) where id = (select id from party where n = 15);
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
  await db.exec(SURE);
}, 600_000);

afterAll(async () => {
  await db?.close();
});

describe('suggest_sure_pairs() on 21 700 contacts and 5 900 open lines', () => {
  it('proposes exactly the pairs the previous definition proposed, in its order, several times sooner', async () => {
    const startedBefore = performance.now();
    const before = await answer(`select * from suggest_sure_pairs_before($1)`, [fx.companyId]);
    const tookBefore = performance.now() - startedBefore;
    const startedNow = performance.now();
    const now = await answer(`select * from suggest_sure_pairs($1)`, [fx.companyId]);
    const tookNow = performance.now() - startedNow;
    expect(tookNow * FASTER, `earlier ${Math.round(tookBefore)} ms, now ${Math.round(tookNow)} ms`).toBeLessThan(tookBefore);
    // The data is worth comparing on: thousands of pairs, every evidence.
    expect(before.length).toBeGreaterThan(2_000);
    for (const evidence of ['same_document', 'reversal', 'unique_amount', 'recurring_in_date_order']) {
      expect(before.join('\n')).toContain(`"evidence":"${evidence}"`);
    }
    expect(now).toEqual(before);
  }, 300_000);

  it('and the pairs of one party, and the lines the matching searches', async () => {
    const parties = (
      await rows<{ id: string }>(
        db,
        `select id from (select distinct l.contact_id as id from entry_lines l
                           where l.company_id = $1 and l.contact_id is not null order by 1 limit 36) x
         union all
         select id from party where n in (6, 9, 12, 15)`,
        [fx.companyId],
      )
    ).map((row) => row.id);
    expect(parties.length).toBe(40);
    for (const party of parties) {
      const before = await answer(`select * from suggest_sure_pairs_before($1, $2)`, [fx.companyId, party]);
      expect(await answer(`select * from suggest_sure_pairs($1, $2)`, [fx.companyId, party])).toEqual(before);
    }
    const order = 'order by line_id';
    const before = await answer(`select * from matchable_lines_before($1) ${order}`, [fx.companyId]);
    expect(before.length).toBeGreaterThan(5_000);
    expect(await answer(`select * from matchable_lines($1) ${order}`, [fx.companyId])).toEqual(before);
  }, 300_000);
});
