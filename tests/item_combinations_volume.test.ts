import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, freshDatabase, readMigration, rows } from './helpers/db.js';
import { newCompany, type Fixture } from './helpers/factory.js';
import { newMember } from './helpers/integrity.js';
import { matchingBooks } from './helpers/matching-books.js';

// `combination_subsets()`, and `suggest_item_combinations()` that asks it
// about every open line, on a company of thousands of open lines.
//
// `tests/item_matching.test.ts` says what a combination is, rule by rule.
// This file says the walk of `20261204071812` finds the subsets the walk
// before it found, in the same order, and finds them several times sooner.
//
// The definitions before it are the ones in the catalogue of a database
// built without that migration, copied under a name ending in `_before`, the
// one calling the other, in this test's database only; the migration is then
// applied on top.
//
// A walk that ends within its bound of 20 000 steps gives the same subsets
// in both definitions. A walk the earlier definition stopped at that bound
// may now reach subsets it did not: there, every proposal said before is
// still said. A search among thirteen candidates or fewer never reaches the
// bound, and gives the same rows.
//
// The books are `matchingBooks()` of `tests/helpers/matching-books.ts`.
// `EKWO_ITEM_COMBINATIONS_INVOICES` raises the invoices of each party on a
// workstation: at 10 (8 330 open lines), the earlier definition takes 4.9 s
// and this one 1.6 s; at 15 (12 250), 14 s and 3.7 s.

const MIGRATION = '20261204071812_a_combination_walk_leaves_a_branch_with_no_answer.sql';

/** The functions copied, in the order their copies are made. */
const COPIED = ['combination_subsets', 'suggest_item_combinations'];

/** Invoices of each party; two thirds as many payments. */
const INVOICES = Number(process.env['EKWO_ITEM_COMBINATIONS_INVOICES'] ?? 10);
/**
 * How many times faster than the earlier definition the new one must answer, on the same
 * machine in the same run. No bound in milliseconds: a busy machine crosses one with nothing
 * wrong.
 */
const FASTER = 2;

let db: PGlite;
let fx: Fixture;
let accountant: string;

type Proposal = {
  proposal_id: string;
  ordinal: number;
  line_id: string;
  difference: string;
};

beforeAll(async () => {
  db = await freshDatabase({ withoutMigrations: [MIGRATION] });
  const definitions = await rows<{ definition: string }>(
    db,
    `select pg_get_functiondef(p.oid) as definition
       from pg_proc p
      where p.proname = any($1::text[])
      order by array_position($1::text[], p.proname::text)`,
    [COPIED],
  );
  expect(definitions).toHaveLength(COPIED.length);
  for (const { definition } of definitions) {
    let copy = definition;
    for (const name of COPIED) copy = copy.replace(new RegExp(`\\b${name}\\(`, 'g'), `${name}_before(`);
    await db.exec(copy);
  }
  await db.exec(await readMigration(db, MIGRATION));

  fx = await newCompany(db);
  accountant = await newMember(db, fx.companyId, 'accountant');
  await db.query(`select set_config('t.company', $1, false)`, [fx.companyId]);
  await db.exec(matchingBooks(INVOICES));
}, 600_000);

afterAll(async () => {
  await db?.close();
});

describe('combination_subsets(), the walk', () => {
  // Generated from a fixed seed: up to thirteen amounts to the cent or to the
  // quarter, a target, a tolerance, a least number of lines and a most number
  // of subsets. Thirteen items have fewer than 20 000 steps to walk.
  const SEARCHES = `
    with s as (
      select g,
             array(select round((1 + floor(('x' || substr(md5('a' || g || ':' || k), 1, 8))::bit(32)::bigint / 4294967296.0 * case when g % 2 = 0 then 12000 else 480 end))
                                / case when g % 2 = 0 then 100 else 4 end, 2)
                     from generate_series(1, 2 + g % 12) k) as amounts,
             round((5 + ('x' || substr(md5('t' || g), 1, 8))::bit(32)::bigint / 4294967296.0 * 400)::numeric, 2) as target,
             (g % 3)::numeric / 2 as tolerance,
             1 + g % 3 as min_lines,
             1 + g % 4 as max_results
      from generate_series(1, 3000) g
    )
    select g,
           array(select x::text from %I(amounts, target, tolerance, min_lines, max_results) with ordinality u(x, n) order by n) as found
    from s order by g`;

  it('finds the subsets the earlier walk found, in its order, wherever that walk ended', async () => {
    const before = await rows<{ g: number; found: string[] }>(db, SEARCHES.replace('%I', 'combination_subsets_before'));
    const now = await rows<{ g: number; found: string[] }>(db, SEARCHES.replace('%I', 'combination_subsets'));
    // Searches worth comparing: many of them find something.
    expect(before.filter((s) => s.found.length > 0).length).toBeGreaterThan(500);
    expect(now).toEqual(before);
  }, 300_000);

  it('a long walk with nothing to find ends with nothing, as it did', async () => {
    // Thirty items of 3.00 and a target of 100.00: no subset, and every
    // branch walked to the bound before.
    const sql = (fn: string) => `select count(*)::integer as count from ${fn}(array_fill(3.00::numeric, array[30]), 100.00, 0, 2, 3)`;
    expect((await rows<{ count: number }>(db, sql('combination_subsets_before')))[0]?.count).toBe(0);
    const started = performance.now();
    expect((await rows<{ count: number }>(db, sql('combination_subsets')))[0]?.count).toBe(0);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it('a long walk with something to find finds the same first subset', async () => {
    // Twelve items, the subset that settles the target at the end: the walk
    // goes through the subsets of the first nine before it.
    const amounts = `array[${Array.from({ length: 12 }, (_, k) => (k < 9 ? '7.00' : `${112 + k}.00`)).join(', ')}]::numeric[]`;
    const sql = (fn: string) =>
      `select array(select x::text from ${fn}(${amounts}, 244.00, 0, 2, 1) x) as found`;
    const before = await rows<{ found: string[] }>(db, sql('combination_subsets_before'));
    const now = await rows<{ found: string[] }>(db, sql('combination_subsets'));
    expect(before[0]?.found).toEqual(['{10,12}']);
    expect(now).toEqual(before);
  });
});

describe(`suggest_item_combinations() on ${INVOICES} invoices for each of 490 parties`, () => {
  it('says what the earlier definition said, several times sooner', async () => {
    const startedBefore = performance.now();
    const before = await asUser(db, accountant, () =>
      rows<Proposal>(db, `select * from suggest_item_combinations_before($1)`, [fx.companyId]),
    );
    const tookBefore = performance.now() - startedBefore;
    const startedNow = performance.now();
    const now = await asUser(db, accountant, () =>
      rows<Proposal>(db, `select * from suggest_item_combinations($1)`, [fx.companyId]),
    );
    const tookNow = performance.now() - startedNow;
    expect(tookNow * FASTER, `earlier ${Math.round(tookBefore)} ms, now ${Math.round(tookNow)} ms`).toBeLessThan(tookBefore);
    expect(before.length).toBeGreaterThan(1_000);

    // How many candidates each line was searched among: the lines of the
    // other side of its party on its account, forty at most.
    const searched = await asUser(db, accountant, () =>
      rows<{ line_id: string; candidates: number }>(
        db,
        `select o.line_id, least(count(c.line_id), 40)::integer as candidates
           from matchable_lines($1) o
           join matchable_lines($1) c on c.party = o.party and c.account_id = o.account_id and c.side <> o.side
          group by o.line_id`,
        [fx.companyId],
      ),
    );
    const candidates = new Map(searched.map((s) => [s.line_id, s.candidates]));
    const byLine = (found: Proposal[]) => {
      const lines = new Map<string, string[]>();
      for (const p of found) lines.set(p.line_id, [...(lines.get(p.line_id) ?? []), JSON.stringify(p)]);
      return lines;
    };
    const linesBefore = byLine(before);
    const linesNow = byLine(now);

    let same = 0;
    for (const line of new Set([...linesBefore.keys(), ...linesNow.keys()])) {
      const was = linesBefore.get(line) ?? [];
      const is = linesNow.get(line) ?? [];
      if ((candidates.get(line) ?? 0) <= 13) {
        // A walk that never reaches its bound: the same rows.
        expect(is, line).toEqual(was);
        same += 1;
      } else {
        // A walk the earlier definition may have stopped: every exact
        // proposal said before is still said.
        const exact = (found: string[]) =>
          found.map((p) => JSON.parse(p) as Proposal).filter((p) => Number(p.difference) === 0).map((p) => p.proposal_id);
        expect(exact(is), line).toEqual(expect.arrayContaining(exact(was)));
      }
    }
    expect(same).toBeGreaterThan(1_000);
  }, 600_000);
});
