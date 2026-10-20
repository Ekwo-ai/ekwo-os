/**
 * A document is created in one call (decision 0083).
 *
 * `create_document()` is what a caller with nothing but the API calls — a
 * member signed in, or another application holding a machine key — and what
 * the core calls too. So it is tested here against the schema: one
 * transaction, the lines resolved by the database, idempotent by
 * `client_ref`, and refusals that carry a name and an SQLSTATE.
 */

import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, freshDatabase, one, rows } from './helpers/db.js';
import { newCompany, newContact, newUser } from './helpers/factory.js';
import { roleOf, somePack } from './helpers/packs.js';

const HOME = somePack.manifest.country;
const SALES = roleOf(somePack, 'sales');

type Row = Record<string, unknown>;

let db: PGlite;
let owner: string;
let viewer: string;
let companyId: string;
let contactId: string;

const CREATE = `select * from create_document(
  p_company_id => $1, p_doc_type => 'sale_invoice', p_contact_id => $2,
  p_document_date => date '2026-06-15', p_lines => $3::jsonb, p_client_ref => $4)`;

/** The error a statement raises, with its SQLSTATE. */
async function refusal(run: () => Promise<unknown>): Promise<{ message: string; code: string }> {
  try {
    await run();
  } catch (error) {
    return { message: (error as Error).message, code: String((error as { code?: unknown }).code) };
  }
  throw new Error('expected a refusal');
}

async function count(table: string): Promise<number> {
  const row = await one<{ n: number }>(db, `select count(*)::int as n from ${table} where company_id = $1`, [companyId]);
  return row.n;
}

async function create(as: string, lines: unknown[], ref: string | null = null, company = companyId): Promise<Row> {
  return asUser(db, as, () => one<Row>(db, CREATE, [company, contactId, JSON.stringify(lines), ref]));
}

beforeAll(async () => {
  db = await freshDatabase();
  owner = await newUser(db);
  viewer = await newUser(db);
  companyId = (await newCompany(db, { country: HOME, ownerId: owner })).companyId;
  contactId = await newContact(db, companyId, { name: 'Customer Example' });
  await db.query(`insert into company_members (company_id, user_id, role) values ($1, $2, 'viewer')`, [companyId, viewer]);
  // Two taxes at one rate nobody else uses, so that a rate names one of them
  // or both, whatever the pack carries.
  await db.query(
    `insert into taxes (company_id, code, name, amount_type, amount, applies_to)
     values ($1, 'TEST-1313', 'Test 13.13', 'percent', 13.13, 'sale'),
            ($1, 'TEST-1414-A', 'Test 14.14 A', 'percent', 14.14, 'sale'),
            ($1, 'TEST-1414-B', 'Test 14.14 B', 'percent', 14.14, 'both')`,
    [companyId],
  );
});

afterAll(async () => {
  await db.close();
});

describe('create_document', () => {
  it('writes the header and its lines in one call, and answers the totals the database derived', async () => {
    const made = await create(owner, [
      { name: 'Advice', quantity: '2', unit_price: '100.00', account_code: SALES, tax_code: 'TEST-1313' },
      { name: 'Travel', unit_price: '50.00', account_code: SALES },
    ]);
    expect(made['replayed']).toBe(false);
    expect(made['state']).toBe('draft');

    const stored = await one<Row>(
      db,
      `select amount_untaxed::text as untaxed, amount_tax::text as tax, amount_total::text as total, currency_code,
              (select currency_code from companies where id = $2) as home
         from documents where id = $1`,
      [made['document_id'], companyId],
    );
    expect(String(made['amount_untaxed'])).toBe(stored['untaxed']);
    expect(String(made['amount_total'])).toBe(stored['total']);
    expect(stored['untaxed']).toBe('250.00');
    expect(stored['currency_code']).toBe(stored['home']);

    const lines = await rows<Row>(
      db,
      `select l.sequence, l.name, t.code as tax from document_lines l left join taxes t on t.id = l.tax_id
        where l.document_id = $1 order by l.sequence`,
      [made['document_id']],
    );
    expect(lines).toEqual([
      { sequence: 10, name: 'Advice', tax: 'TEST-1313' },
      { sequence: 20, name: 'Travel', tax: null },
    ]);
  });

  it('creates once under one client_ref, and answers the first document with replayed', async () => {
    const lines = [{ name: 'Once', unit_price: '10.00', account_code: SALES }];
    const first = await create(owner, lines, 'order-42');
    const before = await count('documents');
    const second = await create(owner, lines, 'order-42');
    expect(second['document_id']).toBe(first['document_id']);
    expect(second['replayed']).toBe(true);
    expect(await count('documents')).toBe(before);
    expect(await one(db, `select count(*)::int as n from document_lines where document_id = $1`, [first['document_id']])).toEqual({ n: 1 });
  });

  it('finds a tax by its rate and the direction of the document, when exactly one answers', async () => {
    const made = await create(owner, [{ name: 'By rate', unit_price: '100.00', account_code: SALES, tax_rate: '13.13' }]);
    const tax = await one<Row>(
      db,
      `select t.code from document_lines l join taxes t on t.id = l.tax_id where l.document_id = $1`,
      [made['document_id']],
    );
    expect(tax['code']).toBe('TEST-1313');
  });

  it('refuses a rate several taxes share, naming them, and writes nothing', async () => {
    const before = await count('documents');
    const said = await refusal(() =>
      create(owner, [{ name: 'Ambiguous', unit_price: '1.00', account_code: SALES, tax_rate: '14.14' }]),
    );
    expect(said.code).toBe('22023');
    expect(said.message).toMatch(/^ambiguous_tax: .*TEST-1414-A, TEST-1414-B/);
    expect(await count('documents')).toBe(before);
  });

  it('refuses a rate no tax carries, and a code that does not exist, and writes nothing', async () => {
    const before = await count('documents');
    const rate = await refusal(() => create(owner, [{ name: 'X', unit_price: '1.00', account_code: SALES, tax_rate: '99.99' }]));
    expect(rate).toMatchObject({ code: '22023' });
    expect(rate.message).toMatch(/^unknown_tax_rate:/);
    const code = await refusal(() => create(owner, [{ name: 'X', unit_price: '1.00', account_code: SALES, tax_code: 'NO-SUCH' }]));
    expect(code).toMatchObject({ code: '22023' });
    expect(code.message).toMatch(/^unknown_tax_code: no tax "NO-SUCH"/);
    const mismatch = await refusal(() =>
      create(owner, [{ name: 'X', unit_price: '1.00', account_code: SALES, tax_code: 'TEST-1313', tax_rate: '14.14' }]),
    );
    expect(mismatch.message).toMatch(/^tax_rate_mismatch:/);
    const field = await refusal(() => create(owner, [{ name: 'X', unit_price: '1.00', price: '1.00' }]));
    expect(field.message).toMatch(/^unknown_line_field: line 1 carries price/);
    expect(await count('documents')).toBe(before);
  });

  it('answers a company the caller is not on as one that does not exist', async () => {
    const stranger = await newUser(db);
    const said = await refusal(() => create(stranger, [], null));
    expect(said).toMatchObject({ code: 'P0002' });
    expect(said.message).toMatch(/^unknown_company:/);
  });

  it('refuses a member without documents.write, with the capability named', async () => {
    const said = await refusal(() => create(viewer, [{ name: 'X', unit_price: '1.00', account_code: SALES }]));
    expect(said).toMatchObject({ code: '42501' });
    expect(said.message).toMatch(/^not_allowed: .*documents\.write/);
  });
});

describe('create_document for a machine key', () => {
  async function issue(capabilities: string[]): Promise<string> {
    const key = await asUser(db, owner, () =>
      one<{ secret: string }>(db, `select * from create_api_key($1, 'Billing system', $2::jsonb, null)`, [
        companyId,
        JSON.stringify(capabilities),
      ]),
    );
    return key.secret;
  }

  async function withKey<T>(secret: string, fn: () => Promise<T>): Promise<T> {
    await db.exec(`select set_config('ekwo.installing', '', false); set role authenticated;`);
    await db.query('begin');
    try {
      await db.query(`select * from use_api_key($1)`, [secret]);
      const result = await fn();
      await db.query('commit');
      return result;
    } catch (error) {
      await db.query('rollback');
      throw error;
    } finally {
      await db.exec(`reset role; select set_config('ekwo.installing', 'on', false);`);
    }
  }

  it('creates the document as the issuer of a key holding documents.write, once per client_ref', async () => {
    const secret = await issue(['documents.read', 'documents.write']);
    const lines = JSON.stringify([{ name: 'Subscription', unit_price: '30.00', account_code: SALES, tax_rate: '13.13' }]);
    const first = await withKey(secret, () => one<Row>(db, CREATE, [companyId, contactId, lines, 'billing-7']));
    const again = await withKey(secret, () => one<Row>(db, CREATE, [companyId, contactId, lines, 'billing-7']));
    expect(first['replayed']).toBe(false);
    expect(again).toEqual({ ...first, replayed: true });

    const stored = await one<Row>(
      db,
      `select (select count(*)::int from documents where company_id = $1 and client_ref = 'billing-7') as documents,
              (select count(*)::int from document_lines where document_id = $2) as lines`,
      [companyId, first['document_id']],
    );
    expect(stored).toEqual({ documents: 1, lines: 1 });
  });

  it('refuses a key without documents.write', async () => {
    const secret = await issue(['documents.read']);
    const said = await refusal(() =>
      withKey(secret, () => one<Row>(db, CREATE, [companyId, contactId, '[]', null])),
    );
    expect(said).toMatchObject({ code: '42501' });
    expect(said.message).toMatch(/^not_allowed:/);
  });
});
