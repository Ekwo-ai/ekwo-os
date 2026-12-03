import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, freshDatabase, readMigration, rows } from './helpers/db.js';
import { newCompany, type Fixture } from './helpers/factory.js';
import { newMember } from './helpers/integrity.js';
import { volumeBooks } from './helpers/volume-books.js';

// `suggest_line_contacts()` on a company of tens of thousands of contacts.
//
// `tests/line_contact.test.ts` and `tests/line_unnamed.test.ts` say what a
// candidate is, line by line. This file says the definitions of
// `20261202201500` give the same rows as the ones before them, on volume,
// and give them several times sooner.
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

const MIGRATION = '20261202201500_the_lines_that_name_nobody_are_weighed_together.sql';

/** The functions the migration redefines, in the order their copies are made. */
const REDEFINED = ['name_agreement', 'contact_candidates', 'suggest_line_contacts'];

/** Lines that name nobody; most of the open lines, as on the books this answers. */
const LINES = Number(process.env['EKWO_LINE_CONTACTS_LINES'] ?? 1_500);
/**
 * How many times faster than the earlier definition the new one must answer, on the same
 * machine in the same run. Measured above twenty on a quiet machine. No bound in
 * milliseconds: a busy machine crosses one with nothing wrong, and the suite turns red on a
 * change that touches no contact.
 */
const FASTER = 5;

let db: PGlite;
let fx: Fixture;
let accountant: string;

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
  await db.exec(volumeBooks(LINES));
}, 600_000);

afterAll(async () => {
  await db?.close();
});

describe(`suggest_line_contacts() on 21 700 contacts and ${LINES} lines that name nobody`, () => {
  it('proposes exactly the rows the previous definition proposed, for every line', async () => {
    const startedBefore = performance.now();
    const before = await answer(`select * from suggest_line_contacts_before($1)`, [fx.companyId]);
    const tookBefore = performance.now() - startedBefore;
    const startedNow = performance.now();
    const now = await answer(`select * from suggest_line_contacts($1)`, [fx.companyId]);
    const tookNow = performance.now() - startedNow;
    // The same rows, several times sooner: both definitions timed here, one after the other.
    expect(tookNow * FASTER, `earlier ${Math.round(tookBefore)} ms, now ${Math.round(tookNow)} ms`).toBeLessThan(tookBefore);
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
