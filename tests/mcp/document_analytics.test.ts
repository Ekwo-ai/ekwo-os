/**
 * The analytic split of a whole posted document, through the tools.
 *
 * `set_document_analytics` is a thin call on the schema (decision 0076): it
 * answers with the shares of the ledger lines it split, `analytic_report`
 * then gives the document to the values named, and a refusal is the
 * database's own sentence with the hint that says what to do.
 */

import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { explain, readTools, writeTools, type Backend } from '../../packages/mcp/src/index.js';
import { freshDatabase, one } from '../helpers/db.js';
import { newCompany, newContact, newDocument, type Fixture } from '../helpers/factory.js';
import { roleOf, somePack } from '../helpers/packs.js';
import { backendFor, list, record } from './helpers.js';

const pack = somePack;
const SALES = roleOf(pack, 'sales');

let db: PGlite;
let fx: Fixture;
let backend: Backend;
let customer: string;
let alpha: string;
let beta: string;
let yearStart: string;
let number = 0;

/** A posted invoice of two lines of 40 on the sales account, untaxed; or a draft. */
async function invoice(post = true): Promise<string> {
  const id = await newDocument(db, fx.companyId, {
    docType: 'sale_invoice',
    number: `SPLIT-${(number += 1).toString().padStart(4, '0')}`,
    contactId: customer,
    date: yearStart,
    lines: [
      { name: 'One', unitPrice: 40, taxCode: null, accountCode: SALES },
      { name: 'Two', unitPrice: 40, taxCode: null, accountCode: SALES },
    ],
  });
  if (post) await writeTools.postDocument(backend, { document_id: id });
  return id;
}

beforeAll(async () => {
  db = await freshDatabase();
  fx = await newCompany(db, { country: pack.manifest.country, name: 'Analytic tools' });
  backend = backendFor(db, fx.ownerId);
  customer = await newContact(db, fx.companyId, { country: pack.manifest.country, name: 'Northwind Traders' });
  yearStart = (await one<{ d: string }>(db, `select min(start_date)::text as d from fiscal_years where company_id = $1`, [fx.companyId])).d;
  const axis = (
    await one<{ id: string }>(db, `insert into analytic_axes (company_id, code, name) values ($1, 'PROJECT', 'Project') returning id`, [
      fx.companyId,
    ])
  ).id;
  const value = async (code: string): Promise<string> =>
    (
      await one<{ id: string }>(db, `insert into analytic_values (company_id, axis_id, code, name) values ($1, $2, $3, $3) returning id`, [
        fx.companyId,
        axis,
        code,
      ])
    ).id;
  alpha = await value('ALPHA');
  beta = await value('BETA');
}, 180_000);

afterAll(async () => {
  await db.close();
});

describe('set_document_analytics', () => {
  it('splits the document, and analytic_report gives it to the values named', async () => {
    const id = await invoice();
    const answer = record(
      await writeTools.setDocumentAnalytics(backend, {
        document_id: id,
        split: [
          { analytic_value_id: alpha, percentage: 75 },
          { analytic_value_id: beta, percentage: 25 },
        ],
      }),
    );
    const shares = list(answer['shares']);
    expect(shares.length).toBe(Number(answer['lines']) * 2);
    expect(answer['note']).toMatch(/analytic_report reads it/);

    const report = record(
      await readTools.analyticReport(backend, { company_id: fx.companyId, axis: 'PROJECT', from: yearStart, to: yearStart }),
    );
    const income = Object.fromEntries(list(report['values']).map((v) => [v['code'], v['direct_income']]));
    expect(income).toEqual({ ALPHA: '60.00', BETA: '20.00' });
  });

  it('answers a draft with the refusal and its hint', async () => {
    const id = await invoice(false);
    const refusal = await writeTools.setDocumentAnalytics(backend, { document_id: id, split: [{ analytic_value_id: alpha, percentage: 100 }] }).then(
      () => undefined,
      (error: Error) => explain(error.message),
    );
    expect(refusal?.message).toMatch(/^document_not_posted\b.*Split the lines of the draft/);
    expect(refusal?.hint).toMatch(/own lines carry its analytic split/);
  });
});
