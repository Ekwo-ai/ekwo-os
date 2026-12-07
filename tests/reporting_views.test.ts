/**
 * The reporting views a BI tool reads, and the role it reads them under
 * (`supabase/migrations/20261207160216_reporting_views.sql`, `docs/bi-tools.md`).
 *
 * What is guarded: each view gives the figure the reader of the same question
 * gives, for the same company and period — `trial_balance()` per account,
 * `journal_book()` per journal, `analytic_report()` per value, unassigned part
 * and total — with a draft entry left out exactly as they leave it out; a
 * line split nowhere on an axis is a row of that axis; and the role reads the
 * views and nothing else: no table, no write, no function of the books, and
 * no row of a company it was not given — with no key, with a key of another
 * company, or with a key that was withdrawn.
 */

import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, expectError, freshDatabase, one, rows } from './helpers/db.js';
import { newCompany, newContact, newDocument } from './helpers/factory.js';
import { packWhere, roleOf } from './helpers/packs.js';

const LOGIN = 'reporting_views_test_login';
const FROM = '2026-01-01';
const TO = '2026-12-31';

let db: PGlite;
let companyId: string;
let ownerId: string;
let otherCompanyId: string;
let otherOwnerId: string;
let sales: string;
let purchase: string;
let draftEntryId: string;
let projectAxis: string;
let siteAxis: string;
let keyHash: string;
let keyId: string;
let otherKeyHash: string;

const hashOf = async (secret: string): Promise<string> =>
  (await one<{ h: string }>(db, `select encode(sha256(convert_to($1, 'UTF8')), 'hex') as h`, [secret])).h;

async function issueKey(company: string, owner: string, capabilities: string[]): Promise<{ id: string; hash: string }> {
  const issued = await asUser(db, owner, () =>
    one<{ api_key_id: string; secret: string }>(
      db,
      `select * from create_api_key($1, 'BI tool', $2::jsonb, null)`,
      [company, JSON.stringify(capabilities)],
    ),
  );
  return { id: issued.api_key_id, hash: await hashOf(issued.secret) };
}

/**
 * What the BI login runs, in the session a role-level setting gives it: no
 * person signed in, and the hash of a key in `ekwo.api_key` (or none).
 */
async function asLogin<T>(hash: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec(
    `select set_config('request.jwt.claims', '', false);
     select set_config('ekwo.installing', '', false);
     select set_config('ekwo.api_key', '${hash ?? ''}', false);
     set role ${LOGIN};`,
  );
  try {
    return await fn();
  } finally {
    await db.exec(
      `reset role;
       select set_config('ekwo.api_key', '', false);
       select set_config('ekwo.installing', 'on', false);`,
    );
  }
}

const n = (value: unknown): number => Number(value ?? 0);
const cents = (value: unknown): string => n(value).toFixed(2);

beforeAll(async () => {
  const pack = packWhere('names a sales and a purchase account', (p) => {
    const roles = p.manifest.defaults.roles;
    return ['sales', 'purchase'].every((role) => typeof roles[role] === 'string');
  });
  sales = roleOf(pack, 'sales');
  purchase = roleOf(pack, 'purchase');
  const country = pack.manifest.country;

  db = await freshDatabase();
  ({ companyId, ownerId } = await newCompany(db, { country, name: 'Reporting views' }));
  ({ companyId: otherCompanyId, ownerId: otherOwnerId } = await newCompany(db, { country, name: 'Not granted' }));
  for (const [id, email] of [
    [ownerId, 'owner@reporting.test'],
    [otherOwnerId, 'other@reporting.test'],
  ]) {
    await db.query(`insert into auth.users (id, email) values ($1, $2) on conflict do nothing`, [id, email]);
  }

  // Two axes: the project splits the sale, nothing splits on the site.
  projectAxis = (await one<{ id: string }>(db, `insert into analytic_axes (company_id, code, name) values ($1, 'PROJECT', 'Project') returning id`, [companyId])).id;
  siteAxis = (await one<{ id: string }>(db, `insert into analytic_axes (company_id, code, name) values ($1, 'SITE', 'Site') returning id`, [companyId])).id;
  const value = async (code: string): Promise<string> =>
    (await one<{ id: string }>(db, `insert into analytic_values (company_id, axis_id, code, name) values ($1, $2, $3, $3) returning id`, [companyId, projectAxis, code])).id;
  const alpha = await value('ALPHA');
  const beta = await value('BETA');

  const customer = await newContact(db, companyId, { country, name: 'A customer' });
  const supplier = await newContact(db, companyId, { country, name: 'A supplier', type: 'supplier' });

  const sale = await newDocument(db, companyId, {
    docType: 'sale_invoice',
    contactId: customer,
    date: '2026-03-10',
    lines: [
      { name: 'Split sale', unitPrice: 1000, accountCode: sales, taxCode: null },
      { name: 'Half split sale', unitPrice: 300, accountCode: sales, taxCode: null },
    ],
  });
  const line = async (doc: string, name: string): Promise<string> =>
    (await one<{ id: string }>(db, `select id from document_lines where document_id = $1 and name = $2`, [doc, name])).id;
  const split = await line(sale, 'Split sale');
  const half = await line(sale, 'Half split sale');
  for (const [lineId, valueId, percentage] of [
    [split, alpha, 60],
    [split, beta, 40],
    [half, beta, 50],
  ] as const) {
    await db.query(
      `insert into document_line_analytics (company_id, document_line_id, analytic_value_id, percentage)
       values ($1, $2, $3, $4)`,
      [companyId, lineId, valueId, percentage],
    );
  }
  const bought = await newDocument(db, companyId, {
    docType: 'purchase_invoice',
    contactId: supplier,
    date: '2026-04-12',
    lines: [{ name: 'Unsplit purchase', unitPrice: 400, accountCode: purchase, taxCode: null }],
  });
  await db.query(`select post_document($1)`, [sale]);
  await db.query(`select post_document($1)`, [bought]);

  // A draft entry, inside the period, on the sales account: no reader counts it.
  draftEntryId = (
    await one<{ id: string }>(
      db,
      `insert into entries (company_id, journal_id, entry_date, description, state)
       select $1, miscellaneous_journal_id, date '2026-05-01', 'A draft', 'draft' from companies where id = $1
       returning id`,
      [companyId],
    )
  ).id;
  await db.query(
    `insert into entry_lines (entry_id, company_id, account_id, sequence, debit, credit)
     values ($1, $2, account_id_by_code($2, $3), 10, 0, 9999)`,
    [draftEntryId, companyId, sales],
  );

  // The other company has books too, and nobody gives them to the login.
  const stranger = await newContact(db, otherCompanyId, { country, name: 'Their customer' });
  const theirs = await newDocument(db, otherCompanyId, {
    docType: 'sale_invoice',
    contactId: stranger,
    date: '2026-03-11',
    lines: [{ name: 'Their sale', unitPrice: 777, accountCode: sales, taxCode: null }],
  });
  await db.query(`select post_document($1)`, [theirs]);

  const reading = ['entries.read', 'settings.read', 'contacts.read'];
  ({ id: keyId, hash: keyHash } = await issueKey(companyId, ownerId, reading));
  ({ hash: otherKeyHash } = await issueKey(otherCompanyId, otherOwnerId, reading));

  await db.exec(`create role ${LOGIN} login in role ekwo_reporting;`);
}, 180_000);

afterAll(async () => {
  await db.close();
});

describe('one question, one answer', () => {
  it('gives the debit and the credit of trial_balance(), account by account', async () => {
    const balance = await rows<{ account_code: string; debit: string; credit: string }>(
      db,
      `select account_code, debit::text, credit::text from trial_balance($1, $2, $3)
        where debit <> 0 or credit <> 0 order by account_code`,
      [companyId, FROM, TO],
    );
    const viewed = await asLogin(keyHash, () =>
      rows<{ account_code: string; debit: string; credit: string }>(
        db,
        `select account_code, sum(debit)::text as debit, sum(credit)::text as credit
           from ekwo.reporting_entry_lines
          where company_id = $1 and entry_date between $2 and $3
          group by account_code order by account_code`,
        [companyId, FROM, TO],
      ),
    );
    expect(balance.length).toBeGreaterThan(0);
    expect(viewed.map((r) => [r.account_code, cents(r.debit), cents(r.credit)])).toEqual(
      balance.map((r) => [r.account_code, cents(r.debit), cents(r.credit)]),
    );
  });

  it('gives the lines of journal_book(), journal by journal, with the same labels and contacts', async () => {
    const book = await rows<{ entry_line_id: string; journal_code: string; line_name: string | null; contact_name: string | null; debit: string; credit: string }>(
      db,
      `select entry_line_id, journal_code, line_name, contact_name, debit::text, credit::text
         from journal_book($1, $2, $3, null) order by entry_line_id`,
      [companyId, FROM, TO],
    );
    const viewed = await asLogin(keyHash, () =>
      rows<{ entry_line_id: string; journal_code: string; line_label: string | null; contact_name: string | null; debit: string; credit: string; balance: string }>(
        db,
        `select entry_line_id, journal_code, line_label, contact_name, debit::text, credit::text, balance::text
           from ekwo.reporting_entry_lines
          where company_id = $1 and entry_date between $2 and $3 order by entry_line_id`,
        [companyId, FROM, TO],
      ),
    );
    expect(viewed.map((r) => [r.entry_line_id, r.journal_code, r.line_label, r.contact_name, cents(r.debit), cents(r.credit)])).toEqual(
      book.map((r) => [r.entry_line_id, r.journal_code, r.line_name, r.contact_name, cents(r.debit), cents(r.credit)]),
    );
    for (const r of viewed) expect(cents(r.balance)).toBe(cents(n(r.debit) - n(r.credit)));
  });

  it('leaves the draft out, as those readers do', async () => {
    const seen = await asLogin(keyHash, async () => [
      ...(await rows(db, `select 1 from ekwo.reporting_entry_lines where entry_id = $1`, [draftEntryId])),
      ...(await rows(
        db,
        `select 1 from ekwo.reporting_analytic_shares s
           join ekwo.reporting_entry_lines l using (entry_line_id) where l.entry_id = $1`,
        [draftEntryId],
      )),
    ]);
    expect(seen).toEqual([]);
    const drafted = await one<{ count: number }>(db, `select count(*)::int as count from entry_lines where entry_id = $1`, [draftEntryId]);
    expect(drafted.count).toBe(1);
  });

  for (const axis of ['PROJECT', 'SITE'] as const) {
    it(`gives analytic_report() on the ${axis.toLowerCase()} axis: each value, the unassigned part and the total`, async () => {
      const axisId = axis === 'PROJECT' ? projectAxis : siteAxis;
      const report = await rows<{ row_kind: string; code: string | null; direct_income: string; direct_expense: string; direct_fixed_assets: string }>(
        db,
        `select row_kind, code, direct_income::text, direct_expense::text, direct_fixed_assets::text
           from analytic_report($1, $2, $3, $4)`,
        [companyId, axisId, FROM, TO],
      );
      // The report's own sign: income is a credit, so its balance is flipped.
      const viewed = await asLogin(keyHash, () =>
        rows<{ row_kind: string; code: string | null; income: string; expense: string; fixed_assets: string }>(
          db,
          `with s as (select * from ekwo.reporting_analytic_shares where company_id = $1 and axis_id = $2
                        and entry_date between $3 and $4),
                 grouped as (
                   select case when is_assigned then 'value' else 'unassigned' end as row_kind, value_code as code,
                          -sum(amount) filter (where report_group = 'income') as income,
                          sum(amount) filter (where report_group = 'expense') as expense,
                          sum(amount) filter (where report_group = 'fixed_assets') as fixed_assets
                     from s group by 1, 2
                   union all
                   select 'total', null,
                          -sum(amount) filter (where report_group = 'income'),
                          sum(amount) filter (where report_group = 'expense'),
                          sum(amount) filter (where report_group = 'fixed_assets')
                     from s)
           select row_kind, code, coalesce(income, 0)::text as income, coalesce(expense, 0)::text as expense,
                  coalesce(fixed_assets, 0)::text as fixed_assets
             from grouped`,
          [companyId, axisId, FROM, TO],
        ),
      );
      const key = (kind: string, code: string | null): string => `${kind}:${code ?? ''}`;
      const expected = new Map(report.map((r) => [key(r.row_kind, r.code), [cents(r.direct_income), cents(r.direct_expense), cents(r.direct_fixed_assets)]]));
      const actual = new Map(viewed.map((r) => [key(r.row_kind, r.code), [cents(r.income), cents(r.expense), cents(r.fixed_assets)]]));
      // The report always has an unassigned row; the view has one only when a line is left unsplit.
      if (!actual.has('unassigned:')) actual.set('unassigned:', ['0.00', '0.00', '0.00']);
      expect(Object.fromEntries(actual)).toEqual(Object.fromEntries(expected));
      expect(n(expected.get('total:')?.[0])).toBeGreaterThan(0);
    });
  }

  it('counts a line split nowhere on an axis, as one row of that axis at 100 %', async () => {
    const unsplit = await asLogin(keyHash, () =>
      rows<{ axis_code: string; percentage: string; is_assigned: boolean; line_label: string | null }>(
        db,
        `select s.axis_code, s.percentage::text, s.is_assigned, l.line_label
           from ekwo.reporting_analytic_shares s
           join ekwo.reporting_entry_lines l using (entry_line_id)
          where s.company_id = $1 and s.value_id is null
          order by s.axis_code, l.line_label`,
        [companyId],
      ),
    );
    expect(unsplit.map((r) => [r.axis_code, r.line_label, n(r.percentage), r.is_assigned])).toEqual([
      ['PROJECT', 'Half split sale', 50, false],
      ['PROJECT', 'Unsplit purchase', 100, false],
      ['SITE', 'Half split sale', 100, false],
      ['SITE', 'Split sale', 100, false],
      ['SITE', 'Unsplit purchase', 100, false],
    ]);
  });

  it('gives the dimensions the rows join on, for the same company', async () => {
    const counts = await asLogin(keyHash, () =>
      one<{ accounts: number; years: number; axes: number; values: number; unjoined: number }>(
        db,
        `select (select count(*) from ekwo.reporting_accounts where company_id = $1)::int as accounts,
                (select count(*) from ekwo.reporting_fiscal_years where company_id = $1)::int as years,
                (select count(*) from ekwo.reporting_analytic_axes where company_id = $1)::int as axes,
                (select count(*) from ekwo.reporting_analytic_values where company_id = $1)::int as values,
                (select count(*) from ekwo.reporting_entry_lines l
                  where l.company_id = $1
                    and (not exists (select 1 from ekwo.reporting_accounts a where a.account_id = l.account_id)
                         or not exists (select 1 from ekwo.reporting_fiscal_years f where f.fiscal_year_id = l.fiscal_year_id)))::int as unjoined`,
        [companyId],
      ),
    );
    const accounts = await one<{ count: number }>(db, `select count(*)::int as count from accounts where company_id = $1`, [companyId]);
    expect(counts).toEqual({ accounts: accounts.count, years: 1, axes: 2, values: 2, unjoined: 0 });
  });
});

describe('the role a BI tool logs in under', () => {
  it('reads no table of the books', async () => {
    for (const table of ['ekwo.entries', 'ekwo.entry_lines', 'ekwo.accounts', 'ekwo.companies', 'ekwo.api_keys', 'budgets.lines']) {
      const message = await asLogin(keyHash, () => expectError(db, `select 1 from ${table} limit 1`));
      expect(message, table).toMatch(/permission denied/);
    }
  });

  it('writes nothing, through a view or a function of the books', async () => {
    for (const statement of [
      `delete from ekwo.reporting_entry_lines`,
      `update ekwo.reporting_accounts set account_name = 'x'`,
      `insert into ekwo.reporting_fiscal_years (fiscal_year_name) values ('x')`,
      `select ekwo.post_document(gen_random_uuid())`,
      `select ekwo.create_api_key(gen_random_uuid(), 'x', '[]'::jsonb, null)`,
    ]) {
      // A view over several tables cannot be written at all; one over a single
      // table could be, and the role is refused by the grant.
      const message = await asLogin(keyHash, () => expectError(db, statement));
      expect(message, statement).toMatch(/permission denied|cannot (delete from|update|insert into) view/);
    }
  });

  it('sees only the company of the key it holds', async () => {
    const companiesSeen = (hash: string | null) =>
      asLogin(hash, async () => {
        const seen = new Set<string>();
        for (const view of [
          'ekwo.reporting_entry_lines',
          'ekwo.reporting_analytic_shares',
          'ekwo.reporting_accounts',
          'ekwo.reporting_fiscal_years',
          'ekwo.reporting_analytic_axes',
          'ekwo.reporting_analytic_values',
        ]) {
          for (const r of await rows<{ company_id: string }>(db, `select distinct company_id from ${view}`)) seen.add(r.company_id);
        }
        return [...seen];
      });
    expect(await companiesSeen(keyHash)).toEqual([companyId]);
    expect(await companiesSeen(otherKeyHash)).toEqual([otherCompanyId]);
    expect(await companiesSeen(null)).toEqual([]);
  });

  it('sees nothing once the key is withdrawn', async () => {
    await asUser(db, ownerId, () => db.query(`select revoke_api_key($1)`, [keyId]));
    const seen = await asLogin(keyHash, () => rows(db, `select 1 from ekwo.reporting_entry_lines`));
    expect(seen).toEqual([]);
  });
});
