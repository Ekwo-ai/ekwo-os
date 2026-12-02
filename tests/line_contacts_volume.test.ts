import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, freshDatabase, readMigration, rows } from './helpers/db.js';
import { newCompany, type Fixture } from './helpers/factory.js';
import { newMember } from './helpers/integrity.js';

// `suggest_line_contacts()` on a company of tens of thousands of contacts.
//
// `tests/line_contact.test.ts` and `tests/line_unnamed.test.ts` say what a
// candidate is, line by line. This file says the definitions of
// `20261202183000` give the same rows as the ones before them, on volume,
// and give them in under a second.
//
// The definitions before it are the ones in the catalogue of a database
// built without that migration: `name_agreement()`, `contact_candidates()`
// and `suggest_line_contacts()` are copied under a name ending in `_before`,
// each copy calling the copies, in this test's database only, and the
// migration is then applied on top. Both read the same books; every row of
// the one is a row of the other, column for column.
//
// The books are generated in SQL from a fixed seed — every value is a hash
// of its position, so every run writes the same names, amounts and dates:
// 21 700 contacts of invented names, of which a few hundred are customers and
// suppliers; their invoices and payments, open; 1 500 open lines on the
// receivable and payable accounts that name nobody, whose labels carry the
// words of a contact's name, a document's number, or the text of a motif;
// 2 000 bank lines; 3 000 documents; and motifs of every kind.
// `EKWO_LINE_CONTACTS_LINES` raises the lines that name nobody on a
// workstation: at 2 000, the previous definition takes 23 s and this one
// 0.7 s when the file runs alone.

const MIGRATION = '20261202183000_the_lines_that_name_nobody_are_weighed_together.sql';

/** The functions the migration redefines, in the order their copies are made. */
const REDEFINED = ['name_agreement', 'contact_candidates', 'suggest_line_contacts'];

/** Lines that name nobody; most of the open lines, as on the books this answers. */
const LINES = Number(process.env['EKWO_LINE_CONTACTS_LINES'] ?? 1_500);
/** What a reader waits for, at most, before the page shows the proposals. */
const BUDGET_MS = 1_000;

let db: PGlite;
let fx: Fixture;
let accountant: string;

/**
 * The books. `t.company` names the company; `h()` is the fixed sequence (a
 * hash of a label, read as a number between 0 and 1) and `w()` an invented
 * word of so many syllables, so that no real company or person is named.
 */
const BOOKS = `
create function pg_temp.h(t text) returns double precision language sql immutable as
$$ select ('x' || substr(md5(t), 1, 8))::bit(32)::bigint / 4294967296.0 $$;
create function pg_temp.w(t text, n int) returns text language sql immutable as $$
  select initcap(string_agg((array['ka','lo','mer','vin','tor','sel','bra','quin','dal','rho','zen','fi','gor','nest','ul','pra'])
         [1 + floor(pg_temp.h(t || ':' || k) * 16)::int], '' order by k))
  from generate_series(1, n) k $$;

create temp table ids as
select c.id as company, c.miscellaneous_journal_id as journal, c.currency_code as currency,
  (select id from accounts where company_id = c.id and account_type = 'asset_receivable' and reconcilable order by code limit 1) as receivable,
  (select id from accounts where company_id = c.id and account_type = 'liability_payable' and reconcilable order by code limit 1) as payable,
  (select id from accounts where company_id = c.id and account_type = 'income' order by code limit 1) as income,
  (select id from accounts where company_id = c.id and account_type = 'expense' order by code limit 1) as expense,
  (select id from accounts where company_id = c.id and account_type = 'asset_cash' order by code limit 1) as bank
from companies c where c.id = current_setting('t.company')::uuid;

-- Two words of three syllables each, and for one contact in ten a third that
-- many companies end on. 300 customers, 150 suppliers, 50 both; the rest are
-- the people and organisations a company keeps without trading with them.
insert into contacts (company_id, name, contact_type, iban)
select i.company,
       pg_temp.w('a' || g, 3) || ' ' || pg_temp.w('b' || g, 3) ||
         case when pg_temp.h('c' || g) < 0.1
              then ' ' || (array['Trading','Services','Group','Partners','Logistics','Consulting','Systems','Studio','Foods','Works'])[1 + floor(pg_temp.h('d' || g) * 10)::int]
              else '' end,
       (case when g <= 300 then 'customer' when g <= 450 then 'supplier' when g <= 500 then 'both' else 'other' end)::contact_type,
       case when g % 100 = 7 then 'XX' || lpad(g::text, 14, '0') end
from ids i, generate_series(1, 21700) g;

-- An account in another scheme than an IBAN, on a few contacts: the value of
-- the scheme is what a statement line is compared with.
update contacts set account_scheme = 'account-number', account_identifier = 'AN-' || lpad(right(iban, 6), 8, '0')
 where company_id = current_setting('t.company')::uuid and right(iban, 4)::int % 300 = 7;

create temp table numbered as
select row_number() over (order by name, id) as n, id, name, contact_type from contacts
where company_id = current_setting('t.company')::uuid;
create index on numbered (n);
create temp table party as
select row_number() over (order by n) as n, id, contact_type from numbered
where contact_type in ('customer', 'supplier', 'both');

create temp table plan as
-- 200 customers: five invoices and three payments each, of a few amounts.
select p.id as contact, i.receivable as account, i.income as other, 'debit'::text as side,
       (array[49, 120, 250, 1200, 75.5, 980, 49, 310])[1 + floor(pg_temp.h('ia' || p.n || k) * 8)::int]::numeric as amount,
       date '2026-01-01' + floor(pg_temp.h('id' || p.n || k) * 300)::int as at, 'INV-' || p.n || '-' || k as ref, null::text as label
from party p, ids i, generate_series(1, 5) k where p.contact_type in ('customer', 'both') and p.n <= 120
union all
select p.id, i.receivable, i.bank, 'credit',
       (array[49, 120, 250, 1200, 75.5, 980, 49, 310])[1 + floor(pg_temp.h('pa' || p.n || k) * 8)::int]::numeric,
       date '2026-01-01' + floor(pg_temp.h('pd' || p.n || k) * 320)::int, 'PAY-' || p.n || '-' || k, null
from party p, ids i, generate_series(1, 3) k where p.contact_type in ('customer', 'both') and p.n <= 120
union all
-- Two purchase invoices for every supplier, unpaid.
select p.id, i.payable, i.expense, 'credit',
       round((50 + pg_temp.h('qa' || p.n || k) * 3000)::numeric, 2),
       date '2026-01-01' + floor(pg_temp.h('qd' || p.n || k) * 300)::int, 'BILL-' || p.n || '-' || k, null
from party p, ids i, generate_series(1, 2) k where p.contact_type in ('supplier', 'both')
union all
-- The lines that name nobody, money in on the receivable account and out on
-- the payable one: a transfer quoting a contact's name, one in four quoting
-- the number of a document instead.
select null, case when g % 5 = 0 then i.payable else i.receivable end, i.bank,
       case when g % 5 = 0 then 'debit' else 'credit' end,
       round((10 + pg_temp.h('ua' || g) * 2000)::numeric, 2),
       date '2026-01-01' + floor(pg_temp.h('ud' || g) * 320)::int, 'BNK-' || g,
       case when g % 4 = 0 then 'Payment D-' || (1 + g % 3000)
            else 'VIR ' || (select name from numbered where n = 1 + floor(pg_temp.h('un' || g) * 21000)::int) || ' REF ' || (1000 + g) end
from ids i, generate_series(1, ${LINES}) g
union all
-- 2 000 bank lines against expenses.
select null, i.bank, i.expense, 'credit',
       round((5 + pg_temp.h('ba' || g) * 300)::numeric, 2),
       date '2026-01-01' + floor(pg_temp.h('bd' || g) * 320)::int, 'FEE-' || g, 'Card ' || g
from ids i, generate_series(1, 2000) g;

alter table plan add column entry uuid default gen_random_uuid();

insert into entries (id, company_id, journal_id, entry_date, state, currency_code, description, reference)
select p.entry, i.company, i.journal, p.at, 'draft', i.currency, coalesce(p.label, 'Item ' || p.ref), p.ref
from plan p, ids i;

insert into entry_lines (entry_id, company_id, account_id, sequence, name, debit, credit, contact_id)
select p.entry, i.company, p.account, 10, coalesce(p.label, p.ref),
       case when p.side = 'debit' then p.amount else 0 end, case when p.side = 'credit' then p.amount else 0 end, p.contact
from plan p, ids i
union all
select p.entry, i.company, p.other, 20, coalesce(p.label, p.ref),
       case when p.side = 'credit' then p.amount else 0 end, case when p.side = 'debit' then p.amount else 0 end, null
from plan p, ids i;

select count(post_entry(entry)) from (select entry from plan order by at, entry) x;

-- 3 000 documents of the parties, sales and purchases, numbered.
insert into documents (company_id, doc_type, contact_id, number, document_date, state, currency_code)
select i.company, (case when g % 3 = 0 then 'purchase_invoice' else 'sale_invoice' end)::doc_type,
       (select id from party where n = 1 + (g % 500)), 'D-' || g, date '2026-01-01' + (g % 300), 'draft', i.currency
from ids i, generate_series(1, 3000) g;

-- Motifs of every kind a line can meet: a word of a name, a whole label, an
-- amount range; and an account learned on a contact, for a statement line.
insert into contact_patterns (company_id, contact_id, kind, value, source, usage_count, success_count, confidence)
select i.company, n.id, 'description_keyword', lower(split_part(n.name, ' ', 1)), 'learned', 4, 3, 0.750
from ids i join numbered n on n.n % 700 = 3;
insert into contact_patterns (company_id, contact_id, kind, value, source, usage_count, success_count, confidence)
select i.company, p.id, 'name_variation', x.label, 'learned', 2, 2, 0.900
from ids i
join (select row_number() over (order by label) as n, label from plan where label like 'VIR %' order by label limit 25) x on true
join party p on p.n = 30 + x.n;
insert into contact_patterns (company_id, contact_id, kind, amount_min, amount_max, currency_code, source, usage_count, success_count, confidence)
select i.company, p.id, 'amount_range', 100 + p.n, 140 + p.n, i.currency, 'learned', 5, 4, 0.700
from ids i join party p on p.n <= 12;
insert into contact_patterns (company_id, contact_id, kind, value, source, usage_count, success_count, confidence)
select i.company, p.id, 'counterparty_account', 'XX99 0000 0000 ' || lpad(p.n::text, 4, '0'), 'learned', 1, 1, 0.600
from ids i join party p on p.n <= 20;

analyze;
`;

/**
 * A row as text, the words a sentence says a name shares put in alphabetical
 * order: the earlier definition listed them in the order of a hash table,
 * which its plan chose; the new one in the order of the name's words. The
 * words are the same, and so is everything else.
 */
function asText(row: unknown): string {
  return JSON.stringify(row).replace(/shares (.+?) with /g, (_, words: string) => `shares ${words.split(', ').sort().join(', ')} with `);
}

/** Every row of a call, as text, sorted: two definitions agree when these are equal. */
async function answer(sql: string, params: unknown[]): Promise<string[]> {
  const found = await asUser(db, accountant, () => rows(db, sql, params));
  return found.map(asText).sort();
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

describe(`suggest_line_contacts() on 21 700 contacts and ${LINES} lines that name nobody`, () => {
  it('proposes exactly the rows the previous definition proposed, for every line', async () => {
    const before = await answer(`select * from suggest_line_contacts_before($1)`, [fx.companyId]);
    const now = await answer(`select * from suggest_line_contacts($1)`, [fx.companyId]);
    // The data is worth comparing on: tens of thousands of rows, every kind of
    // evidence a line can carry, names capped among several and names alone.
    expect(before.length).toBeGreaterThan(20_000);
    const all = before.join('\n');
    for (const method of ['"name"', '"document"', '"pattern:description_keyword"', '"pattern:name_variation"', '"pattern:amount_range"']) {
      expect(all).toContain(`"method":${method}`);
    }
    expect(all).toContain('contacts by name');
    expect(new Set(before.map((row) => (JSON.parse(row) as { line_id: string }).line_id)).size).toBeGreaterThan(LINES / 2);
    expect(now).toEqual(before);
  }, 300_000);

  it('and for the lines asked for by id', async () => {
    const ids = (
      await rows<{ id: string }>(
        db,
        `select l.id from entry_lines l join accounts a on a.id = l.account_id
          where l.company_id = $1 and l.contact_id is null and a.account_type in ('asset_receivable', 'liability_payable')
          order by md5(l.name), l.id limit 150`,
        [fx.companyId],
      )
    ).map((row) => row.id);
    const before = await answer(`select * from suggest_line_contacts_before($1, $2::uuid[])`, [fx.companyId, ids]);
    expect(before.length).toBeGreaterThan(1_000);
    const nowIds = await answer(`select * from suggest_line_contacts($1, $2::uuid[])`, [fx.companyId, ids]);
    expect(nowIds).toEqual(before);
  }, 300_000);

  it(`answers in under ${BUDGET_MS} ms`, async () => {
    // What is held to the budget is the processor time the function takes in
    // this process, where the database runs: every row computed, sorted and
    // counted, none handed to JavaScript. Another test running beside this
    // one lengthens the wall clock — about twice over while the whole suite
    // runs — and not that. The best of three calls; the wall clock is said
    // beside it, and so is the time of receiving every row.
    const times: Array<{ cpu: number; wall: number }> = [];
    for (let run = 0; run < 3; run += 1) {
      const cpu = process.cpuUsage();
      const started = performance.now();
      const [counted] = await asUser(db, accountant, () =>
        rows<{ count: number }>(db, `select count(*)::integer as count from suggest_line_contacts($1)`, [fx.companyId]),
      );
      const used = process.cpuUsage(cpu);
      times.push({ cpu: (used.user + used.system) / 1000, wall: performance.now() - started });
      expect(counted?.count).toBeGreaterThan(20_000);
    }
    const started = performance.now();
    await asUser(db, accountant, () => rows(db, `select * from suggest_line_contacts($1)`, [fx.companyId]));
    const received = performance.now() - started;
    const best = times.reduce((a, b) => (b.cpu < a.cpu ? b : a));
    expect(
      best.cpu,
      `${Math.round(best.cpu)} ms of processor, ${Math.round(best.wall)} ms of wall clock; every row received in ${Math.round(received)} ms`,
    ).toBeLessThan(BUDGET_MS);
  }, 300_000);
});

describe('contact_candidates(), the one scoring, asked about one line', () => {
  it('gives a statement line the rows it gave, account, motif and name alike', async () => {
    // Statement lines of every shape: an account recorded on a contact or
    // learned by a motif, written with or without spaces; the name of a
    // contact; a number of a document; a text that reaches nobody.
    const facts = await rows<{ name: string; account: string | null; amount: string }>(
      db,
      `select n.name, case when n.n % 3 = 0 then c.iban end as account, (10 + n.n % 400)::numeric as amount
         from numbered n join contacts c on c.id = n.id where n.n % 97 = 1
       union all
       select 'Transfer', c.account_identifier, 75 from contacts c
        where c.company_id = $1 and c.account_scheme = 'account-number'
       union all
       select 'Transfer ' || p.value, p.value, 120 from contact_patterns p where p.kind = 'counterparty_account'
       union all
       select 'Payment D-' || g, null, 99 from generate_series(1, 3000, 211) g
       union all
       select 'nothing to see', null, 1`,
      [fx.companyId],
    );
    expect(facts.length).toBeGreaterThan(200);
    expect(facts.filter((fact) => fact.account?.startsWith('AN-')).length).toBeGreaterThan(5);
    for (const types of [null, '{sale_invoice,sale_credit_note}', '{purchase_invoice}']) {
      const call = (fn: string) =>
        `select * from ${fn}($1, 'the statement', $2, $2, $2, $3, $4, (select currency_code from companies where id = $1), $5::doc_type[])`;
      for (const fact of facts) {
        const params = [fx.companyId, fact.name, fact.account, fact.amount, types];
        const before = await asUser(db, accountant, () => rows(db, call('contact_candidates_before'), params));
        const now = await asUser(db, accountant, () => rows(db, call('contact_candidates'), params));
        // The order is part of the answer: best first, as before; rows of one
        // score and one kind of evidence come in no promised order.
        const rank = (r: Array<Record<string, unknown>>) => r.map((row) => `${String(row['score'])}|${String(row['method'])}`);
        expect(rank(now)).toEqual(rank(before));
        if (fact.account !== null) expect(before.some((row) => row['method'] === 'account'), fact.account).toBe(true);
        expect(now.map(asText).sort()).toEqual(before.map(asText).sort());
      }
    }
  }, 300_000);
});

describe('name_agreement(), the score of a name', () => {
  it('scores every pair a line and a contact make as it did', async () => {
    const differ = await rows<{ count: number; pairs: number }>(
      db,
      `with lines as (
         select l.name, significant_words(l.name, 4) as words
           from entry_lines l where l.company_id = $1 and l.contact_id is null and l.name like 'VIR %'
       ),
       pairs as (
         select distinct l.name as text, l.words, c.name, significant_words(c.name, 4) as name_words
           from lines l
           cross join lateral unnest(l.words) as lw(word)
           join (select k.name, kw.word from contacts k cross join lateral unnest(k.name_words) as kw(word)
                  where k.company_id = $1) c on c.word = lw.word
       )
       select count(*)::integer as count, (select count(*)::integer from pairs) as pairs
         from pairs p
        where name_agreement(p.text, p.words, p.name, p.name_words)
              is distinct from name_agreement_before(p.text, p.words, p.name, p.name_words)`,
      [fx.companyId],
    );
    expect(differ[0]?.pairs).toBeGreaterThan(20_000);
    expect(differ[0]?.count).toBe(0);
  }, 300_000);

  it('and every shape of list, empty, repeated or holding a null', async () => {
    const lists = ['{}', '{alpha}', '{alpha,beta}', '{beta,alpha,alpha}', '{alpha,NULL}', '{NULL}', '{gamma,delta,alpha}', null];
    const texts = [null, '', 'alpha', 'Alpha Beta', 'gamma'];
    for (const words of lists)
      for (const nameWords of lists)
        for (const text of texts) {
          const [row] = await rows<{ now: string | null; before: string | null }>(
            db,
            `select name_agreement($1, $2::text[], 'Alpha Beta', $3::text[])::text as now,
                    name_agreement_before($1, $2::text[], 'Alpha Beta', $3::text[])::text as before`,
            [text, words, nameWords],
          );
          expect(row?.now, `${String(text)} ${String(words)} ${String(nameWords)}`).toBe(row?.before);
        }
  });
});
