import type { PGlite } from '@electric-sql/pglite';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, expectError, freshDatabase, one } from '../../../tests/helpers/db.js';
import { newCompany, newContact } from '../../../tests/helpers/factory.js';

// What the `contracts` module refuses, each refusal by the name it gives, so
// that a change that lets one through, or renames it, fails here. The other
// tests of the module name the refusals of the paths they walk; this file
// holds the rest. One is left to its comment: `contracts_too_many_periods`
// answers only after a thousand drafts have been written, too heavy for a
// test, and its guard is the same loop counter `contracts_too_many_renewals`
// proves below.

let db: PGlite;
let companyId: string;
let ownerId: string;
let customerId: string;
let contractId: string;

/** A contract written as it stands, past the trigger's checks of a move: the module's own table. */
async function contract(
  number: string,
  fields: { state: string; starts_on: string; ends_on?: string; renewal?: string },
): Promise<string> {
  return (
    await one<{ id: string }>(
      db,
      `insert into contracts.contracts (company_id, contact_id, number, name, kind, direction, state, starts_on, ends_on, renewal)
       values ($1, $2, $3, $3, 'subscription', 'sale', $4::contracts.contract_state, $5, $6, $7::contracts.renewal)
       returning id`,
      [companyId, customerId, number, fields.state, fields.starts_on, fields.ends_on ?? null, fields.renewal ?? 'none'],
    )
  ).id;
}

async function template(name: string, active: boolean): Promise<string> {
  return (
    await one<{ id: string }>(
      db,
      `insert into contracts.templates (company_id, name, category, format, html, variables, active)
       values ($1, $2, 'services', 'html', '<p>{{buyer}}</p>', '[{"key": "buyer", "label": "Buyer", "required": false}]', $3)
       returning id`,
      [companyId, name, active],
    )
  ).id;
}

/** The refusal of one statement, run as the owner. */
const refusal = (sql: string, params: unknown[]): Promise<string> => asUser(db, ownerId, () => expectError(db, sql, params));

beforeAll(async () => {
  db = await freshDatabase();
  ({ companyId, ownerId } = await newCompany(db, { name: 'Refused Agreements' }));
  customerId = await newContact(db, companyId, { name: 'Customer' });
  await asUser(db, ownerId, () => db.query(`select enable_module($1, 'contracts')`, [companyId]));
  contractId = await contract('CTR-1', { state: 'active', starts_on: '2026-01-01' });
}, 120_000);

afterAll(async () => {
  await db?.close();
});

describe('writing a contract', () => {
  it('refuses a contract with no number', async () => {
    expect(await refusal(`select contracts.upsert_contract($1, '  ', '{"name": "Blank"}')`, [companyId])).toMatch(
      /^contracts_bad_contract:/,
    );
  });

  it('refuses fields that are not a JSON object', async () => {
    expect(await refusal(`select contracts.upsert_contract($1, 'CTR-2', '["name"]')`, [companyId])).toMatch(
      /^contracts_bad_patch:/,
    );
  });

  it('refuses a new contract without the fields it needs, naming the first missing', async () => {
    expect(
      await refusal(`select contracts.upsert_contract($1, 'CTR-2', $2)`, [
        companyId,
        { contact_id: customerId, name: 'Hosting', direction: 'sale' },
      ]),
    ).toMatch(/^contracts_missing_field: a new contract needs kind/);
  });

  it('refuses a signed file that is not a file of the company', async () => {
    expect(
      await refusal(`select contracts.upsert_contract($1, 'CTR-1', $2)`, [companyId, { attachment_id: randomUUID() }]),
    ).toMatch(/^contracts_unknown_attachment:/);
  });
});

describe('moving a contract', () => {
  it('refuses to move a contract out of a final state', async () => {
    await contract('CTR-OVER', { state: 'expired', starts_on: '2025-01-01', ends_on: '2025-12-31' });
    expect(await refusal(`select contracts.upsert_contract($1, 'CTR-OVER', '{"state": "active"}')`, [companyId])).toMatch(
      /^contracts_closed: contract CTR-OVER is expired/,
    );
  });

  it('refuses to cancel a running contract, which is terminated', async () => {
    await contract('CTR-RUN', { state: 'active', starts_on: '2026-01-01' });
    expect(await refusal(`select contracts.upsert_contract($1, 'CTR-RUN', '{"state": "cancelled"}')`, [companyId])).toMatch(
      /^contracts_bad_state: contract CTR-RUN is running/,
    );
  });

  it('refuses to terminate a contract never signed, which is cancelled', async () => {
    await contract('CTR-DRAFT', { state: 'draft', starts_on: '2026-01-01' });
    expect(
      await refusal(`select contracts.upsert_contract($1, 'CTR-DRAFT', '{"state": "terminated"}')`, [companyId]),
    ).toMatch(/^contracts_bad_state: contract CTR-DRAFT was never signed/);
  });

  it('refuses to roll the contracts forward without a day', async () => {
    expect(await refusal(`select * from contracts.roll_forward($1, null)`, [companyId])).toMatch(/^contracts_bad_date:/);
  });

  it('refuses a tacit renewal that would repeat more than 500 times, and writes none of it', async () => {
    const daily = await contract('CTR-DAILY', { state: 'active', starts_on: '2020-01-01', ends_on: '2020-01-01', renewal: 'tacit' });
    expect(await refusal(`select * from contracts.roll_forward($1, date '2022-01-01')`, [companyId])).toMatch(
      /^contracts_too_many_renewals: contract CTR-DAILY/,
    );
    const renewals = await one<{ count: number }>(
      db,
      `select count(*)::int as count from contracts.amendments where contract_id = $1`,
      [daily],
    );
    expect(renewals.count).toBe(0);
    // Taken out of the way of the other tests of the file.
    await db.query(`update contracts.contracts set renewal = 'none', ends_on = null where id = $1`, [daily]);
  });
});

describe('writing a schedule', () => {
  it('refuses the schedule of a contract that is not the company’s', async () => {
    expect(
      await refusal(`select contracts.upsert_schedule($1, $2, null, '{"name": "Line"}')`, [companyId, randomUUID()]),
    ).toMatch(/^contracts_unknown_contract:/);
  });

  it('refuses to change a schedule the contract does not have', async () => {
    expect(
      await refusal(`select contracts.upsert_schedule($1, $2, $3, '{"name": "Line"}')`, [companyId, contractId, randomUUID()]),
    ).toMatch(/^contracts_unknown_schedule:/);
  });

  it('refuses a new schedule without the fields it needs, naming the first missing', async () => {
    expect(
      await refusal(`select contracts.upsert_schedule($1, $2, null, $3)`, [
        companyId,
        contractId,
        { name: 'Line', unit_price: '10', frequency: 'monthly' },
      ]),
    ).toMatch(/^contracts_missing_field: a new schedule needs next_on/);
  });

  it('refuses a product the company does not have, by code or by id', async () => {
    expect(
      await refusal(`select contracts.upsert_schedule($1, $2, null, '{"product_code": "NO-SUCH-PRODUCT"}')`, [companyId, contractId]),
    ).toMatch(/^contracts_unknown_product: no product NO-SUCH-PRODUCT/);
    expect(
      await refusal(`select contracts.upsert_schedule($1, $2, null, $3)`, [companyId, contractId, { product_id: randomUUID() }]),
    ).toMatch(/^contracts_unknown_product:/);
  });
});

describe('amending, issuing and reading', () => {
  it('refuses an amendment of a contract that is not the company’s', async () => {
    expect(
      await refusal(`select contracts.amend($1, $2, 'Change', date '2026-06-01', '{"notes": "x"}')`, [companyId, randomUUID()]),
    ).toMatch(/^contracts_unknown_contract:/);
  });

  it('refuses schedules an amendment changes that are not an object by schedule id', async () => {
    expect(
      await refusal(`select contracts.amend($1, $2, 'Change', date '2026-06-01', '{"schedules": ["one"]}')`, [companyId, contractId]),
    ).toMatch(/^contracts_bad_patch: the schedules an amendment changes/);
  });

  it('refuses to issue without a day', async () => {
    expect(await refusal(`select * from contracts.issue_due($1, null)`, [companyId])).toMatch(/^contracts_bad_date:/);
  });

  it('refuses the card of a contract that is not the company’s', async () => {
    expect(await refusal(`select contracts.card_of($1, $2)`, [companyId, randomUUID()])).toMatch(/^contracts_unknown_contract:/);
  });
});

describe('a contract from a template', () => {
  it('refuses a template that is not the company’s', async () => {
    expect(
      await refusal(`select contracts.from_template($1, $2, $3, 'CTR-T1', 'sale', 'service', date '2026-06-01', '{}')`, [
        companyId,
        randomUUID(),
        customerId,
      ]),
    ).toMatch(/^contracts_unknown_template:/);
  });

  it('refuses a template no longer used', async () => {
    const retired = await template('Retired', false);
    expect(
      await refusal(`select contracts.from_template($1, $2, $3, 'CTR-T1', 'sale', 'service', date '2026-06-01', '{}')`, [
        companyId,
        retired,
        customerId,
      ]),
    ).toMatch(/^contracts_template_inactive: template Retired/);
  });

  it('refuses values that are not a JSON object, and a number the company already has', async () => {
    const used = await template('In use', true);
    expect(
      await refusal(`select contracts.from_template($1, $2, $3, 'CTR-T1', 'sale', 'service', date '2026-06-01', '["x"]')`, [
        companyId,
        used,
        customerId,
      ]),
    ).toMatch(/^contracts_bad_patch: the values of the variables/);
    expect(
      await refusal(`select contracts.from_template($1, $2, $3, 'CTR-1', 'sale', 'service', date '2026-06-01', '{}')`, [
        companyId,
        used,
        customerId,
      ]),
    ).toMatch(/^contracts_number_taken:/);
  });
});
