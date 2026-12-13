/**
 * The day a ledger line counts for a tax return, stored on the line.
 *
 * `entry_lines.declared_on` holds what a return used to work out at every read
 * — the line's tax point, or the date of its entry where it has none — so that
 * the period of a return is a range on one indexed column. These tests hold
 * the three things that make that safe:
 *
 *   - **the rule did not move.** An installation that already keeps books is
 *     upgraded with the three migrations, and every pack's golden year returns
 *     the same declaration, to the cent, before and after; a declaration filed
 *     before the upgrade does not drift after it;
 *   - **nobody types it.** The trigger derives it on every write, follows the
 *     date of a draft and the tax point a cash-basis settlement writes,
 *     replaces a value written by hand on a draft and refuses one on a posted
 *     line;
 *   - **it travels.** A company archive carries it, an archive written before
 *     it existed arrives with it derived, and one that carries a day the rule
 *     does not give is refused.
 *
 * Nothing here names a country: what is booked is each pack's own golden year.
 */

import type { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pack, PackGolden } from '../packages/cli/src/index.js';
import { exportAs, importAs, reseal, type Archive } from './helpers/company-archive.js';
import { expectError, freshDatabase, one, readMigration, replayMigration, repoRoot, rows } from './helpers/db.js';
import { newCompany, newInstanceAdmin, newUser } from './helpers/factory.js';
import { replayScenario } from './helpers/golden-scenario.js';
import { allPacks, packWhere } from './helpers/packs.js';

/** The column, its backfill, and the readers moved onto it — in order. */
const MIGRATIONS = [
  '20261005160858_a_line_says_when_it_is_declared.sql',
  '20261005160859_the_declared_day_of_lines_already_written.sql',
  '20261005160900_a_period_is_read_through_its_index.sql',
];

const FORM_TERRITORY = '20261129064500_a_form_names_the_territory_it_is_filed_in.sql';

/**
 * Published after the three, and reading `declared_lines()`: left out with
 * them, and applied after them as part of the same upgrade.
 */
const LATER = [
  '20261011160431_a_line_keeps_the_boxes_it_was_posted_in.sql',
  // Replaces vat_return() with that body, under the guard of a VAT scheme.
  '20261022110100_the_return_reads_the_vat_scheme.sql',
  // Replaces it again, choosing the form of the company's territory.
  FORM_TERRITORY,
  // And again, reading a box of another form named on a base posting.
  '20261201070000_a_sale_gives_its_base_to_two_forms.sql',
  // Renames the function and the form tables those three write, so it comes
  // after them, and the renames of 0.37.0 that follow it.
  '20261213120000_tax_return_is_the_periodic_return.sql',
  '20261213120100_statement_of_account_is_its_name.sql',
  '20261213120200_settle_from_bank_statement_is_its_name.sql',
  '20261213120300_tax_return_forms.sql',
  '20261213120400_tax_number_and_tax_category.sql',
];

/**
 * The column the seed of a pack whose form names its territory writes, added
 * before the seeds the way that migration adds it: the migration itself is
 * left out with the rest and replayed after them.
 */
async function formColumns(): Promise<string> {
  const sql = await readFile(join(repoRoot, 'supabase', 'migrations', FORM_TERRITORY), 'utf8');
  return (sql.match(/^alter table ekwo\.tax_report_templates\s+add column[\s\S]*?;$/gm) ?? []).join('\n');
}

/**
 * Published after them too, and changing on purpose which tax lines a filing
 * settles: left out, and not applied, because the upgrade under test is the
 * one that must not move what a filing settles.
 */
const SINCE = ['20261019161437_a_return_settles_what_it_carries.sql'];

const withGolden = allPacks.filter((pack) => pack.golden !== null);

interface Box {
  box: string;
  kind: string;
  amount: string;
}

/** Every return of the golden periods, exactly as the database prints it. */
/**
 * The pack's periodic return is named: a pack that carries one per territory
 * is several periodic forms to a schema from before `20261129064500`, which
 * could only tell them apart by being told.
 */
async function returnsOf(db: PGlite, companyId: string, golden: PackGolden, form: string | null): Promise<Record<string, Box[]>> {
  const out: Record<string, Box[]> = {};
  for (const period of golden.periods) {
    out[period.code] = await rows<Box>(
      db,
      `select box, kind, amount::text as amount from vat_return($1, $2::date, $3::date, $4) order by sequence, box, kind`,
      [companyId, period.from, period.to, form],
    );
  }
  return out;
}

/** The rows of each return that are a box of its own form. */
function ownBoxes(returns: Record<string, Box[]>): Record<string, Box[]> {
  return Object.fromEntries(Object.entries(returns).map(([code, boxes]) => [code, boxes.filter((b) => !b.box.includes('/'))]));
}

/** Lines whose `declared_on` is not the rule's answer — none, ever. */
async function offTheRule(db: PGlite, companyId?: string): Promise<number> {
  return (
    await one<{ n: number }>(
      db,
      `select count(*)::int as n
         from entry_lines l join entries e on e.id = l.entry_id
        where ($1::uuid is null or l.company_id = $1)
          and l.declared_on is distinct from coalesce(l.tax_point_date, e.entry_date)`,
      [companyId ?? null],
    )
  ).n;
}

// ---------------------------------------------------------------------------
// The upgrade of an installation that already keeps books
// ---------------------------------------------------------------------------

describe('an installation upgraded with books already in it', () => {
  let db: PGlite;
  const companies = new Map<string, string>();
  const before = new Map<string, Record<string, Box[]>>();
  const filings = new Map<string, { id: string; movements: unknown[] }>();
  let touchedBefore = '';

  beforeAll(async () => {
    db = await freshDatabase({ withoutMigrations: [...MIGRATIONS, ...LATER, ...SINCE], beforeSeeds: await formColumns() });
    for (const pack of withGolden) {
      const golden = pack.golden as PackGolden;
      // country-literal: every pack of the checkout books its own year, on its
      // own company, and the country is the pack's own.
      const { companyId } = await newCompany(db, {
        country: pack.manifest.country,
        name: `${golden.name} — upgraded`,
        chart: golden.chart,
        language: golden.language,
        fiscalYear: golden.fiscalYear,
      });
      await replayScenario(db, companyId, golden);
      companies.set(pack.slug, companyId);
      // A return read before `20261201070000` takes a box of another form,
      // `<form>/<box>`, for a box of its own and prints it as one. The pack
      // that names such a box requires that migration (`schema_min`), so no
      // installation reads it that way; it is set aside here.
      before.set(pack.slug, ownBoxes(await returnsOf(db, companyId, golden, pack.reportCode)));

      // A declaration that has gone before the upgrade: what it froze has to
      // be what the ledger still says after it.
      const first = golden.periods[0];
      if (pack.report !== null && first !== undefined) {
        const filing = await one<{ id: string }>(db, `select id from prepare_filing($1, $2::date, $3::date, $4)`, [
          companyId,
          first.from,
          first.to,
          pack.reportCode,
        ]);
        await db.query(`select file_filing($1, $2)`, [filing.id, `UPGRADE-${pack.slug.toUpperCase()}`]);
        filings.set(pack.slug, {
          id: filing.id,
          movements: await rows(db, `select account_id, balance::text from filing_tax_movements($1) order by 1`, [
            filing.id,
          ]),
        });
      }
    }
    touchedBefore = (
      await one<{ h: string }>(db, `select md5(string_agg(id::text || updated_at::text, ',' order by id)) as h from entry_lines`)
    ).h;

    for (const file of [...MIGRATIONS, ...LATER]) {
      await replayMigration(db, file);
    }
  }, 1_200_000);

  afterAll(async () => {
    await db?.close();
  });

  it('books something in every pack with a form, so the comparison compares figures', () => {
    expect(withGolden.length).toBeGreaterThan(0);
    // A pack with no declaration form — a country without a sales tax — has
    // nothing to compare but empty returns, and is compared all the same.
    for (const pack of withGolden.filter((p) => p.report !== null)) {
      const boxes = Object.values(before.get(pack.slug) ?? {}).flat();
      expect(boxes.length, `${pack.slug} returned nothing before the upgrade`).toBeGreaterThan(0);
    }
  });

  it.each(withGolden.map((pack) => [pack.slug, pack] as const))(
    '%s returns the same declarations after the upgrade, to the cent',
    async (slug, pack) => {
      const companyId = companies.get(slug) as string;
      expect(await returnsOf(db, companyId, pack.golden as PackGolden, pack.reportCode)).toEqual(before.get(slug));

      const filing = filings.get(slug);
      if (filing !== undefined) {
        // What the filing froze before the upgrade holds the box of another
        // form an old return printed as its own (see `ownBoxes`); it is the
        // only difference, and it is set aside the same way.
        expect(
          (await rows<{ box: string }>(db, `select * from filing_drift($1)`, [filing.id])).filter((d) => !d.box.includes('/')),
          `${slug} drifts`,
        ).toEqual([]);
        expect(
          await rows(db, `select account_id, balance::text from filing_tax_movements($1) order by 1`, [filing.id]),
        ).toEqual(filing.movements);
        expect(await rows(db, `select * from filings_touched_since($1)`, [companyId])).toEqual([]);
      }
    },
  );

  it('fills every line already written with the rule, and requires it from now on', async () => {
    expect((await one<{ n: number }>(db, `select count(*)::int as n from entry_lines`)).n).toBeGreaterThan(0);
    expect(await offTheRule(db)).toBe(0);
    const column = await one<{ required: boolean }>(
      db,
      `select attnotnull as required from pg_attribute
        where attrelid = 'ekwo.entry_lines'::regclass and attname = 'declared_on'`,
    );
    expect(column.required).toBe(true);
  });

  it('puts back every guard it lifted, and dates no line as edited', async () => {
    const off = await rows(db, `select tgrelid::regclass::text as tbl, tgname from pg_trigger where tgenabled <> 'O'`);
    expect(off).toEqual([]);
    const touchedAfter = (
      await one<{ h: string }>(db, `select md5(string_agg(id::text || updated_at::text, ',' order by id)) as h from entry_lines`)
    ).h;
    expect(touchedAfter).toBe(touchedBefore);
  });

  it('lifts the posted-line guard by its name, in the file of the backfill alone', async () => {
    for (const file of MIGRATIONS) {
      const sql = await readMigration(db, file);
      const lifted = /disable trigger entry_lines_guard_posted;/.test(sql);
      expect(lifted, file).toBe(file === MIGRATIONS[1]);
    }
    // Lifted by name, and only by name: no blanket switch in the backfill.
    const backfill = await readMigration(db, MIGRATIONS[1] as string);
    expect(backfill).not.toMatch(/disable trigger (all|user)\b/);
  });
});

// ---------------------------------------------------------------------------
// Written by the engine, never by hand
// ---------------------------------------------------------------------------

describe('the day a line counts, as the engine writes it', () => {
  // A pack whose golden year settles a tax that falls due on collection: the
  // one case where the tax point of a line is not the day of its document.
  const pack: Pack = packWhere(
    'books a tax due on collection in its golden year',
    (p) =>
      p.golden !== null &&
      p.taxes.some(
        (t) => t.cash_basis && (p.golden as PackGolden).documents.some((d) => d.lines.some((l) => l.tax === t.code)),
      ),
  );
  const golden = pack.golden as PackGolden;
  let db: PGlite;
  let companyId: string;

  beforeAll(async () => {
    db = await freshDatabase();
    ({ companyId } = await newCompany(db, {
      country: pack.manifest.country,
      name: golden.name,
      chart: golden.chart,
      language: golden.language,
      fiscalYear: golden.fiscalYear,
    }));
    await replayScenario(db, companyId, golden);
  }, 300_000);

  afterAll(async () => {
    await db?.close();
  });

  it('is the rule on every line the engine wrote', async () => {
    expect(await offTheRule(db, companyId)).toBe(0);
    const boxed = await one<{ n: number; dated: number }>(
      db,
      `select count(*)::int as n, count(declared_on)::int as dated
         from entry_lines where company_id = $1 and declaration_box is not null`,
      [companyId],
    );
    expect(boxed.n).toBeGreaterThan(0);
    expect(boxed.dated).toBe(boxed.n);
  });

  it('follows the tax point a cash-basis settlement writes, day for day', async () => {
    // The transfers `settle_cash_basis_tax()` posts when a document is paid:
    // a later entry of the same document, whose lines carry the day of the
    // payment as their tax point.
    const transfers = await rows<{ tax_point: string; declared: string; entry_date: string; invoiced: string }>(
      db,
      `select l.tax_point_date::text as tax_point, l.declared_on::text as declared,
              e.entry_date::text as entry_date, o.entry_date::text as invoiced
         from entry_lines l
         join entries e on e.id = l.entry_id
         join documents d on d.id = e.document_id and d.entry_id <> e.id
         join entries o on o.id = d.entry_id
         join taxes t on t.id = l.tax_id
        where l.company_id = $1 and t.cash_basis`,
      [companyId],
    );
    expect(transfers.length, `${pack.slug} settles no tax due on collection`).toBeGreaterThan(0);
    for (const line of transfers) {
      expect(line.tax_point).toBe(line.entry_date);
      expect(line.declared).toBe(line.tax_point);
    }
    // And the move is visible: a settlement on another day than the invoice
    // counts on the day of the settlement.
    expect(transfers.some((t) => t.declared !== t.invoiced)).toBe(true);

    // Undone, the matching posts its mirror on the day it is undone, and the
    // mirror counts on that day too.
    const matching = await one<{ id: string }>(
      db,
      `select r.id from reconciliations r
         join entry_lines l on l.id = r.debit_line_id or l.id = r.credit_line_id
         join entries e on e.id = l.entry_id
         join documents d on d.entry_id = e.id
         join entry_lines w on w.entry_id = d.entry_id
         join taxes t on t.id = w.tax_id and t.cash_basis
        where r.company_id = $1
        limit 1`,
      [companyId],
    );
    await db.query(`select unreconcile($1)`, [matching.id]);
    expect(await offTheRule(db, companyId)).toBe(0);
  });

  it('replaces a day written by hand, and follows the date of a draft', async () => {
    const accounts = await rows<{ id: string }>(
      db,
      `select id from accounts where company_id = $1 and not reconcilable order by code limit 2`,
      [companyId],
    );
    const entry = await one<{ id: string }>(
      db,
      `insert into entries (company_id, journal_id, fiscal_year_id, entry_date, state, currency_code)
       select c.id, c.miscellaneous_journal_id, fiscal_year_at(c.id, $2::date), $2::date, 'draft', c.currency_code
         from companies c where c.id = $1
       returning id`,
      [companyId, golden.fiscalYear.start],
    );
    const line = await one<{ id: string; declared: string }>(
      db,
      `insert into entry_lines (entry_id, company_id, account_id, sequence, name, debit, credit,
                                declaration_box, box_amount, declared_on)
       values ($1, $2, $3, 10, 'by hand', 100, 0, 'X', 100, '1999-12-31')
       returning id, declared_on::text as declared`,
      [entry.id, companyId, accounts[0]?.id],
    );
    expect(line.declared).toBe(golden.fiscalYear.start);

    const declared = async (): Promise<string> =>
      (await one<{ d: string }>(db, `select declared_on::text as d from entry_lines where id = $1`, [line.id])).d;

    await db.query(`update entry_lines set declared_on = '1999-12-31' where id = $1`, [line.id]);
    expect(await declared()).toBe(golden.fiscalYear.start);

    await db.query(`update entries set entry_date = $2::date where id = $1`, [entry.id, golden.fiscalYear.end]);
    expect(await declared()).toBe(golden.fiscalYear.end);

    await db.query(`update entry_lines set tax_point_date = $2::date where id = $1`, [line.id, golden.fiscalYear.start]);
    expect(await declared()).toBe(golden.fiscalYear.start);

    await db.query(`update entry_lines set tax_point_date = null where id = $1`, [line.id]);
    expect(await declared()).toBe(golden.fiscalYear.end);
    await db.query(`delete from entries where id = $1`, [entry.id]);

    // On a posted line the guard of a posted entry answers first, by name.
    const posted = await one<{ id: string }>(
      db,
      `select l.id from entry_lines l join entries e on e.id = l.entry_id
        where l.company_id = $1 and e.state = 'posted' and l.declaration_box is not null limit 1`,
      [companyId],
    );
    expect(await expectError(db, `update entry_lines set declared_on = '1999-12-31' where id = $1`, [posted.id])).toContain(
      'entry_posted',
    );
  });

  it('reads one predicate in every function that asks which lines a period holds', async () => {
    const bodies = await rows<{ name: string; body: string }>(
      db,
      `select p.proname as name, p.prosrc as body from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'ekwo' and p.prosrc ~* 'declared_lines\\(|tax_point_date'`,
    );
    const readers = bodies.filter((b) => b.body.includes('declared_lines(')).map((b) => b.name).sort();
    expect(readers).toEqual(['filing_tax_movements', 'filings_touched_since', 'tax_return']);
    // Nobody works the period out again from the two columns.
    const again = bodies.filter((b) => /coalesce\(\s*\w+\.tax_point_date\s*,\s*\w+\.entry_date\s*\)\s*between/i.test(b.body));
    expect(again.map((b) => b.name)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// In the company archive
// ---------------------------------------------------------------------------

describe('the day a line counts, in the company archive', () => {
  const pack: Pack = packWhere('carries a golden year and a form', (p) => p.golden !== null && p.report !== null);
  const golden = pack.golden as PackGolden;
  let a: PGlite;
  let b: PGlite;
  let adminOfB: string;
  let ownerId: string;
  let companyId: string;
  let text: string;

  beforeAll(async () => {
    a = await freshDatabase();
    b = await freshDatabase();
    adminOfB = await newInstanceAdmin(b);
    ({ companyId, ownerId } = await newCompany(a, {
      country: pack.manifest.country,
      name: `${golden.name} — archived`,
      chart: golden.chart,
      language: golden.language,
      fiscalYear: golden.fiscalYear,
    }));
    await replayScenario(a, companyId, golden);
    text = await exportAs(a, ownerId, companyId);
  }, 300_000);

  afterAll(async () => {
    await a?.close();
    await b?.close();
  });

  const entryLines = (archive: Archive): Record<string, unknown>[] => archive.tables['ekwo.entry_lines'] ?? [];
  const checksum = (archive: Archive): string | undefined =>
    archive.manifest.tables.find((t) => t.name === 'ekwo.entry_lines')?.values_sha256;

  it('carries declared_on on every ledger line', () => {
    const lines = entryLines(JSON.parse(text) as Archive);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line['declared_on']).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('refuses an archive whose day is not the one the rule gives', async () => {
    const archive = JSON.parse(text) as Archive;
    const boxed = entryLines(archive).find((l) => l['declaration_box'] !== null) as Record<string, unknown>;
    boxed['declared_on'] = '1999-12-31';
    for (const table of Object.keys(archive.tables)) await reseal(b, archive, table);
    const message = await expectError(b, `select import_company($1::jsonb)`, [JSON.stringify(archive)]);
    expect(message).toContain('declared_on_mismatch');
    expect((await one<{ n: number }>(b, `select count(*)::int as n from companies where id = $1`, [companyId])).n).toBe(0);
  });

  it('derives it for an archive written before it existed, and leaves again identical', async () => {
    const archive = JSON.parse(text) as Archive;
    const original = checksum(archive);
    for (const line of entryLines(archive)) delete line['declared_on'];
    for (const table of Object.keys(archive.tables)) await reseal(b, archive, table);
    expect(checksum(archive)).not.toBe(original);

    const ownerInB = await newUser(b);
    await importAs(b, adminOfB, JSON.stringify(archive), ownerInB);
    expect(await offTheRule(b, companyId)).toBe(0);

    // What B exports is what A exported, ledger lines included, to the
    // checksum of their values.
    const back = JSON.parse(await exportAs(b, ownerInB, companyId)) as Archive;
    expect(checksum(back)).toBe(original);
    const resealed = JSON.parse(text) as Archive;
    await reseal(b, resealed, 'ekwo.entry_lines');
    expect(checksum(resealed)).toBe(original);
  });
});
