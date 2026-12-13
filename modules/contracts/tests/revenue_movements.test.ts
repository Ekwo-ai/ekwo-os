import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, expectError, freshDatabase, one, rows } from '../../../tests/helpers/db.js';
import { newCompany, newContact, newUser } from '../../../tests/helpers/factory.js';

// `contracts.revenue_movements_by_month()` reads where the monthly recurring
// revenue went, customer by customer, between the start of each month and
// the day after its last. Each customer below is written for one movement:
//
// - A, under contract since June 2025 at 100 a month (and 10 a month in
//   another currency), who adds a second contract at 20 from 10 February: an
//   expansion of 20 in February;
// - B, whose contract at 200 ends on 31 January: churned in January; B signs
//   again at 150 from 5 April: reactivated in April;
// - C, whose contract at 300 ends on 15 February and who signed another at 50
//   from 10 February: a contraction of 250 in February;
// - D, a first customer from 10 March at 400: new in March.
//
// A purchase contract and a sale contract still in draft count nowhere.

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
         from contracts.revenue_movements_by_month($1, $2::date, $3::date)`,
      [company, from, to],
    ),
  );
}

/** One figure of a month, in one currency. */
const figure = (found: Read[], month: string, aggregate: string, code: string): string | null | undefined =>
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

const MOVEMENTS = [
  'monthly_recurring_revenue_at_start',
  'monthly_recurring_revenue_new',
  'monthly_recurring_revenue_reactivated',
  'monthly_recurring_revenue_expansion',
  'monthly_recurring_revenue_contraction',
  'monthly_recurring_revenue_churned',
  'monthly_recurring_revenue_at_end',
];

/** The seven amounts of a month, in the order of MOVEMENTS. */
const month = (found: Read[], first: string, code: string): (string | null | undefined)[] =>
  MOVEMENTS.map((aggregate) => figure(found, first, aggregate, code));

beforeAll(async () => {
  db = await freshDatabase();
  ({ companyId, ownerId } = await newCompany(db, { name: 'Moving Agreements' }));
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
  await monthly(await contract(a, 'A-3', { starts_on: '2026-02-10' }), '20', '2026-02-10');
  await monthly(await contract(b, 'B-1', { state: 'terminated', starts_on: '2025-06-01', ends_on: '2026-01-31' }), '200', '2025-06-01');
  await monthly(await contract(b, 'B-2', { starts_on: '2026-04-05' }), '150', '2026-04-05');
  await monthly(await contract(c, 'C-1', { state: 'expired', starts_on: '2025-06-01', ends_on: '2026-02-15' }), '300', '2025-06-01');
  await monthly(await contract(c, 'C-2', { starts_on: '2026-02-10' }), '50', '2026-02-10');
  await monthly(await contract(d, 'D-1', { starts_on: '2026-03-10' }), '400', '2026-03-10');
  await monthly(await contract(supplier, 'P-1', { direction: 'purchase', starts_on: '2025-06-01' }), '999', '2025-06-01');
  await monthly(await contract(d, 'D-DRAFT', { state: 'draft', starts_on: '2026-01-01' }), '999', '2026-01-01');
}, 120_000);

afterAll(async () => {
  await db?.close();
});

describe('contracts.revenue_movements_by_month()', () => {
  it('reads each movement in the month it happens, customer by customer', async () => {
    const found = await readAs(ownerId, companyId, '2026-01-01', '2026-04-30');
    //                                              start    new     react.  exp.    contr.  churned end
    expect(month(found, '2026-01-01', currency)).toEqual(['600.00', '0.00', '0.00', '0.00', '0.00', '200.00', '400.00']);
    expect(month(found, '2026-02-01', currency)).toEqual(['400.00', '0.00', '0.00', '20.00', '250.00', '0.00', '170.00']);
    expect(month(found, '2026-03-01', currency)).toEqual(['170.00', '400.00', '0.00', '0.00', '0.00', '0.00', '570.00']);
    expect(month(found, '2026-04-01', currency)).toEqual(['570.00', '0.00', '150.00', '0.00', '0.00', '0.00', '720.00']);
  });

  it('adds up: the end of a month is its start and its movements, and the start of the next', async () => {
    const found = await readAs(ownerId, companyId, '2026-01-01', '2026-04-30');
    const firsts = ['2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01'];
    for (const first of firsts) {
      const [start = 0, added = 0, back = 0, expansion = 0, contraction = 0, churned = 0, end = 0] = month(found, first, currency).map(Number);
      expect(start + added + back + expansion - contraction - churned).toBeCloseTo(end, 2);
    }
    firsts.slice(1).forEach((first, i) => {
      expect(figure(found, first, 'monthly_recurring_revenue_at_start', currency)).toBe(
        figure(found, firsts[i] ?? '', 'monthly_recurring_revenue_at_end', currency),
      );
    });
  });

  it('reads the net revenue retention over the customers of twelve months before', async () => {
    // At the end of June 2026 (1 July), twelve months back is 1 July 2025: A
    // 100, B 200 and C 300. They now bring A 120, B 150 and C 50; D, a newer
    // customer, is left out. 320 / 600.
    const found = await readAs(ownerId, companyId, '2026-06-01', '2026-06-30');
    expect(figure(found, '2026-06-01', 'net_revenue_retention', currency)).toBe('0.5333');
    expect(figure(found, '2026-06-01', 'net_revenue_retention', otherCurrency)).toBe('1.0000');
    // Twelve months before the end of April 2026 is 1 May 2025: nobody yet.
    const april = await readAs(ownerId, companyId, '2026-04-01', '2026-04-30');
    expect(figure(april, '2026-04-01', 'net_revenue_retention', currency)).toBeNull();
  });

  it('answers each currency on its own rows, never converted or added', async () => {
    const found = await readAs(ownerId, companyId, '2026-01-01', '2026-04-30');
    expect(month(found, '2026-02-01', otherCurrency).map(Number)).toEqual([10, 0, 0, 0, 0, 0, 10]);
    expect(new Set(found.map((row) => row.currency_code))).toEqual(new Set([currency, otherCurrency]));
  });

  it('reads the first and the last month from and to the days asked, a month ending the day after its last', async () => {
    const found = await readAs(ownerId, companyId, '2026-01-15', '2026-02-12');
    const january = found.find((row) => row.month === '2026-01-01');
    const february = found.find((row) => row.month === '2026-02-01');
    expect([january?.period_from, january?.period_to]).toEqual(['2026-01-15', '2026-01-31']);
    expect([february?.period_from, february?.period_to]).toEqual(['2026-02-01', '2026-02-12']);
    // On 13 February, A's second contract and C's second run, and C's first
    // still does: 100 + 20 for A, 300 + 50 for C.
    expect(figure(found, '2026-02-01', 'monthly_recurring_revenue_expansion', currency)).toBe('70.00');
    expect(figure(found, '2026-02-01', 'monthly_recurring_revenue_at_end', currency)).toBe('470.00');
  });

  it('answers a company with no contract with zeros, and no retention', async () => {
    const empty = await newCompany(db, { name: 'No Agreements' });
    await asUser(db, empty.ownerId, () => db.query(`select enable_module($1, 'contracts')`, [empty.companyId]));
    const found = await readAs(empty.ownerId, empty.companyId, '2026-01-01', '2026-01-31');
    expect(found).toHaveLength(8);
    const code = (await one<{ code: string }>(db, `select currency_code as code from companies where id = $1`, [empty.companyId])).code;
    expect(month(found, '2026-01-01', code).map(Number)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(figure(found, '2026-01-01', 'net_revenue_retention', code)).toBeNull();
  });

  it('refuses a period that is not one', async () => {
    expect(
      await asUser(db, ownerId, () =>
        expectError(db, `select * from contracts.revenue_movements_by_month($1, '2026-02-01', '2026-01-01')`, [companyId]),
      ),
    ).toMatch(/^contracts_invalid_period:/);
  });

  it('is refused by name where the module is off, and to a stranger', async () => {
    const off = await newCompany(db, { name: 'Without Contracts' });
    expect(
      await asUser(db, off.ownerId, () =>
        expectError(db, `select * from contracts.revenue_movements_by_month($1, '2026-01-01', '2026-01-31')`, [off.companyId]),
      ),
    ).toMatch(/^contracts_module_not_enabled:/);
    const stranger = await newUser(db);
    expect(
      await asUser(db, stranger, () =>
        expectError(db, `select * from contracts.revenue_movements_by_month($1, '2026-01-01', '2026-01-31')`, [companyId]),
      ),
    ).toMatch(/^contracts_module_not_enabled:/);
  });
});
