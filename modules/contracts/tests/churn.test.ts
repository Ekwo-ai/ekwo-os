import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, expectError, freshDatabase, one, rows } from '../../../tests/helpers/db.js';
import { newCompany, newContact, newUser } from '../../../tests/helpers/factory.js';

// `contracts.churn_by_month()` reads, month by month, the customers and the
// recurring revenue that left with the sale contracts that ended. The period
// read runs from January to April 2026, and each customer below is written
// for one case the function documents:
//
// - A, under contract all along at 100 a month (and 10 a month in another
//   currency);
// - B, whose only contract ends on 31 January at 200 a month: lost in
//   January, since the day after the month it is under contract no more;
// - C, whose contract at 300 ends on 15 February, and who signed another at
//   50 from 10 February: the contract is lost in February, the customer is
//   not;
// - D, a new customer from 10 March at 400: under contract at the start of
//   April, not of March.
//
// A purchase contract that ends and a sale contract still in draft count
// nowhere.

let db: PGlite;
let companyId: string;
let ownerId: string;
let currency: string;
let otherCurrency: string;

interface Read {
  month: string;
  period_from: string;
  period_to: string;
  aggregate: string;
  currency_code: string | null;
  amount: string | null;
}

async function readAs(userId: string, company: string, from: string, to: string): Promise<Read[]> {
  return asUser(db, userId, () =>
    rows<Read>(
      db,
      `select month::text, period_from::text, period_to::text, aggregate, currency_code, amount::text
         from contracts.churn_by_month($1, $2::date, $3::date)`,
      [company, from, to],
    ),
  );
}

/** One figure of a month: with no currency for the customers, in one currency for the revenue. */
const figure = (found: Read[], month: string, aggregate: string, code: string | null = null): string | null | undefined =>
  found.find((row) => row.month === month && row.aggregate === aggregate && row.currency_code === code)?.amount;

/** A contract written as it stands, past the trigger's checks of a move: the module's own table. */
async function contract(
  contact: string,
  number: string,
  fields: { direction?: string; state?: string; starts_on: string; ends_on?: string; currency_code?: string },
): Promise<string> {
  return (
    await one<{ id: string }>(
      db,
      `insert into contracts.contracts (company_id, contact_id, number, name, kind, direction, state, starts_on, ends_on,
                                        currency_code)
       values ($1, $2, $3, $3, 'subscription', $4::contracts.direction, $5::contracts.contract_state, $6, $7, $8)
       returning id`,
      [
        companyId,
        contact,
        number,
        fields.direction ?? 'sale',
        fields.state ?? 'active',
        fields.starts_on,
        fields.ends_on ?? null,
        fields.currency_code ?? null,
      ],
    )
  ).id;
}

async function monthly(contractId: string, unitPrice: string, nextOn: string): Promise<void> {
  await db.query(
    `insert into contracts.schedules (company_id, contract_id, name, quantity, unit_price, frequency, next_on)
     values ($1, $2, 'Line', 1, $3, 'monthly', $4)`,
    [companyId, contractId, unitPrice, nextOn],
  );
}

beforeAll(async () => {
  db = await freshDatabase();
  ({ companyId, ownerId } = await newCompany(db, { name: 'Churning Agreements' }));
  await asUser(db, ownerId, () => db.query(`select enable_module($1, 'contracts')`, [companyId]));
  currency = (await one<{ code: string }>(db, `select currency_code as code from companies where id = $1`, [companyId])).code;
  otherCurrency = (
    await one<{ code: string }>(db, `select code from currencies where code <> $1 and active order by code limit 1`, [currency])
  ).code;
  const a = await newContact(db, companyId, { name: 'Customer A' });
  const b = await newContact(db, companyId, { name: 'Customer B' });
  const c = await newContact(db, companyId, { name: 'Customer C' });
  const d = await newContact(db, companyId, { name: 'Customer D' });
  const supplier = await newContact(db, companyId, { name: 'Supplier', type: 'supplier' });

  await monthly(await contract(a, 'A-1', { starts_on: '2025-06-01' }), '100', '2025-06-01');
  await monthly(await contract(a, 'A-2', { starts_on: '2025-06-01', currency_code: otherCurrency }), '10', '2025-06-01');
  await monthly(await contract(b, 'B-1', { state: 'terminated', starts_on: '2025-06-01', ends_on: '2026-01-31' }), '200', '2025-06-01');
  await monthly(await contract(c, 'C-1', { state: 'expired', starts_on: '2025-06-01', ends_on: '2026-02-15' }), '300', '2025-06-01');
  await monthly(await contract(c, 'C-2', { starts_on: '2026-02-10' }), '50', '2026-02-10');
  await monthly(await contract(d, 'D-1', { starts_on: '2026-03-10' }), '400', '2026-03-10');
  await monthly(
    await contract(supplier, 'P-1', { direction: 'purchase', state: 'expired', starts_on: '2025-06-01', ends_on: '2026-01-31' }),
    '999',
    '2025-06-01',
  );
  await monthly(await contract(b, 'B-DRAFT', { state: 'draft', starts_on: '2026-01-01' }), '999', '2026-01-01');
}, 120_000);

afterAll(async () => {
  await db?.close();
});

describe('contracts.churn_by_month()', () => {
  it('counts the customers under contract at the start of each month, and those lost by the day after its end', async () => {
    const found = await readAs(ownerId, companyId, '2026-01-01', '2026-04-30');
    expect(['2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01'].map((m) => figure(found, m, 'customers_at_start'))).toEqual([
      '3', '2', '2', '3',
    ]);
    // B ends on the last day of January: lost in January. C keeps a contract
    // through February, so nobody is lost then.
    expect(['2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01'].map((m) => figure(found, m, 'customers_lost'))).toEqual([
      '1', '0', '0', '0',
    ]);
    expect(figure(found, '2026-01-01', 'customer_churn')).toBe('0.3333');
    expect(figure(found, '2026-02-01', 'customer_churn')).toBe('0.0000');
  });

  it('reads the recurring revenue lost with the contracts that ended in the month, as it stood at its start', async () => {
    const found = await readAs(ownerId, companyId, '2026-01-01', '2026-04-30');
    // 1 January: A 100, B 200, C 300.
    expect(figure(found, '2026-01-01', 'monthly_recurring_revenue_at_start', currency)).toBe('600.00');
    expect(figure(found, '2026-01-01', 'monthly_recurring_revenue_lost', currency)).toBe('200.00');
    expect(figure(found, '2026-01-01', 'revenue_churn', currency)).toBe('0.3333');
    // 1 February: A 100 and C's first contract 300, lost in the month while
    // C stays a customer by its second.
    expect(figure(found, '2026-02-01', 'monthly_recurring_revenue_at_start', currency)).toBe('400.00');
    expect(figure(found, '2026-02-01', 'monthly_recurring_revenue_lost', currency)).toBe('300.00');
    expect(figure(found, '2026-02-01', 'revenue_churn', currency)).toBe('0.7500');
    expect(figure(found, '2026-03-01', 'revenue_churn', currency)).toBe('0.0000');
  });

  it('says the revenue of a customer on the last day of each month', async () => {
    const found = await readAs(ownerId, companyId, '2026-01-01', '2026-04-30');
    // 31 January: B still runs, 600 over three customers.
    expect(figure(found, '2026-01-01', 'average_revenue_per_customer', currency)).toBe('200.00');
    // 28 February: A 100 and C 50 over two.
    expect(figure(found, '2026-02-01', 'average_revenue_per_customer', currency)).toBe('75.00');
    // 31 March: A 100, C 50 and D 400 over three, rounded at the currency.
    expect(figure(found, '2026-03-01', 'average_revenue_per_customer', currency)).toBe('183.33');
  });

  it('answers each currency on its own rows, never converted or added', async () => {
    const found = await readAs(ownerId, companyId, '2026-01-01', '2026-04-30');
    expect(Number(figure(found, '2026-01-01', 'monthly_recurring_revenue_at_start', otherCurrency))).toBe(10);
    expect(Number(figure(found, '2026-04-01', 'average_revenue_per_customer', otherCurrency))).toBe(10);
    expect(new Set(found.filter((row) => row.currency_code !== null).map((row) => row.currency_code))).toEqual(
      new Set([currency, otherCurrency]),
    );
  });

  it('reads the first and the last month from and to the days asked', async () => {
    const found = await readAs(ownerId, companyId, '2026-01-15', '2026-02-10');
    const january = found.find((row) => row.month === '2026-01-01');
    const february = found.find((row) => row.month === '2026-02-01');
    expect([january?.period_from, january?.period_to]).toEqual(['2026-01-15', '2026-01-31']);
    expect([february?.period_from, february?.period_to]).toEqual(['2026-02-01', '2026-02-10']);
  });

  it('answers a company with no contract with zeros, and no share where nobody was under contract', async () => {
    const empty = await newCompany(db, { name: 'No Agreements' });
    await asUser(db, empty.ownerId, () => db.query(`select enable_module($1, 'contracts')`, [empty.companyId]));
    const found = await readAs(empty.ownerId, empty.companyId, '2026-01-01', '2026-01-31');
    expect(found).toHaveLength(7);
    expect(figure(found, '2026-01-01', 'customers_at_start')).toBe('0');
    expect(figure(found, '2026-01-01', 'customer_churn')).toBeNull();
    const code = (await one<{ code: string }>(db, `select currency_code as code from companies where id = $1`, [empty.companyId])).code;
    expect(Number(figure(found, '2026-01-01', 'monthly_recurring_revenue_at_start', code))).toBe(0);
    expect(figure(found, '2026-01-01', 'revenue_churn', code)).toBeNull();
    expect(figure(found, '2026-01-01', 'average_revenue_per_customer', code)).toBeNull();
  });

  it('refuses a period that is not one', async () => {
    expect(
      await asUser(db, ownerId, () =>
        expectError(db, `select * from contracts.churn_by_month($1, '2026-02-01', '2026-01-01')`, [companyId]),
      ),
    ).toMatch(/^contracts_invalid_period:/);
  });

  it('is refused by name where the module is off, and to a stranger', async () => {
    const off = await newCompany(db, { name: 'Without Contracts' });
    expect(
      await asUser(db, off.ownerId, () =>
        expectError(db, `select * from contracts.churn_by_month($1, '2026-01-01', '2026-01-31')`, [off.companyId]),
      ),
    ).toMatch(/^contracts_module_not_enabled:/);
    const stranger = await newUser(db);
    expect(
      await asUser(db, stranger, () =>
        expectError(db, `select * from contracts.churn_by_month($1, '2026-01-01', '2026-01-31')`, [companyId]),
      ),
    ).toMatch(/^contracts_module_not_enabled:/);
  });
});
