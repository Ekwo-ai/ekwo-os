/**
 * Naming the product of an issued document line, through the tools.
 *
 * `set_line_product` and `set_line_products` are a thin call on the schema
 * (decision 0101): the naming answers with the line and the product it names
 * now, the batch answers every pair on its own and sends them a thousand at a
 * time, and a refusal is the database's own sentence with the hint that says
 * what to do.
 */

import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LINE_PRODUCTS_PER_CALL } from '../../packages/core/src/index.js';
import { explain, writeTools, type Backend } from '../../packages/mcp/src/index.js';
import { freshDatabase, one, rows } from '../helpers/db.js';
import { newCompany, newContact, newDocument, type Fixture } from '../helpers/factory.js';
import { roleOf, somePack } from '../helpers/packs.js';
import { backendFor, list, record } from './helpers.js';

const pack = somePack;
const SALES = roleOf(pack, 'sales');

let db: PGlite;
let fx: Fixture;
let backend: Backend;
let customer: string;
let product: string;
let yearStart: string;
let number = 0;

/** A posted invoice of `count` lines that name no product; its lines, in order. */
async function issuedLines(count: number): Promise<string[]> {
  const invoice = await newDocument(db, fx.companyId, {
    docType: 'sale_invoice',
    number: `PRODUCTS-${(number += 1).toString().padStart(4, '0')}`,
    contactId: customer,
    date: yearStart,
    lines: Array.from({ length: count }, (_, i) => ({ name: `Line ${i + 1}`, unitPrice: 40, taxCode: null, accountCode: SALES })),
  });
  await writeTools.postDocument(backend, { document_id: invoice });
  return (await rows<{ id: string }>(db, `select id from document_lines where document_id = $1 order by sequence`, [invoice])).map((r) => r.id);
}

beforeAll(async () => {
  db = await freshDatabase();
  fx = await newCompany(db, { country: pack.manifest.country, name: 'Product tools' });
  backend = backendFor(db, fx.ownerId);
  customer = await newContact(db, fx.companyId, { country: pack.manifest.country, name: 'Northwind Traders' });
  yearStart = (await one<{ d: string }>(db, `select min(start_date)::text as d from fiscal_years where company_id = $1`, [fx.companyId])).d;
  product = (
    await one<{ id: string }>(
      db,
      `insert into products (company_id, code, name, kind) values ($1, 'HOURS', 'Consulting hours', 'service') returning id`,
      [fx.companyId],
    )
  ).id;
}, 180_000);

afterAll(async () => {
  await db.close();
});

describe('set_line_product', () => {
  it('names the line and answers with what it names now', async () => {
    const [line] = await issuedLines(1);
    const named = record(await writeTools.setLineProduct(backend, { line_id: line as string, product_id: product }));
    expect(record(named['document_line'])).toMatchObject({ id: line, product_id: product, name: 'Line 1' });
    expect(named['note']).toMatch(/product_report\(\) counts it/);
  });

  it('answers a second naming with the refusal and its hint', async () => {
    const [line] = await issuedLines(1);
    await writeTools.setLineProduct(backend, { line_id: line as string, product_id: product });
    const refusal = await writeTools.setLineProduct(backend, { line_id: line as string, product_id: product }).then(
      () => undefined,
      (error: Error) => explain(error.message),
    );
    expect(refusal?.message).toMatch(/^line_has_product\b/);
    expect(refusal?.hint).toMatch(/crediting the document/);
  });
});

describe('set_line_products', () => {
  it('answers every pair on its own, across as many calls as the pairs need', async () => {
    const lines = await issuedLines(3);
    const many = LINE_PRODUCTS_PER_CALL + 2;
    // The pairs past the first call name the same three lines again: each is
    // refused on its own row, which is what a connector run twice sees.
    const pairs = Array.from({ length: many }, (_, i) => ({ line_id: lines[i % 3] as string, product_id: product }));
    const answer = record(await writeTools.setLineProducts(backend, { pairs }));
    const answered = list(answer['pairs']);
    expect(answered).toHaveLength(many);
    expect(answer['named']).toBe(3);
    expect(answer['refused']).toBe(many - 3);
    expect(answered.slice(0, 3).map((a) => a['named'])).toEqual([true, true, true]);
    expect(String(answered[3]?.['refusal'])).toMatch(/^line_has_product\b/);
    expect(answered[many - 1]).toMatchObject({ line_id: lines[(many - 1) % 3], named: false });
  });
});
