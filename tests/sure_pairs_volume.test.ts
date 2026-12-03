import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, freshDatabase, readMigration, rows } from './helpers/db.js';
import { newCompany, type Fixture } from './helpers/factory.js';
import { newMember } from './helpers/integrity.js';

// `suggest_sure_pairs()` on a company of thousands of open lines.
//
// `tests/sure_pairs.test.ts` says what a sure pair is, rule by rule. This
// file says the definitions of `20261203070000` give the same rows as the
// ones before them, on volume, and give them several times sooner.
//
// The definitions before it are the ones in the catalogue of a database
// built without that migration: `matchable_lines()` and
// `suggest_sure_pairs()` are copied under a name ending in `_before`, the one
// calling the other, in this test's database only, and the migration is then
// applied on top. Both read the same books; every row of the one is a row of
// the other, column for column and in the same order.
//
// The books are generated in SQL from a fixed seed — every value is a hash of
// its position, so every run writes the same amounts and dates: 21 700
// contacts, of which 300 customers and 150 suppliers, and 40 branches of
// customers that are one party with them; for each party its invoices, of a
// few recurring amounts, half of them issued as documents, and payments of
// the same amounts, most of them quoting the number of an invoice.
// `EKWO_SURE_PAIRS_INVOICES` raises the invoices of each party on a
// workstation: at 15 (11 250 open lines), the previous definition takes 11 s
// and this one 0.3 s; at 30 (22 500), 47 s and 0.9 s.

const MIGRATION = '20261203070000_sure_pairs_are_weighed_within_their_group.sql';

/** The functions the migration redefines, in the order their copies are made. */
const REDEFINED = ['matchable_lines', 'suggest_sure_pairs'];

/** Invoices of each party; two thirds as many payments. */
const INVOICES = Number(process.env['EKWO_SURE_PAIRS_INVOICES'] ?? 10);
/**
 * How many times faster than the earlier definition the new one must answer, on the same
 * machine in the same run. Measured above thirty on a quiet machine. No bound in
 * milliseconds: a busy machine crosses one with nothing wrong.
 */
const FASTER = 5;

let db: PGlite;
let fx: Fixture;
let accountant: string;

/**
 * The books. `t.company` names the company; `h()` is the fixed sequence (a
 * hash of a label, read as a number between 0 and 1). Names are numbers, so
 * that no real company or person is named.
 */
const BOOKS = `
create function pg_temp.h(t text) returns double precision language sql immutable as
$$ select ('x' || substr(md5(t), 1, 8))::bit(32)::bigint / 4294967296.0 $$;

create temp table ids as
select c.id as company, c.miscellaneous_journal_id as journal, c.currency_code as currency,
  (select id from accounts where company_id = c.id and account_type = 'asset_receivable' and reconcilable order by code limit 1) as receivable,
  (select id from accounts where company_id = c.id and account_type = 'liability_payable' and reconcilable order by code limit 1) as payable,
  (select id from accounts where company_id = c.id and account_type = 'income' order by code limit 1) as income,
  (select id from accounts where company_id = c.id and account_type = 'expense' order by code limit 1) as expense,
  (select id from accounts where company_id = c.id and account_type = 'asset_cash' order by code limit 1) as bank
from companies c where c.id = current_setting('t.company')::uuid;

insert into contacts (company_id, name, contact_type)
select i.company, 'Contact ' || lpad(g::text, 5, '0'),
       (case when g <= 300 then 'customer' when g <= 450 then 'supplier' else 'other' end)::contact_type
from ids i, generate_series(1, 21700) g;

-- 40 branches, each under one of the first customers: one party with it.
insert into contacts (company_id, name, contact_type, parent_id)
select i.company, 'Branch ' || lpad(g::text, 3, '0'), 'customer',
       (select id from contacts where company_id = i.company and name = 'Contact ' || lpad((1 + g % 20)::text, 5, '0'))
from ids i, generate_series(1, 40) g;

create temp table party as
select row_number() over (order by name) as n, id, contact_type from contacts
where company_id = current_setting('t.company')::uuid and contact_type <> 'other';

-- Invoices of a few recurring amounts, and payments of the same amounts, most
-- of them quoting the number of one of the party's invoices.
create temp table plan as
select p.id as contact,
       case when p.contact_type = 'customer' then i.receivable else i.payable end as account,
       case when p.contact_type = 'customer' then i.income else i.expense end as other,
       case when p.contact_type = 'customer' then 'debit' else 'credit' end as side,
       (array[49, 120, 250, 1200, 75.5, 980, 49, 310])[1 + floor(pg_temp.h('ia' || p.n || k) * 8)::int]::numeric as amount,
       date '2026-01-01' + floor(pg_temp.h('id' || p.n || k) * 300)::int as at,
       'INV-' || p.n || '-' || k as ref, true as invoice
from party p, ids i, generate_series(1, ${INVOICES}) k
union all
select p.id,
       case when p.contact_type = 'customer' then i.receivable else i.payable end, i.bank,
       case when p.contact_type = 'customer' then 'credit' else 'debit' end,
       (array[49, 120, 250, 1200, 75.5, 980, 49, 310])[1 + floor(pg_temp.h('pa' || p.n || k) * 8)::int]::numeric,
       date '2026-01-01' + floor(pg_temp.h('pd' || p.n || k) * 320)::int,
       case when pg_temp.h('pr' || p.n || k) < 0.6
            then 'INV-' || p.n || '-' || (1 + floor(pg_temp.h('pk' || p.n || k) * ${INVOICES})::int)
            else 'PAY-' || p.n || '-' || k end,
       false
from party p, ids i, generate_series(1, ${INVOICES} * 2 / 3) k;

alter table plan add column entry uuid default gen_random_uuid();

insert into entries (id, company_id, journal_id, entry_date, state, currency_code, description, reference)
select p.entry, i.company, i.journal, p.at, 'draft', i.currency, 'Item ' || p.ref, p.ref from plan p, ids i;

insert into entry_lines (entry_id, company_id, account_id, sequence, name, debit, credit, contact_id)
select p.entry, i.company, p.account, 10, p.ref,
       case when p.side = 'debit' then p.amount else 0 end, case when p.side = 'credit' then p.amount else 0 end, p.contact
from plan p, ids i
union all
select p.entry, i.company, p.other, 20, p.ref,
       case when p.side = 'credit' then p.amount else 0 end, case when p.side = 'debit' then p.amount else 0 end, null
from plan p, ids i;

select count(post_entry(entry)) from (select entry from plan order by at, entry) x;

-- Half of the invoices issued as documents, posted with their entry: the
-- shape a company being loaded arrives in, written here without the guards
-- that keep a document from being born posted.
set session_replication_role = replica;
insert into documents (company_id, doc_type, contact_id, number, document_date, state, currency_code, entry_id, language)
select i.company, (case when p.side = 'debit' then 'sale_invoice' else 'purchase_invoice' end)::doc_type,
       p.contact, p.ref, p.at, 'posted', i.currency, p.entry, 'en'
from plan p, ids i
where p.invoice and pg_temp.h('doc' || p.ref) < 0.5;
set session_replication_role = origin;

analyze;
`;

/** Every row of a call, as text, in the order it came: two definitions agree when these are equal. */
async function answer(sql: string, params: unknown[]): Promise<string[]> {
  const found = await asUser(db, accountant, () => rows(db, sql, params));
  return found.map((row) => JSON.stringify(row));
}

beforeAll(async () => {
  db = await freshDatabase({ withoutMigrations: [MIGRATION] });
  // The definitions of the catalogue before the migration, copied under a
  // name of their own, each calling the copies of the others.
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
  await db.exec(BOOKS);
}, 600_000);

afterAll(async () => {
  await db?.close();
});

describe(`suggest_sure_pairs() on ${INVOICES} invoices for each of 490 parties`, () => {
  it('says exactly the pairs the previous definition said, in its order, several times sooner', async () => {
    const startedBefore = performance.now();
    const before = await answer(`select * from suggest_sure_pairs_before($1)`, [fx.companyId]);
    const tookBefore = performance.now() - startedBefore;
    const startedNow = performance.now();
    const now = await answer(`select * from suggest_sure_pairs($1)`, [fx.companyId]);
    const tookNow = performance.now() - startedNow;
    // Both definitions timed here, one after the other.
    expect(tookNow * FASTER, `earlier ${Math.round(tookBefore)} ms, now ${Math.round(tookNow)} ms`).toBeLessThan(tookBefore);
    // The data is worth comparing on: thousands of pairs, every kind of
    // evidence the amounts and the documents give, branches among the parties.
    expect(before.length).toBeGreaterThan(1_000);
    const all = before.join('\n');
    for (const evidence of ['same_document', 'unique_amount', 'recurring_in_date_order']) {
      expect(all).toContain(`"evidence":"${evidence}"`);
    }
    expect(now).toEqual(before);
  }, 300_000);

  it('and for one party, a branch and its parent alike', async () => {
    const asked = await rows<{ id: string }>(
      db,
      `select id from contacts
        where company_id = $1 and (name like 'Branch %' or name in ('Contact 00001', 'Contact 00005', 'Contact 00350'))
        order by name limit 8`,
      [fx.companyId],
    );
    expect(asked).toHaveLength(8);
    for (const { id } of asked) {
      const before = await answer(`select * from suggest_sure_pairs_before($1, $2)`, [fx.companyId, id]);
      expect(before.length, id).toBeGreaterThan(0);
      expect(await answer(`select * from suggest_sure_pairs($1, $2)`, [fx.companyId, id])).toEqual(before);
    }
  }, 300_000);
});

describe('matchable_lines(), the lines a pair is made of', () => {
  it('reads every line as it did, the party of a branch included', async () => {
    const sql = (fn: string) => `select * from ${fn}($1) order by line_id`;
    const before = await answer(sql('matchable_lines_before'), [fx.companyId]);
    expect(before.length).toBeGreaterThan(5_000);
    const branches = await rows<{ count: number }>(
      db,
      `select count(*)::integer as count from matchable_lines($1) m join contacts k on k.id = m.party
        where exists (select 1 from contacts b where b.parent_id = k.id)`,
      [fx.companyId],
    );
    expect(branches[0]?.count).toBeGreaterThan(0);
    expect(await answer(sql('matchable_lines'), [fx.companyId])).toEqual(before);
  }, 300_000);
});
