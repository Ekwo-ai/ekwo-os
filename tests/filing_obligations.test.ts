import type { PGlite } from '@electric-sql/pglite';
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, freshDatabase, one, rows } from './helpers/db.js';
import { newCompany } from './helpers/factory.js';
import { compilePack, packsDir, readPack } from '../packages/cli/src/index.js';
import type { PackReport } from '../packages/cli/src/pack/read.js';
import { allPacks, cadenceMonths, packWhere } from './helpers/packs.js';

/**
 * A pack declares the obligations of the year (`20261207160000`).
 *
 * A form whose role is `obligation` is filed by the companies of the pack's
 * country without a row of `company_filing_periods`, may have no boxes, and
 * may be due several months after its period (`deadline.months`). Its periods
 * start in the month the form names or, where it names none, in the month the
 * company's financial year starts. The packs are found by what their forms
 * say, never by their country. What is proved:
 *
 *   1. a pack that declares neither compiles a seed that mentions neither, and
 *      a pack that does writes them inside a guard;
 *   2. an obligation that names no month follows each company's financial
 *      year, and is due on its rule read the months after the period;
 *   3. an obligation that names its month keeps it whatever the financial year;
 *   4. a company with no financial year yet has no period of the first;
 *   5. an obligation the pack says only a company identified for VAT files
 *      (`filed_by: vat_identified`) is listed where the company records a VAT
 *      number, and nowhere else;
 *   6. the portfolio lists them, with no change of its answer's shape;
 *   7. a database from before the migration loads today's seeds without them
 *      and answers its calendar as before.
 */

const MIGRATION = '20261207160000_a_pack_declares_the_obligations_of_the_year.sql';
const LATER = [
  // Redefines portfolio_upcoming_filings() on the columns MIGRATION adds.
  '20261207201000_a_portfolio_line_is_read_at_once.sql',
];

const pack = packWhere('declares an obligation of every company that follows the financial year', (p) =>
  p.reports.some((r) => r.role === 'obligation' && r.period_anchor_month === null && r.deadline?.months != null),
);
const country = pack.manifest.country;
const yearly = pack.reports.find((r) => r.role === 'obligation' && r.period_anchor_month === null)!;
const named = pack.reports.find((r) => r.role === 'obligation' && r.period_anchor_month !== null);
const vatOnly = allPacks
  .flatMap((p) => p.reports.map((r) => ({ country: p.manifest.country, form: r })))
  .find(({ form }) => form.role === 'obligation' && form.filed_by === 'vat_identified');

/** A VAT number for a test company: no format is checked on companies. */
const recordVatNumber = (db: PGlite, companyId: string) =>
  db.query(`update companies set vat_number = country || '0000000097' where id = $1`, [companyId]);

const iso = (d: Date): string => d.toISOString().slice(0, 10);
const day = (value: string | Date | null): string | null =>
  value === null ? null : value instanceof Date ? iso(value) : value;

/** The periods of a form's cadence starting in `month` that touch the window — worked out here. */
function periodsOf(form: PackReport, month: number, from: string, to: string): [string, string][] {
  const months = cadenceMonths[form.period_default ?? form.periods[0]!]!;
  const out: [string, string][] = [];
  const f = new Date(`${from}T00:00:00Z`);
  const back = (((f.getUTCMonth() + 1 - month) % months) + months) % months;
  for (let start = new Date(Date.UTC(f.getUTCFullYear(), f.getUTCMonth() - back, 1)); iso(start) <= to; ) {
    const next = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + months, 1));
    out.push([iso(start), iso(new Date(next.getTime() - 86_400_000))]);
    start = next;
  }
  return out;
}

/** The day the form's rule makes a period ending on `end` due, the months after. */
function dueOf(form: PackReport, end: string): string | null {
  const rule = form.deadline;
  if (rule === null || rule.rule === 'depends_on_taxpayer') return null;
  const e = new Date(`${end}T00:00:00Z`);
  const m = e.getUTCMonth() + (rule.months ?? 0);
  const due =
    rule.rule === 'day_of_month_after_period'
      ? new Date(Date.UTC(e.getUTCFullYear(), m + 1, rule.day!))
      : new Date(Date.UTC(e.getUTCFullYear(), m + 2, 0));
  return iso(new Date(due.getTime() + (rule.plus_days ?? 0) * 86_400_000));
}

async function calendar(db: PGlite, companyId: string, code: string, from = '2026-01-01', to = '2026-12-31') {
  return rows<{ period_start: string | Date; period_end: string | Date; due_date: string | Date | null }>(
    db,
    `select period_start, period_end, due_date from upcoming_filings($1, $3::date, $4::date)
      where report_code = $2 order by period_start`,
    [companyId, code, from, to],
  );
}

describe('the seed', () => {
  it('mentions neither the months nor the guard in a pack that declares no obligation', () => {
    const plain = allPacks.filter((p) =>
      p.reports.every((r) => r.role !== 'obligation' && (r.deadline?.months ?? null) === null),
    );
    expect(plain.length).toBeGreaterThan(0);
    for (const p of plain) {
      const seed = compilePack(p);
      expect(seed, p.slug).not.toContain('deadline_months');
      expect(seed, p.slug).not.toContain('$ekwo_guard$');
    }
  });

  it('writes who files an obligation inside the guard, and refuses it on another form', async () => {
    const { form } = vatOnly!;
    const owner = allPacks.find((p) => p.reports.includes(form))!;
    const seed = compilePack(owner);
    const at = seed.indexOf(`'${form.code}'`);
    expect(seed.slice(seed.lastIndexOf('do $ekwo_guard$', at), seed.indexOf('$ekwo_guard$;', at))).toContain(
      "'vat_identified'",
    );

    const dir = await mkdtemp(join(tmpdir(), 'ekwo-filed-by-'));
    await cp(join(packsDir(), 'schema'), join(dir, 'schema'), { recursive: true });
    await cp(join(packsDir(), owner.slug), join(dir, owner.slug), { recursive: true });
    const file = join(dir, owner.slug, 'tax_report.json');
    const forms = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>[];
    const periodic = forms.find((f) => f['code'] === owner.report!.code)!;
    periodic['filed_by'] = 'vat_identified';
    await writeFile(file, JSON.stringify(forms), 'utf8');
    await expect(readPack(owner.slug, dir)).rejects.toThrow(/only a form whose role is obligation does/);
  });

  it('writes an obligation inside a guard that asks for the column first', () => {
    const seed = compilePack(pack);
    const at = seed.indexOf(`'${yearly.code}'`);
    expect(at).toBeGreaterThan(-1);
    const guard = seed.lastIndexOf('do $ekwo_guard$', at);
    expect(guard).toBeGreaterThan(-1);
    expect(seed.slice(guard, at)).toContain("attname = 'deadline_months'");
  });
});

describe('on a database with the migration', () => {
  let db: PGlite;

  beforeAll(async () => {
    db = await freshDatabase();
  }, 300_000);

  afterAll(async () => {
    await db?.close();
  });

  it('lists the obligation that follows the year on each company\'s own financial year, due on its rule', async () => {
    for (const [name, start, end, month] of [
      ['Calendar year', '2026-01-01', '2026-12-31', 1],
      ['Year from July', '2025-07-01', '2026-06-30', 7],
    ] as const) {
      const { companyId } = await newCompany(db, { country, name, fiscalYear: { name, start, end } });
      const got = await calendar(db, companyId, yearly.code);
      const want = periodsOf(yearly, month, '2026-01-01', '2026-12-31');
      expect(got.map((g) => [day(g.period_start), day(g.period_end)]), name).toEqual(want);
      expect(got.map((g) => day(g.due_date)), name).toEqual(want.map(([, e]) => dueOf(yearly, e)));
    }
  });

  it('keeps the month an obligation names, whatever the financial year', async () => {
    if (named === undefined) return;
    const { companyId } = await newCompany(db, {
      country,
      name: 'Named month',
      fiscalYear: { name: 'From April', start: '2025-04-01', end: '2026-03-31' },
    });
    if (named.filed_by === 'vat_identified') await recordVatNumber(db, companyId);
    const got = await calendar(db, companyId, named.code);
    const want = periodsOf(named, named.period_anchor_month!, '2026-01-01', '2026-12-31');
    expect(got.map((g) => [day(g.period_start), day(g.period_end)])).toEqual(want);
    expect(got.map((g) => day(g.due_date))).toEqual(want.map(([, e]) => dueOf(named, e)));
  });

  it('gives no period of the first to a company with no financial year yet', async () => {
    const { companyId } = await newCompany(db, { country, name: 'No year yet' });
    await db.query(`delete from fiscal_years where company_id = $1`, [companyId]);
    expect(await calendar(db, companyId, yearly.code)).toEqual([]);
  });

  it('lists an obligation of the companies identified for VAT only where a VAT number is recorded', async () => {
    expect(vatOnly, 'a pack declares an obligation filed_by vat_identified').toBeDefined();
    const { country: where, form } = vatOnly!;
    const { companyId } = await newCompany(db, { country: where, name: 'Identified later' });
    expect(await calendar(db, companyId, form.code)).toEqual([]);

    await db.query(`update companies set vat_number = '  ' where id = $1`, [companyId]);
    expect(await calendar(db, companyId, form.code)).toEqual([]);

    await recordVatNumber(db, companyId);
    const month = form.period_anchor_month ?? 1;
    const want = periodsOf(form, month, '2026-01-01', '2026-12-31');
    const got = await calendar(db, companyId, form.code);
    expect(got.map((g) => [day(g.period_start), day(g.period_end)])).toEqual(want);
  });

  it('refuses filed_by on a form that is not an obligation', async () => {
    await expect(
      db.query(
        `update tax_report_templates set filed_by = 'vat_identified'
          where country = $1 and is_periodic_return`,
        [country],
      ),
    ).rejects.toThrow(/tax_report_templates_filed_by/);
  });

  it('is in the portfolio when it falls due in the window, with the same columns', async () => {
    const { companyId, ownerId } = await newCompany(db, { country, name: 'In the portfolio' });
    const [, end] = periodsOf(yearly, 1, '2025-01-01', '2025-12-31')[0]!;
    const due = dueOf(yearly, end)!;
    const got = await asUser(db, ownerId, () =>
      rows<{ company_id: string; report_code: string; due_date: string | Date; reason: string | null }>(
        db,
        `select * from portfolio_upcoming_filings($1::date, $1::date) where company_id = $2 and report_code = $3`,
        [due, companyId, yearly.code],
      ),
    );
    expect(got.map((g) => [day(g.due_date), g.reason])).toEqual([[due, null]]);
    expect(Object.keys(got[0]!)).toHaveLength(13);
  });
});

describe('on a database from before the migration', () => {
  let db: PGlite;

  beforeAll(async () => {
    db = await freshDatabase({ withoutMigrations: [MIGRATION, ...LATER] });
  }, 600_000);

  afterAll(async () => {
    await db?.close();
  });

  it('loads today\'s seeds without the obligations and answers its calendar as before', async () => {
    const forms = await one<{ n: number }>(
      db,
      `select count(*)::int as n from tax_report_templates where country = $1 and code = $2`,
      [country, yearly.code],
    );
    expect(Number(forms.n)).toBe(0);
    const { companyId } = await newCompany(db, { country, name: 'Older schema' });
    const got = await rows<{ report_code: string }>(
      db,
      `select report_code from upcoming_filings($1, '2026-01-01', '2026-12-31')`,
      [companyId],
    );
    expect(got.length).toBeGreaterThan(0);
    expect(got.every((g) => g.report_code === pack.report!.code)).toBe(true);
  });
});
