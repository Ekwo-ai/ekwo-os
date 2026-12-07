/**
 * The budget lines a BI tool reads (`20261207160217_budgets_reporting_lines.sql`,
 * `docs/bi-tools.md`).
 *
 * What is guarded: the rows of `budgets.reporting_lines` add up, account by
 * account, to the `budget` of `budgets.variance()`; joined to the socle's
 * `reporting_entry_lines` the way the documentation writes it, they give its
 * `actual` too, to the cent; the role reads no budget table; and a company
 * whose module is off, or whose key issued for the login does not carry
 * `budgets.read`, gives no row.
 */

import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, expectError, freshDatabase, one, rows } from '../../../tests/helpers/db.js';
import { newCompany, newContact, newDocument } from '../../../tests/helpers/factory.js';
import { packWhere, roleOf } from '../../../tests/helpers/packs.js';

const WITH_BUDGETS = 'budgets_reporting_test_login';
const WITHOUT_BUDGETS = 'budgets_reporting_no_budgets_login';

let db: PGlite;
let companyId: string;
let ownerId: string;
let budgetId: string;
/** A key on the company with these capabilities, issued for the login `login`. */
async function issueFor(login: string, capabilities: string[]): Promise<void> {
  await asUser(db, ownerId, () =>
    db.query(`select * from create_api_key($1, 'BI tool', $2::jsonb, null, 'review', $3)`, [
      companyId,
      JSON.stringify(capabilities),
      login,
    ]),
  );
}

/** What a BI tool connected as `login` runs: nobody signed in, nothing presented. */
async function asLogin<T>(login: string, fn: () => Promise<T>): Promise<T> {
  const { me } = await one<{ me: string }>(db, `select session_user::text as me`);
  await db.exec(
    `select set_config('request.jwt.claims', '', false);
     select set_config('ekwo.installing', '', false);
     set session authorization ${login};`,
  );
  try {
    return await fn();
  } finally {
    await db.exec(
      `set session authorization ${me};
       select set_config('ekwo.installing', 'on', false);`,
    );
  }
}

const cents = (value: unknown): string => Number(value ?? 0).toFixed(2);

beforeAll(async () => {
  const pack = packWhere('names a sales and a purchase account', (p) => {
    const roles = p.manifest.defaults.roles;
    return ['sales', 'purchase'].every((role) => typeof roles[role] === 'string');
  });
  const sales = roleOf(pack, 'sales');
  const purchase = roleOf(pack, 'purchase');
  const country = pack.manifest.country;

  db = await freshDatabase();
  ({ companyId, ownerId } = await newCompany(db, { country, name: 'Budget reporting' }));
  await db.query(`insert into auth.users (id, email) values ($1, 'owner@budget-reporting.test') on conflict do nothing`, [ownerId]);
  await asUser(db, ownerId, () => db.query(`select enable_module($1, 'budgets')`, [companyId]));

  const customer = await newContact(db, companyId, { country, name: 'A customer' });
  const supplier = await newContact(db, companyId, { country, name: 'A supplier', type: 'supplier' });
  const sale = await newDocument(db, companyId, {
    docType: 'sale_invoice',
    contactId: customer,
    date: '2026-03-10',
    lines: [{ unitPrice: 1000, accountCode: sales, taxCode: null }],
  });
  const bought = await newDocument(db, companyId, {
    docType: 'purchase_invoice',
    contactId: supplier,
    date: '2026-04-10',
    lines: [{ unitPrice: 400, accountCode: purchase, taxCode: null }],
  });
  await db.query(`select post_document($1)`, [sale]);
  await db.query(`select post_document($1)`, [bought]);

  budgetId = (
    await one<{ id: string }>(
      db,
      `insert into budgets.budgets (company_id, fiscal_year_id, code, name, state)
       values ($1, (select id from fiscal_years where company_id = $1 limit 1), 'B2026', 'Budget 2026', 'approved')
       returning id`,
      [companyId],
    )
  ).id;
  // Monthly on sales, yearly on purchases.
  await db.query(
    `insert into budgets.lines (budget_id, company_id, account_id, period_start, period_end, amount)
     select $1::uuid, $2::uuid, account_id_by_code($2, $3), make_date(2026, m, 1),
            (make_date(2026, m, 1) + interval '1 month' - interval '1 day')::date, 100
       from generate_series(1, 12) as m
     union all
     select $1, $2, account_id_by_code($2, $4), date '2026-01-01', date '2026-12-31', 500`,
    [budgetId, companyId, sales, purchase],
  );

  await db.exec(`create role ${WITH_BUDGETS} login in role ekwo_reporting;
                 create role ${WITHOUT_BUDGETS} login in role ekwo_reporting;`);
  await issueFor(WITH_BUDGETS, ['entries.read', 'settings.read', 'budgets.read']);
  await issueFor(WITHOUT_BUDGETS, ['entries.read', 'settings.read']);
}, 180_000);

afterAll(async () => {
  await db.close();
});

describe('budget lines for a BI tool', () => {
  for (const [from, to] of [
    ['2026-01-01', '2026-12-31'],
    ['2026-03-01', '2026-03-31'],
  ] as const) {
    it(`give the budget and the actual of budgets.variance() from ${from} to ${to}`, async () => {
      const variance = await rows<{ account_code: string; budget: string; actual: string }>(
        db,
        `select account_code, budget::text, actual::text from budgets.variance($1, $2, $3, $4) order by account_code`,
        [companyId, budgetId, from, to],
      );
      // The join the documentation gives: lines whole inside the period, the
      // ordinary entries of the same period, an income account flipped.
      const viewed = await asLogin(WITH_BUDGETS, () =>
        rows<{ account_code: string; budget: string; actual: string }>(
          db,
          `with planned as (
             select account_id, account_code, account_group, sum(amount) as budget
               from budgets.reporting_lines
              where budget_id = $1 and period_start >= $2::date and period_end <= $3::date
              group by 1, 2, 3)
           select p.account_code, p.budget::text,
                  coalesce((select sum(l.balance) from ekwo.reporting_entry_lines l
                             where l.account_id = p.account_id and l.entry_kind = 'normal'
                               and l.entry_date between $2::date and $3::date), 0)
                  * case when p.account_group = 'income' then -1 else 1 end as actual
             from planned p order by p.account_code`,
          [budgetId, from, to],
        ),
      );
      expect(variance.length).toBeGreaterThan(0);
      expect(viewed.map((r) => [r.account_code, cents(r.budget), cents(r.actual)])).toEqual(
        variance.map((r) => [r.account_code, cents(r.budget), cents(r.actual)]),
      );
    });
  }

  it('read no budget table', async () => {
    for (const table of ['budgets.budgets', 'budgets.lines']) {
      const message = await asLogin(WITH_BUDGETS, () => expectError(db, `select 1 from ${table}`));
      expect(message, table).toMatch(/permission denied/);
    }
  });

  it('give no row to a key without budgets.read, nor once the module is off', async () => {
    expect(await asLogin(WITHOUT_BUDGETS, () => rows(db, `select 1 from budgets.reporting_lines`))).toEqual([]);
    expect((await asLogin(WITH_BUDGETS, () => rows(db, `select 1 from budgets.reporting_lines`))).length).toBe(13);
    await asUser(db, ownerId, () => db.query(`select disable_module($1, 'budgets')`, [companyId]));
    expect(await asLogin(WITH_BUDGETS, () => rows(db, `select 1 from budgets.reporting_lines`))).toEqual([]);
  });
});
