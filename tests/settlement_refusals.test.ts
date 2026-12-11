/**
 * What the schema refuses around a settlement, by name, and that a refusal
 * writes nothing.
 *
 * A payment booked twice, more matched than a line has open, a figure of
 * settlement keyed by hand, an opening balance with a line that names no
 * account: each of these is refused in SQL, under a code a screen, the command
 * line and an agent show as it is. Each is asked here as a member of the
 * company asks it, and what the ledger held before is what it holds after.
 */

import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, expectError, freshDatabase, one } from './helpers/db.js';
import { newCompany, newContact, newDocument } from './helpers/factory.js';
import { packWhere, roleOf } from './helpers/packs.js';

const NOWHERE = '00000000-0000-4000-8000-000000000000';

let db: PGlite;
let companyId: string;
let ownerId: string;
let customerId: string;
let sales: string;
let bank: string;

/** Everything a settlement or an opening may write, counted and summed. */
const ledger = () =>
  one<Record<string, string>>(
    db,
    `select (select count(*) from entries where company_id = $1)::text as entries,
            (select count(*) from entry_lines where company_id = $1)::text as lines,
            (select coalesce(sum(matched_amount), 0) from entry_lines where company_id = $1)::text as matched,
            (select count(*) from reconciliations where company_id = $1)::text as matchings,
            (select coalesce(sum(amount_paid), 0) from documents where company_id = $1)::text as paid,
            (select coalesce(string_agg(payment_state::text, ',' order by id), '') from documents where company_id = $1) as states`,
    [companyId],
  );

/** The statement is refused under `code`, to the owner, and the ledger is as it was. */
async function refuses(code: string, sql: string, params: unknown[]): Promise<void> {
  const before = await ledger();
  const message = await asUser(db, ownerId, () => expectError(db, sql, params));
  expect(message).toMatch(new RegExp(`^${code}:`));
  expect(await ledger()).toEqual(before);
}

/** A posted sale of `amount`, and the line of it the customer owes. */
async function invoice(amount: number): Promise<{ id: string; line: string }> {
  const id = await newDocument(db, companyId, {
    docType: 'sale_invoice',
    contactId: customerId,
    date: '2026-03-10',
    lines: [{ name: 'A sale', unitPrice: amount, accountCode: sales, taxCode: null }],
  });
  await db.query(`select post_document($1)`, [id]);
  const { line } = await one<{ line: string }>(
    db,
    `select l.id as line from entry_lines l join documents d on d.entry_id = l.entry_id
       join accounts a on a.id = l.account_id where d.id = $1 and a.reconcilable`,
    [id],
  );
  return { id, line };
}

async function draftPayment(amount: number): Promise<string> {
  return (
    await one<{ id: string }>(
      db,
      `insert into payments (company_id, direction, payment_date, amount, contact_id, journal_id)
       values ($1, 'inbound', date '2026-03-20', $2, $3,
               (select id from journals where company_id = $1 and journal_type = 'bank' order by code limit 1))
       returning id`,
      [companyId, amount, customerId],
    )
  ).id;
}

/** A payment of the customer, booked, and the line of it that settles what they owe. */
async function payment(amount: number): Promise<{ id: string; line: string }> {
  const id = await draftPayment(amount);
  await db.query(`select post_payment($1)`, [id]);
  const { line } = await one<{ line: string }>(
    db,
    `select l.id as line from entry_lines l join payments p on p.entry_id = l.entry_id
       join accounts a on a.id = l.account_id where p.id = $1 and a.account_type = 'asset_receivable'`,
    [id],
  );
  return { id, line };
}

beforeAll(async () => {
  const pack = packWhere('names a sales and a bank account', (p) => {
    const roles = p.manifest.defaults.roles;
    return ['sales', 'bank'].every((role) => typeof roles[role] === 'string');
  });
  sales = roleOf(pack, 'sales');
  bank = roleOf(pack, 'bank');
  db = await freshDatabase();
  ({ companyId, ownerId } = await newCompany(db, { country: pack.manifest.country, name: 'Refusals' }));
  customerId = await newContact(db, companyId, { country: pack.manifest.country });
}, 180_000);

afterAll(async () => {
  await db.close();
});

describe('a payment is booked once', () => {
  it('is refused a second time', async () => {
    const { id } = await payment(100);
    await refuses('payment_already_booked', `select post_payment($1)`, [id]);
  });

  it('is refused once it was cancelled, and when it does not exist', async () => {
    const id = await draftPayment(100);
    await db.query(`update payments set state = 'cancelled' where id = $1`, [id]);
    await refuses('payment_cancelled', `select post_payment($1)`, [id]);
    await refuses('unknown_payment', `select post_payment($1)`, [NOWHERE]);
  });
});

describe('a matching takes what is open, and no more', () => {
  it('refuses more than the payment has open, and more than the invoice has', async () => {
    const large = await invoice(300);
    const small = await payment(100);
    await refuses('reconcile_over_credit', `select reconcile($1, $2, 200)`, [large.line, small.line]);

    const little = await invoice(50);
    const much = await payment(400);
    await refuses('reconcile_over_debit', `select reconcile($1, $2, 200)`, [little.line, much.line]);
  });

  it('refuses nothing, less than nothing, and a line already settled whole', async () => {
    const sale = await invoice(100);
    const paid = await payment(100);
    await refuses('reconcile_nothing_left', `select reconcile($1, $2, 0)`, [sale.line, paid.line]);
    await refuses('reconcile_nothing_left', `select reconcile($1, $2, -10)`, [sale.line, paid.line]);

    await asUser(db, ownerId, () => db.query(`select reconcile($1, $2)`, [sale.line, paid.line]));
    const again = await payment(100);
    await refuses('reconcile_nothing_left', `select reconcile($1, $2)`, [sale.line, again.line]);
  });

  it('refuses a line, or a matching, that does not exist', async () => {
    const sale = await invoice(100);
    await refuses('unknown_entry_line', `select reconcile($1, $2)`, [sale.line, NOWHERE]);
    await refuses('unknown_entry_line', `select reconcile($1, $2)`, [NOWHERE, sale.line]);
    await refuses('unknown_reconciliation', `select unreconcile($1)`, [NOWHERE]);
  });
});

describe('what an invoice was paid is read from its matching, never keyed', () => {
  it('refuses the amount paid and the payment state, on an unpaid invoice and on one paid in part', async () => {
    const unpaid = await invoice(100);
    const partly = await invoice(100);
    const { line } = await payment(40);
    await asUser(db, ownerId, () => db.query(`select reconcile($1, $2)`, [partly.line, line]));

    for (const { id } of [unpaid, partly]) {
      await refuses('document_amount_paid_is_derived', `update documents set amount_paid = 100 where id = $1`, [id]);
      await refuses('document_payment_state_is_derived', `update documents set payment_state = 'paid' where id = $1`, [id]);
    }
  });
});

describe('an opening balance says an account and a side for each line', () => {
  const opening = `select opening_balance($1, (select id from fiscal_years where company_id = $1 order by start_date limit 1), $2::jsonb)`;

  it('refuses no line, a line without an account, and a negative amount', async () => {
    await refuses('opening_empty', opening, [companyId, '[]']);
    await refuses('opening_line_without_account', opening, [companyId, JSON.stringify([{ debit: 100 }])]);
    await refuses('opening_negative_amount', opening, [companyId, JSON.stringify([{ account_code: bank, debit: -100 }])]);
  });
});
