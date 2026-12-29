/**
 * A subscription business, from its first contract to its figures.
 *
 * `modules/contracts/tests` asks each reading for its own rule. What is asked
 * here is that they hold together on one company: its contracts are written,
 * invoiced, amended and ended through the tools an agent has, in the order the
 * year brings them, and the recurring revenue, the churn and the movements are
 * then worked out by hand and read back — through the tools, and by the
 * functions as a member who opens a screen reads them.
 *
 * The company, its year and every figure are the worked example of
 * `docs/subscription-figures.md`; the last test holds the page to them.
 */

import { readFile } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from '../../packages/mcp/src/index.js';
import { asUser, freshDatabase, one, rows } from '../helpers/db.js';
import { newCompany, newContact } from '../helpers/factory.js';
import { backendFor, record } from './helpers.js';

interface Figure {
  month: string | null;
  aggregate: string;
  currency_code: string | null;
  amount: string | number | null;
}

const FROM = '2026-01-01';
const TO = '2026-06-30';
const MONTHS = ['2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01', '2026-05-01', '2026-06-01'];

let db: PGlite;
let client: Client;
let companyId: string;
let ownerId: string;
let currency: string;
let otherCurrency: string;
let recurring: Figure[];
let churn: Figure[];
let movements: Figure[];

async function call(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const result = (await client.callTool({ name, arguments: { company_id: companyId, ...args } })) as {
    isError?: boolean;
    content: { text: string }[];
  };
  const text = result.content[0]?.text ?? '';
  if (result.isError === true) throw new Error(`${name}: ${text}`);
  return record(JSON.parse(text));
}

/** A running sale contract and its one recurring line, as an agent writes them. */
async function subscribe(
  number: string,
  contactId: string,
  startsOn: string,
  line: Record<string, unknown>,
  terms: Record<string, unknown> = {},
): Promise<{ contract: string; line: string }> {
  const written = await call('contracts_upsert', {
    number,
    patch: { contact_id: contactId, name: number, kind: 'subscription', direction: 'sale', state: 'active', starts_on: startsOn, ...terms },
  });
  const contract = String(record(written['contract'])['id']);
  const scheduled = await call('contracts_schedule', {
    contract_id: contract,
    patch: { name: 'Subscription', frequency: 'monthly', next_on: startsOn, ...line },
  });
  return { contract, line: String(record(scheduled['schedule'])['id']) };
}

const amend = (contract: string, summary: string, effectiveOn: string, changes: Record<string, unknown>) =>
  call('contracts_amend', { contract_id: contract, summary, effective_on: effectiveOn, changes });

const issue = (onDate: string) => call('contracts_issue_due', { on_date: onDate });

/** A figure of a month as a number; null where the reading says there is none. */
function figure(found: Figure[], month: string | null, aggregate: string, code: string | null): number | null {
  const row = found.find((r) => r.month === month && r.aggregate === aggregate && r.currency_code === code);
  if (row === undefined) throw new Error(`no ${aggregate} for ${month ?? 'the day'} in ${code ?? 'no currency'}`);
  return row.amount === null ? null : Number(row.amount);
}

const byMonth = (found: Figure[], aggregate: string, code: string | null): (number | null)[] =>
  MONTHS.map((month) => figure(found, month, aggregate, code));

beforeAll(async () => {
  db = await freshDatabase();
  ({ companyId, ownerId } = await newCompany(db, { name: 'Tidewater Software' }));
  await asUser(db, ownerId, () => db.query(`select enable_module($1, 'contracts')`, [companyId]));
  currency = (await one<{ code: string }>(db, `select currency_code as code from companies where id = $1`, [companyId])).code;
  otherCurrency = (
    await one<{ code: string }>(db, `select code from currencies where code <> $1 and active order by code limit 1`, [currency])
  ).code;
  const party = (name: string) => newContact(db, companyId, { name, type: 'customer' });
  const [alder, birch, cedar, dogwood, elm] = [
    await party('Alder'),
    await party('Birch'),
    await party('Cedar'),
    await party('Dogwood'),
    await party('Elm'),
  ];

  client = new Client({ name: 'test', version: '0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([buildServer(backendFor(db, ownerId), { modules: ['contracts'] }).connect(b), client.connect(a)]);

  // 2025: three customers in the currency of the company, one in another.
  const seats = await subscribe('ALDER-1', alder, '2025-01-01', { quantity: '10', unit_price: '40' });
  const leaving = await subscribe('BIRCH-1', birch, '2025-01-01', { unit_price: '300' });
  const rhythm = await subscribe('CEDAR-1', cedar, '2025-01-01', { unit_price: '100' });
  await subscribe('ELM-1', elm, '2025-01-01', { unit_price: '50' }, {
    currency_code: otherCurrency,
    ends_on: '2025-12-31',
    renewal: 'tacit',
  });
  await issue('2026-02-01');

  // February: Birch gives notice for the end of the month.
  await amend(leaving.contract, 'Notice given', '2026-02-28', { ends_on: '2026-02-28' });
  await issue('2026-03-01');
  // March: Alder takes two more seats from the 15th.
  await amend(seats.contract, 'Two more seats', '2026-03-15', { schedules: { [seats.line]: { quantity: '12' } } });
  await issue('2026-04-01');
  // April: Cedar goes from 100 a month to 1 080 a year from the 15th.
  await amend(rhythm.contract, 'Paid by the year', '2026-04-15', {
    schedules: { [rhythm.line]: { frequency: 'yearly', unit_price: '1080' } },
  });
  // May: Birch comes back. June: Dogwood signs, with a set-up invoiced once.
  await subscribe('BIRCH-2', birch, '2026-05-10', { unit_price: '200' });
  const quarterly = await subscribe('DOGWOOD-1', dogwood, '2026-06-10', { frequency: 'quarterly', unit_price: '600' });
  await call('contracts_schedule', {
    contract_id: quarterly.contract,
    patch: { name: 'Set-up', unit_price: '5000', frequency: 'monthly', next_on: '2026-06-10', until: '2026-06-10' },
  });
  // A contract still being agreed counts nowhere.
  await subscribe('DOGWOOD-2', dogwood, '2026-06-10', { unit_price: '999' }, { state: 'draft' });
  await issue(TO);

  recurring = (await call('contracts_recurring_revenue', { on: TO }))['revenue'] as Figure[];
  churn = (await call('contracts_churn', { from: FROM, to: TO }))['churn'] as Figure[];
  movements = (await call('contracts_revenue_movements', { from: FROM, to: TO }))['movements'] as Figure[];
}, 120_000);

afterAll(async () => {
  await client?.close();
  await db?.close();
});

describe('the figures of a subscription business', () => {
  it('say where the recurring revenue went, month by month', () => {
    //                                                                     Jan  Feb  Mar  Apr  May  Jun
    expect(byMonth(movements, 'monthly_recurring_revenue_at_start', currency)).toEqual([800, 800, 500, 580, 570, 770]);
    expect(byMonth(movements, 'monthly_recurring_revenue_new', currency)).toEqual([0, 0, 0, 0, 0, 200]);
    expect(byMonth(movements, 'monthly_recurring_revenue_reactivated', currency)).toEqual([0, 0, 0, 0, 200, 0]);
    expect(byMonth(movements, 'monthly_recurring_revenue_expansion', currency)).toEqual([0, 0, 80, 0, 0, 0]);
    expect(byMonth(movements, 'monthly_recurring_revenue_contraction', currency)).toEqual([0, 0, 0, 10, 0, 0]);
    expect(byMonth(movements, 'monthly_recurring_revenue_churned', currency)).toEqual([0, 300, 0, 0, 0, 0]);
    expect(byMonth(movements, 'monthly_recurring_revenue_at_end', currency)).toEqual([800, 500, 580, 570, 770, 970]);
  });

  it('say what the customers of a year before bring now', () => {
    // 800 a year before; then 800, 500, 580, 570, 770 — and 770 in June, Dogwood being new.
    expect(byMonth(movements, 'net_revenue_retention', currency)).toEqual([1, 0.625, 0.725, 0.7125, 0.9625, 0.9625]);
  });

  it('say who left, and what left with them', () => {
    expect(byMonth(churn, 'customers_at_start', null)).toEqual([4, 4, 3, 3, 3, 4]);
    expect(byMonth(churn, 'customers_lost', null)).toEqual([0, 1, 0, 0, 0, 0]);
    expect(byMonth(churn, 'customer_churn', null)).toEqual([0, 0.25, 0, 0, 0, 0]);
    expect(byMonth(churn, 'monthly_recurring_revenue_lost', currency)).toEqual([0, 300, 0, 0, 0, 0]);
    expect(byMonth(churn, 'revenue_churn', currency)).toEqual([0, 0.375, 0, 0, 0, 0]);
    // On the last day: 800 over three, Birch still there on 28 February; then over two, three and four.
    expect(byMonth(churn, 'average_revenue_per_customer', currency)).toEqual([266.67, 266.67, 290, 285, 256.67, 242.5]);
  });

  it('say what the contracts in force bring in a year, the set-up and the draft left out', () => {
    expect(figure(recurring, null, 'annual_recurring_revenue', currency)).toBe(11640);
    expect(figure(recurring, null, 'monthly_recurring_revenue', currency)).toBe(970);
    // At the end of each month — its last day, on which Birch is still under contract in February.
    expect(byMonth(recurring, 'monthly_recurring_revenue', currency)).toEqual([800, 800, 580, 570, 770, 970]);
    // Cedar was at 100 a month in 2025, whatever it pays by now.
    expect(figure(recurring, '2025-12-01', 'monthly_recurring_revenue', currency)).toBe(800);
  });

  it('keep another currency on its own rows', () => {
    expect(byMonth(movements, 'monthly_recurring_revenue_at_end', otherCurrency)).toEqual([50, 50, 50, 50, 50, 50]);
    expect(byMonth(movements, 'net_revenue_retention', otherCurrency)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(figure(recurring, null, 'annual_recurring_revenue', otherCurrency)).toBe(600);
  });

  it('agree with each other', () => {
    for (const code of [currency, otherCurrency]) {
      const read = (aggregate: string): number[] => byMonth(movements, `monthly_recurring_revenue_${aggregate}`, code).map(Number);
      const [start, gained, back, more, less, left, end] = [
        'at_start', 'new', 'reactivated', 'expansion', 'contraction', 'churned', 'at_end',
      ].map(read) as [number[], number[], number[], number[], number[], number[], number[]];
      expect(end).toEqual(start.map((value, i) => value + gained[i]! + back[i]! + more[i]! - less[i]! - left[i]!));
      expect(start.slice(1)).toEqual(end.slice(0, -1));
      expect(byMonth(churn, 'monthly_recurring_revenue_at_start', code)).toEqual(start);
      expect(figure(recurring, null, 'annual_recurring_revenue', code)).toBe(
        12 * Number(figure(recurring, null, 'monthly_recurring_revenue', code)),
      );
    }
  });

  it('are the same for a member who reads the functions, as a screen does', async () => {
    const plain = (found: Figure[]): unknown[] =>
      found.map((r) => [r.month, r.aggregate, r.currency_code, r.amount === null ? null : Number(r.amount)]);
    const direct = (from: string, params: unknown[]): Promise<Figure[]> =>
      asUser(db, ownerId, () =>
        rows<Figure>(db, `select month::text, aggregate, currency_code, amount::text from contracts.${from}`, [companyId, ...params]),
      );
    expect(plain(recurring)).toEqual(plain(await direct('recurring_revenue($1, $2::date)', [TO])));
    expect(plain(churn)).toEqual(plain(await direct('churn_by_month($1, $2::date, $3::date)', [FROM, TO])));
    expect(plain(movements)).toEqual(plain(await direct('revenue_movements_by_month($1, $2::date, $3::date)', [FROM, TO])));
  });

  it('are the ones the page shows', async () => {
    const page = await readFile(new URL('../../docs/subscription-figures.md', import.meta.url), 'utf8');
    const cells = (label: string): string[] | undefined =>
      page
        .split('\n')
        .map((line) => line.split('|').map((cell) => cell.trim()).slice(1, -1))
        .find((row) => row[0] === label && row.length === MONTHS.length + 1)
        ?.slice(1);
    const amounts = (values: (number | null)[]): string[] => values.map(String);
    const shares = (values: (number | null)[]): string[] => values.map((value) => `${Number((Number(value) * 100).toFixed(2))} %`);
    for (const [label, aggregate] of [
      ['Start', 'at_start'], ['New', 'new'], ['Reactivated', 'reactivated'], ['Expansion', 'expansion'],
      ['Contraction', 'contraction'], ['Churned', 'churned'], ['End', 'at_end'],
    ] as const) {
      expect(cells(label), label).toEqual(amounts(byMonth(movements, `monthly_recurring_revenue_${aggregate}`, currency)));
    }
    expect(cells('Net revenue retention')).toEqual(shares(byMonth(movements, 'net_revenue_retention', currency)));
    expect(cells('Customers at the start')).toEqual(amounts(byMonth(churn, 'customers_at_start', null)));
    expect(cells('Customers lost')).toEqual(amounts(byMonth(churn, 'customers_lost', null)));
    expect(cells('Customer churn')).toEqual(shares(byMonth(churn, 'customer_churn', null)));
    expect(cells('Revenue churn')).toEqual(shares(byMonth(churn, 'revenue_churn', currency)));
    expect(cells('Average revenue per customer')).toEqual(amounts(byMonth(churn, 'average_revenue_per_customer', currency)));
  });
});
