import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, one, rows } from './helpers/db.js';
import { newCompany, newContact, newDocument } from './helpers/factory.js';
import { compilePack } from '../packages/cli/src/index.js';
import type { PackReport } from '../packages/cli/src/pack/read.js';
import { allPacks, cadenceMonths, packWhere } from './helpers/packs.js';

/**
 * A form names the month its periods start (`20261130073112`).
 *
 * Some forms start their periods in another month than January for every
 * filer. The pack says it once, `period_anchor_month` on the form, and the
 * calendar counts every cadence of the form from it. The company's own month
 * (`company_filing_periods.anchor_month`, `20261129070000`) wins over the
 * form's where it gives one. The pack is found by what its form says, never
 * by its country. What is proved:
 *
 *   1. a pack whose forms name no month compiles a seed that does not mention
 *      the column, so it still loads on an older schema;
 *   2. the seed of the pack whose form names one writes it;
 *   3. a company that recorded a cadence without a month, as `ekwo init` does,
 *      is given periods that start in the form's month, each due on the day
 *      the form's deadline rule gives;
 *   4. a company that gave its own month keeps it;
 *   5. the forms that name none still start their periods in January;
 *   6. a sale under the tax that declares on that form reaches its box, in
 *      the period that starts in the form's month.
 */

// A form a company records a cadence for; an obligation's month is proved in
// tests/filing_obligations.test.ts.
const namesItsMonth = (r: PackReport): boolean => r.period_anchor_month !== null && r.role !== 'obligation';
const anchoredPack = packWhere('files a form whose periods start in another month than January', (p) =>
  p.reports.some(namesItsMonth),
);
const form = anchoredPack.reports.find(namesItsMonth)!;
const anchor = form.period_anchor_month!;
const country = anchoredPack.manifest.country;
const cadence = form.period_default ?? form.periods[0]!;
const months = cadenceMonths[cadence]!;

/** A sale tax of the pack whose tax lands in a box of the anchored form. */
const tax = anchoredPack.taxes.find(
  (t) =>
    t.scope === 'sale' &&
    t.rate > 0 &&
    (t.postings['invoice'] ?? []).some((p) => p.type === 'tax' && p.report === form.code && p.box !== null),
)!;
const taxBox = (tax.postings['invoice'] ?? []).find((p) => p.type === 'tax' && p.report === form.code)!.box!;

const iso = (d: Date): string => d.toISOString().slice(0, 10);

function day(value: string | Date | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? iso(value) : value;
}

/** The periods of the cadence, anchored on `month`, that touch 2026 — worked out here, not by the database. */
function periodsOf(month: number): [string, string][] {
  const out: [string, string][] = [];
  const back = (((1 - month) % months) + months) % months;
  for (let start = new Date(Date.UTC(2026, -back, 1)); start <= new Date(Date.UTC(2026, 11, 31)); ) {
    const next = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + months, 1));
    out.push([iso(start), iso(new Date(next.getTime() - 86_400_000))]);
    start = next;
  }
  return out;
}

/** The day the form's rule makes a period ending on `end` due. */
function dueOf(end: string): string | null {
  const rule = form.deadline;
  if (rule === null || rule.rule === 'depends_on_taxpayer') return null;
  const e = new Date(`${end}T00:00:00Z`);
  const due =
    rule.rule === 'day_of_month_after_period'
      ? new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth() + 1, rule.day!))
      : new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth() + 2, 0));
  return iso(new Date(due.getTime() + (rule.plus_days ?? 0) * 86_400_000));
}

let db: PGlite;

beforeAll(async () => {
  db = await freshDatabase();
}, 300_000);

afterAll(async () => {
  await db?.close();
});

async function companyFiling(name: string, ownMonth: number | null): Promise<string> {
  const { companyId } = await newCompany(db, { country, name });
  await db.query(`update companies set territory_code = $2 where id = $1`, [companyId, form.territory]);
  await db.query(
    `insert into company_filing_periods (company_id, report_code, period, anchor_month)
     values ($1, $2, $3::declaration_period, $4)`,
    [companyId, form.code, cadence, ownMonth],
  );
  return companyId;
}

async function calendar(companyId: string, code: string) {
  return rows<{ period_start: string | Date; period_end: string | Date; due_date: string | Date | null }>(
    db,
    `select period_start, period_end, due_date from upcoming_filings($1, '2026-01-01', '2026-12-31')
      where report_code = $2 and instalment is null order by period_start`,
    [companyId, code],
  );
}

describe('the seed', () => {
  it('leaves the column out of every pack whose forms name no month', () => {
    // An obligation writes the column even without a month: null is then the
    // company's financial year (`20261207160000`), inside a guard of its own.
    const plain = allPacks.filter((p) =>
      p.reports.every((r) => r.period_anchor_month === null && r.role !== 'obligation'),
    );
    expect(plain.length).toBeGreaterThan(0);
    for (const pack of plain) {
      expect(compilePack(pack), pack.slug).not.toContain('period_anchor_month');
    }
  });

  it('writes the month of the form that names one', async () => {
    const got = await one<{ m: number }>(
      db,
      `select period_anchor_month as m from tax_report_templates where country = $1 and code = $2`,
      [country, form.code],
    );
    expect(Number(got.m)).toBe(anchor);
    const others = await one<{ n: number }>(
      db,
      `select count(*)::int as n from tax_report_templates
        where period_anchor_month <> 1 and role is distinct from 'obligation' and code <> $1`,
      [form.code],
    );
    expect(Number(others.n)).toBe(allPacks.flatMap((p) => p.reports).filter(namesItsMonth).length - 1);
  });
});

describe('a company that files the form and said no month of its own', () => {
  let companyId: string;

  beforeAll(async () => {
    companyId = await companyFiling('Files on the form', null);
  }, 300_000);

  it('is given periods that start in the month the form names, each due on its rule', async () => {
    const got = await calendar(companyId, form.code);
    expect(got.map((g) => [day(g.period_start), day(g.period_end)])).toEqual(periodsOf(anchor));
    expect(got.map((g) => day(g.due_date))).toEqual(periodsOf(anchor).map(([, end]) => dueOf(end)));
  });

  it('declares a sale of the form\'s tax in its box, in the period that starts in the form\'s month', async () => {
    const supply = tax.applies_supply_territory ?? form.territory;
    const contactId = await newContact(db, companyId, { country, territory: supply });
    const sales = anchoredPack.manifest.defaults.roles['sales'] as string;
    const [start, end] = periodsOf(anchor).find(([s, e]) => s <= '2026-08-19' && '2026-08-19' <= e)!;
    const documentId = await newDocument(db, companyId, {
      docType: 'sale_invoice',
      contactId,
      date: '2026-08-19',
      supplyTerritory: supply,
      lines: [{ unitPrice: 1000, taxCode: tax.code, accountCode: sales }],
    });
    await db.query(`select post_document($1)`, [documentId]);
    const box = await one<{ amount: string }>(
      db,
      `select amount::text from vat_return($1, $2::date, $3::date, $4) where box = $5`,
      [companyId, start, end, form.code, taxBox],
    );
    expect(Number(box.amount)).toBeCloseTo((1000 * tax.rate) / 100, 2);
  });
});

describe('a company that gave its own month', () => {
  it('keeps it over the form\'s', async () => {
    const own = (anchor % 12) + 1;
    const companyId = await companyFiling('Files on its own month', own);
    const got = await calendar(companyId, form.code);
    expect(got.map((g) => [day(g.period_start), day(g.period_end)])).toEqual(periodsOf(own));
  });
});

describe('a form that names no month', () => {
  it('still starts its periods in January', async () => {
    const plain = allPacks.find((p) => {
      const r = p.report;
      return r !== null && r.period_anchor_month === null && r.territory === null && r.period_default !== null;
    })!;
    const report = plain.report!;
    const { companyId } = await newCompany(db, { country: plain.manifest.country, name: 'Files from January' });
    await db.query(
      `insert into company_filing_periods (company_id, report_code, period) values ($1, $2, $3::declaration_period)`,
      [companyId, report.code, report.period_default],
    );
    const got = await calendar(companyId, report.code);
    expect(day(got[0]!.period_start)).toBe('2026-01-01');
  });
});
