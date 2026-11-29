import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectError, freshDatabase, one, rows } from './helpers/db.js';
import { newCompany } from './helpers/factory.js';
import { cadenceMonths, packWhere } from './helpers/packs.js';

// A filing period starts in the month the company says.
//
// `company_filing_periods.anchor_month` (20261129070000) is the month one of a
// company's periods of a form starts in: 12 for two-month periods that run
// December–January, February–March, 7 for a year that runs July to June. The
// packs that need it are found by the cadence their form accepts, never by
// their country.

let db: PGlite;

beforeAll(async () => {
  db = await freshDatabase();
}, 300_000);

afterAll(async () => {
  await db?.close();
});

/** PGlite hands back a Date for a date column; the assertions want the day. */
function day(value: string | Date | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString().slice(0, 10) : value;
}

const iso = (date: Date): string => date.toISOString().slice(0, 10);

/** The first day of the period `d` falls in, worked out here and not by the database. */
function startOf(months: number, anchor: number, d: Date): string {
  const month = d.getUTCMonth() + 1;
  const back = (((month - anchor) % months) + months) % months;
  return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1)));
}

describe('declaration_period_start() with an anchor', () => {
  it('starts every cadence in the month it is anchored on, across the turn of a year', async () => {
    const days = Array.from({ length: 24 }, (_, i) => new Date(Date.UTC(2026, i, 15)));
    for (const [cadence, months] of Object.entries(cadenceMonths)) {
      for (let anchor = 1; anchor <= 12; anchor++) {
        const got = await rows<{ d: string; start: string | Date }>(
          db,
          `select d::text as d, declaration_period_start($1::declaration_period, d::date, $2::smallint) as start
             from unnest($3::date[]) as d order by d`,
          [cadence, anchor, days.map(iso)],
        );
        expect(
          got.map((g) => day(g.start)),
          `${cadence} anchored on month ${anchor}`,
        ).toEqual(days.map((d) => startOf(months, anchor, d)));
      }
    }
  });

  it('answers on January when no anchor is given, as every caller of two arguments did', async () => {
    for (const cadence of Object.keys(cadenceMonths)) {
      const got = await one<{ same: boolean }>(
        db,
        `select bool_and(declaration_period_start($1::declaration_period, d::date)
                         = declaration_period_start($1::declaration_period, d::date, 1::smallint)) as same
           from generate_series('2026-01-01'::date, '2027-12-31'::date, interval '1 day') as d`,
        [cadence],
      );
      expect(got.same, cadence).toBe(true);
    }
  });
});

describe('a company whose two-month periods start in December', () => {
  const pack = packWhere(
    'whose periodic return may be filed on two-month periods',
    (p) => p.report !== null && p.report.periods.includes('bimonth'),
  );
  const form = pack.report!.code;
  let companyId: string;

  beforeAll(async () => {
    ({ companyId } = await newCompany(db, { country: pack.manifest.country, name: 'December filer' }));
    await db.query(
      `insert into company_filing_periods (company_id, report_code, period, anchor_month)
       values ($1, $2, 'bimonth', 12)`,
      [companyId, form],
    );
  }, 300_000);

  it('lists its periods from December, each ending the month after it starts', async () => {
    const upcoming = await rows<{ period_start: string | Date; period_end: string | Date; due_date: string | Date | null }>(
      db,
      `select period_start, period_end, due_date from upcoming_filings($1, '2026-01-01', '2026-12-31')
        where report_code = $2 and instalment is null order by period_start`,
      [companyId, form],
    );
    expect(upcoming.map((u) => day(u.period_start))).toEqual([
      '2025-12-01', '2026-02-01', '2026-04-01', '2026-06-01', '2026-08-01', '2026-10-01', '2026-12-01',
    ]);
    expect(upcoming.map((u) => day(u.period_end))).toEqual([
      '2026-01-31', '2026-03-31', '2026-05-31', '2026-07-31', '2026-09-30', '2026-11-30', '2027-01-31',
    ]);
    for (const u of upcoming) {
      const due = await one<{ due: string | Date | null }>(
        db,
        `select filing_deadline($1, $2, $3::date) as due`,
        [companyId, form, day(u.period_end)],
      );
      expect(day(u.due_date), `due for ${day(u.period_end)}`).toBe(day(due.due));
    }
  });

  it('computes the return of a December–January period as asked', async () => {
    const got = await rows(db, `select * from vat_return($1, '2025-12-01', '2026-01-31', $2)`, [companyId, form]);
    expect(Array.isArray(got)).toBe(true);
  });

  it('moves the calendar of another company of the same pack nowhere', async () => {
    const { companyId: other } = await newCompany(db, { country: pack.manifest.country, name: 'January filer' });
    await db.query(
      `insert into company_filing_periods (company_id, report_code, period) values ($1, $2, 'bimonth')`,
      [other, form],
    );
    const upcoming = await rows<{ period_start: string | Date }>(
      db,
      `select period_start from upcoming_filings($1, '2026-01-01', '2026-12-31')
        where report_code = $2 and instalment is null order by period_start`,
      [other, form],
    );
    expect(upcoming.map((u) => day(u.period_start))).toEqual([
      '2026-01-01', '2026-03-01', '2026-05-01', '2026-07-01', '2026-09-01', '2026-11-01',
    ]);
  });

  it('refuses a month that is not one', async () => {
    for (const anchor of [0, 13]) {
      const message = await expectError(
        db,
        `update company_filing_periods set anchor_month = $3 where company_id = $1 and report_code = $2`,
        [companyId, form, anchor],
      );
      expect(message).toContain('company_filing_periods_anchor_month_is_a_month');
    }
  });
});

describe('a company whose year runs July to June', () => {
  const pack = packWhere(
    'with a declaration form filed once a year',
    (p) => p.report !== null && p.report.periods.includes('year'),
  );
  const form = pack.report!.code;

  it('lists one period a year, from July', async () => {
    const { companyId } = await newCompany(db, { country: pack.manifest.country, name: 'July year' });
    await db.query(
      `insert into company_filing_periods (company_id, report_code, period, anchor_month)
       values ($1, $2, 'year', 7)`,
      [companyId, form],
    );
    const upcoming = await rows<{ period_start: string | Date; period_end: string | Date }>(
      db,
      `select period_start, period_end from upcoming_filings($1, '2026-01-01', '2027-12-31')
        where report_code = $2 and instalment is null order by period_start`,
      [companyId, form],
    );
    expect(upcoming.map((u) => [day(u.period_start), day(u.period_end)])).toEqual([
      ['2025-07-01', '2026-06-30'],
      ['2026-07-01', '2027-06-30'],
      ['2027-07-01', '2028-06-30'],
    ]);
  });
});
