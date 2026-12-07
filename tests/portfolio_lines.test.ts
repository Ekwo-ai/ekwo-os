import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, freshDatabase, one, rows } from './helpers/db.js';
import { newCompany, newContact, newDocument, newInstanceAdmin, newUser } from './helpers/factory.js';
import type { Pack } from '../packages/cli/src/index.js';
import { allPacks } from './helpers/packs.js';

/**
 * One line of a firm's cockpit, per company, in one call.
 *
 * `portfolio_lines(from, to, on, company_ids)` answers what a cockpit used to
 * ask seven times per company. What is proved, as the people concerned and
 * under row level security:
 *
 *   1. the portfolio is the companies the caller holds `filings.read` on —
 *      the accountant of two gets two, the stranger and the administrator of
 *      the instance none — and `company_ids` narrows it;
 *   2. the counts are the database's: drafts are the invoices and credit
 *      notes in draft, bank lines the ones still pending;
 *   3. a column whose capability the caller lacks is null, never zero;
 *   4. `analysis` is `financial_analysis()` and `filings` is
 *      `portfolio_upcoming_filings()`, row for row, for that company;
 *   5. the financial year read is the one holding the day, else the latest
 *      that started, else the latest of all; it is read to the day while it
 *      runs and to its last day otherwise;
 *   6. a machine key gets the one company it was issued on.
 */

interface Line {
  tax: string;
  account: string;
}

/** The first line of a golden sale of this pack that names a tax and an account. */
function saleLineOf(pack: Pack): Line | null {
  for (const document of pack.golden?.documents ?? []) {
    if (document.type !== 'sale_invoice') continue;
    for (const line of document.lines) {
      if (line.tax && line.account) return { tax: line.tax, account: line.account };
    }
  }
  return null;
}

const main = allPacks.find((p) => saleLineOf(p) !== null)!;

interface PortfolioLine {
  company_id: string;
  company_name: string;
  currency_code: string;
  last_entry_at: string | null;
  last_change_at: string | null;
  drafts: string | number | null;
  pending_bank_lines: string | number | null;
  fiscal_year_name: string | null;
  fiscal_year_start: string | null;
  read_to: string | null;
  analysis: unknown[] | null;
  filings: Record<string, unknown>[];
}

const FROM = '2026-07-01';
const TO = '2026-12-31';
const ON = '2026-09-30';

let db: PGlite;
let accountantId: string;
let strangerId: string;
let adminId: string;
let busyCo: string;
let quietCo: string;
let unkeptCo: string;

const NAMES = { busy: 'Atelier Halvard', quiet: 'Comptoir Merrin', unkept: 'Forge Oswin' };

async function linesAs(
  userId: string,
  options: { on?: string; ids?: string[] | null } = {},
): Promise<PortfolioLine[]> {
  return asUser(db, userId, () =>
    rows<PortfolioLine>(db, `select * from portfolio_lines($1::date, $2::date, $3::date, $4::uuid[])`, [
      FROM,
      TO,
      options.on ?? ON,
      options.ids ?? null,
    ]),
  );
}

async function lineOf(userId: string, companyId: string, on = ON): Promise<PortfolioLine> {
  const line = (await linesAs(userId, { on, ids: [companyId] }))[0];
  expect(line).toBeDefined();
  return line!;
}

/** A date as the driver hands it back, as the day it is. */
const day = (value: unknown): string | null => (value instanceof Date ? value.toISOString().slice(0, 10) : (value as string | null));

async function revoked<T>(companyId: string, capabilities: string[], fn: () => Promise<T>): Promise<T> {
  await db.query(`update company_members set capabilities_revoked = $3 where company_id = $1 and user_id = $2`, [
    companyId,
    accountantId,
    capabilities,
  ]);
  try {
    return await fn();
  } finally {
    await db.query(`update company_members set capabilities_revoked = '{}' where company_id = $1 and user_id = $2`, [
      companyId,
      accountantId,
    ]);
  }
}

beforeAll(async () => {
  db = await freshDatabase();
  accountantId = await newUser(db);
  strangerId = await newUser(db);
  adminId = await newInstanceAdmin(db);

  const country = main.manifest.country;
  const chart = main.golden?.chart ?? null;
  busyCo = (await newCompany(db, { country, name: NAMES.busy, chart })).companyId;
  quietCo = (await newCompany(db, { country, name: NAMES.quiet, chart })).companyId;
  unkeptCo = (await newCompany(db, { country, name: NAMES.unkept, chart })).companyId;
  // A second year before the first, so the choice of a year has two to choose from.
  await db.query(
    `insert into fiscal_years (company_id, name, start_date, end_date) values ($1, 'Year 2025', '2025-01-01', '2025-12-31')`,
    [busyCo],
  );

  for (const companyId of [busyCo, quietCo]) {
    await db.query(`insert into company_members (company_id, user_id, role) values ($1, $2, 'accountant')`, [
      companyId,
      accountantId,
    ]);
  }

  const line = saleLineOf(main)!;
  const customer = await newContact(db, busyCo, { name: 'Halvard Customer', country });
  const sale = (date: string) =>
    newDocument(db, busyCo, {
      docType: 'sale_invoice',
      contactId: customer,
      date,
      dueDate: date,
      lines: [{ unitPrice: 1_000, taxCode: line.tax, accountCode: line.account }],
    });
  // One sale posted, two left in draft.
  await db.query(`select post_document($1)`, [await sale('2026-03-10')]);
  await sale('2026-09-01');
  await sale('2026-09-02');

  const account = await one<{ id: string }>(
    db,
    `insert into bank_accounts (company_id, name, currency_code)
     select $1, 'Current account', currency_code from companies where id = $1
     returning id`,
    [busyCo],
  );
  for (const [sequence, state] of [[1, 'pending'], [2, 'pending'], [3, 'ignored']] as const) {
    await db.query(
      `insert into bank_transactions (company_id, bank_account_id, sequence, transaction_date, amount, currency_code, state)
       select $1, $2, $3, '2026-09-01', 10, currency_code, $4 from companies where id = $1`,
      [busyCo, account.id, sequence, state],
    );
  }
}, 300_000);

afterAll(async () => {
  await db?.close();
});

describe('the portfolio of the lines', () => {
  it('gives the accountant of two companies exactly those two, once each', async () => {
    const lines = await linesAs(accountantId);
    expect(lines.map((l) => l.company_id).sort()).toEqual([busyCo, quietCo].sort());
    expect(lines.map((l) => l.company_name)).not.toContain(NAMES.unkept);
  });

  it('gives nobody else anything, the administrator of the instance included', async () => {
    expect(await linesAs(strangerId)).toEqual([]);
    expect(await linesAs(adminId)).toEqual([]);
  });

  it('follows filings.read, not membership', async () => {
    const lines = await revoked(quietCo, ['filings.read'], () => linesAs(accountantId));
    expect(lines.map((l) => l.company_id)).toEqual([busyCo]);
  });

  it('is narrowed by the companies named, never widened', async () => {
    expect((await linesAs(accountantId, { ids: [quietCo] })).map((l) => l.company_id)).toEqual([quietCo]);
    expect(await linesAs(accountantId, { ids: [unkeptCo] })).toEqual([]);
  });

  it('refuses a missing day by name', async () => {
    await expect(
      asUser(db, accountantId, () => db.query(`select * from portfolio_lines($1::date, $2::date, null)`, [FROM, TO])),
    ).rejects.toThrow(/invalid_date/);
  });
});

describe('the figures of a line', () => {
  it('counts the drafts and the pending bank lines in the database', async () => {
    const busy = await lineOf(accountantId, busyCo);
    expect(Number(busy.drafts)).toBe(2);
    expect(Number(busy.pending_bank_lines)).toBe(2);
    const quiet = await lineOf(accountantId, quietCo);
    expect(Number(quiet.drafts)).toBe(0);
    expect(Number(quiet.pending_bank_lines)).toBe(0);
  });

  it('carries the currency, the last entry and the last change of the company', async () => {
    const busy = await lineOf(accountantId, busyCo);
    const company = await one<{ currency_code: string }>(db, `select currency_code from companies where id = $1`, [busyCo]);
    expect(busy.currency_code).toBe(company.currency_code);
    expect(busy.last_entry_at).not.toBeNull();
    expect(busy.last_change_at).not.toBeNull();
    expect((await lineOf(accountantId, quietCo)).last_entry_at).toBeNull();
  });

  it('is null, never zero, where the caller lacks the capability', async () => {
    const line = await revoked(busyCo, ['documents.read', 'bank.read', 'entries.read'], () =>
      lineOf(accountantId, busyCo),
    );
    expect(line.drafts).toBeNull();
    expect(line.pending_bank_lines).toBeNull();
    expect(line.last_entry_at).toBeNull();
    expect(line.analysis).toBeNull();
    expect(line.filings).not.toBeNull();
  });

  it('reads the analysis financial_analysis() gives, over the year to the day', async () => {
    const line = await lineOf(accountantId, busyCo);
    const expected = await asUser(db, accountantId, () =>
      rows(db, `select * from financial_analysis($1, $2::date, $3::date)`, [busyCo, line.fiscal_year_start, line.read_to]),
    );
    expect(line.analysis).not.toBeNull();
    expect(JSON.parse(JSON.stringify(line.analysis))).toEqual(
      expected.map((r) => ({ ...r, amount: r['amount'] === null ? null : Number(r['amount']) })),
    );
  });

  it('reads the filings portfolio_upcoming_filings() gives, row for row, the form named', async () => {
    const line = await lineOf(accountantId, busyCo);
    const expected = await asUser(db, accountantId, () =>
      rows<Record<string, unknown>>(
        db,
        `select report_code, due_date::text, reason, report_name
           from portfolio_upcoming_filings($1::date, $2::date) where company_id = $3`,
        [FROM, TO, busyCo],
      ),
    );
    expect(line.filings.length).toBe(expected.length);
    expect(line.filings.map((f) => [f['report_code'], f['due_date'], f['reason'], f['report_name']])).toEqual(
      expected.map((f) => [f['report_code'], f['due_date'], f['reason'], f['report_name']]),
    );
  });
});

describe('the financial year of a line', () => {
  // busyCo keeps two years: 2025 and 2026, each a calendar year.
  const yearOn = async (on: string) => {
    const line = await lineOf(accountantId, busyCo, on);
    return [line.fiscal_year_name, day(line.fiscal_year_start), day(line.read_to)];
  };

  it('is the year holding the day, read to that day', async () => {
    expect(await yearOn('2026-09-30')).toEqual(['Exercice 2026', '2026-01-01', '2026-09-30']);
    expect(await yearOn('2025-04-15')).toEqual(['Year 2025', '2025-01-01', '2025-04-15']);
  });

  it('is read to its last day on its last day', async () => {
    expect(await yearOn('2026-12-31')).toEqual(['Exercice 2026', '2026-01-01', '2026-12-31']);
  });

  it('is the latest that started when none holds the day, read to its end', async () => {
    expect(await yearOn('2027-03-01')).toEqual(['Exercice 2026', '2026-01-01', '2026-12-31']);
  });

  it('is the latest of all when none has started, read to its end', async () => {
    expect(await yearOn('2024-06-01')).toEqual(['Exercice 2026', '2026-01-01', '2026-12-31']);
  });

  it('is nothing for a company without a year, and so is its analysis', async () => {
    await db.query(`delete from fiscal_years where company_id = $1`, [quietCo]);
    const line = await lineOf(accountantId, quietCo);
    expect([line.fiscal_year_name, line.fiscal_year_start, line.read_to, line.analysis]).toEqual([null, null, null, null]);
  });
});

describe('a machine key', () => {
  it('gets the one company it was issued on', async () => {
    const ownerId = (await one<{ user_id: string }>(
      db,
      `select user_id from company_members where company_id = $1 and role = 'owner'`,
      [busyCo],
    )).user_id;
    const key = await asUser(db, ownerId, () =>
      one<{ secret: string }>(db, `select * from create_api_key($1, 'Cockpit', $2::jsonb)`, [
        busyCo,
        JSON.stringify(['filings.read', 'documents.read']),
      ]),
    );
    await db.exec(`set role authenticated;`);
    await db.query('begin');
    try {
      await db.query(`select * from use_api_key($1)`, [key.secret]);
      const lines = await rows<PortfolioLine>(db, `select * from portfolio_lines($1::date, $2::date, $3::date)`, [
        FROM,
        TO,
        ON,
      ]);
      expect(lines.map((l) => l.company_id)).toEqual([busyCo]);
      expect(Number(lines[0]!.drafts)).toBe(2);
      expect(lines[0]!.pending_bank_lines).toBeNull();
    } finally {
      await db.query('commit');
      await db.exec(`reset role;`);
    }
  });
});
