/**
 * `vat_return` reads the declaration of its period, when there is one.
 *
 * The boxes of `vat_return` are computed from the ledger at every call. A
 * declaration already prepared or filed keeps its own figures, and those are
 * the ones the administration holds; the screens of the application show them
 * beside what the ledger says now (`filing_drift()`). The tool answers the
 * same thing in one optional field, `filing`, and leaves it out — never an
 * error in its place — where there is no declaration, where the caller may
 * not read one, and where the installation has no such objects.
 *
 * The pack is any whose company can invoice a domestic sale into the boxes
 * of its return; nothing here names a country.
 */

import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { filingOf } from '../../packages/core/src/index.js';
import { readTools, type Backend } from '../../packages/mcp/src/index.js';
import { freshDatabase, one } from '../helpers/db.js';
import { newCompany, newContact, newDocument, type Fixture } from '../helpers/factory.js';
import { plainSale } from '../helpers/integrity.js';
import { packWhere } from '../helpers/packs.js';
import { backendFor, list, record } from './helpers.js';

const pack = packWhere('files a periodic return', (p) => p.report !== null && p.report !== undefined);

let db: PGlite;
let fx: Fixture;
let backend: Backend;
let customer: string;
let sale: { taxCode: string; accountCode: string };

async function invoice(number: string, date: string, amount: number): Promise<void> {
  const documentId = await newDocument(db, fx.companyId, {
    docType: 'sale_invoice',
    number,
    contactId: customer,
    date,
    lines: [{ unitPrice: amount, taxCode: sale.taxCode, accountCode: sale.accountCode }],
  });
  await db.query(`select post_document($1)`, [documentId]);
}

async function prepare(from: string, to: string): Promise<string> {
  return (await one<{ id: string }>(db, `select id from prepare_filing($1, $2::date, $3::date)`, [fx.companyId, from, to])).id;
}

async function vat(from: string, to: string, on: Backend = backend): Promise<Record<string, unknown>> {
  return record(await readTools.vatReturn(on, { company_id: fx.companyId, from, to }));
}

beforeAll(async () => {
  db = await freshDatabase();
  fx = await newCompany(db, { country: pack.manifest.country, name: 'A return already filed' });
  backend = backendFor(db, fx.ownerId);
  customer = await newContact(db, fx.companyId, { country: pack.manifest.country, name: 'Hollis Brandt' });
  sale = await plainSale(db, fx.companyId);
}, 180_000);

afterAll(async () => {
  await db?.close();
});

describe('vat_return and the declaration of its period', () => {
  it('leaves filing out where no declaration of the period exists', async () => {
    await invoice('F-NONE-1', '2026-01-15', 1000);
    const answer = await vat('2026-01-01', '2026-01-31');
    expect(list(answer['boxes']).length).toBeGreaterThan(0);
    expect('filing' in answer).toBe(false);
  });

  it('gives a prepared declaration with its state and its boxes, none of them moved', async () => {
    await invoice('F-PREP-1', '2026-02-10', 1000);
    const id = await prepare('2026-02-01', '2026-02-28');
    const answer = await vat('2026-02-01', '2026-02-28');
    const filing = record(answer['filing']);
    expect(filing).toMatchObject({ id, state: 'draft', filed_at: null, reference: null, drifted: false });
    expect(filing['prepared_at']).not.toBeNull();

    const boxes = list(filing['boxes']);
    expect(boxes.length).toBeGreaterThan(0);
    for (const box of boxes) {
      expect(box['ledger']).toBe(box['filed']);
      expect(Number(box['difference'])).toBe(0);
    }
    // The filed figures are those of the live boxes, since nothing moved.
    const live = new Map(
      list(answer['boxes'])
        .filter((box) => box['hidden'] !== true)
        .map((box) => [`${String(box['box'])}/${String(box['kind'])}`, Number(box['amount'])]),
    );
    for (const box of boxes) expect(Number(box['filed'])).toBe(live.get(`${String(box['box'])}/${String(box['kind'])}`));
  });

  it('gives a filed declaration that has drifted, box by box, from filing_drift()', async () => {
    await invoice('F-FILED-1', '2026-03-10', 1000);
    const id = await prepare('2026-03-01', '2026-03-31');
    await db.query(`select file_filing($1, 'REF-ST67')`, [id]);
    // Booked into the period after it went.
    await invoice('F-FILED-2', '2026-03-20', 500);

    const filing = record((await vat('2026-03-01', '2026-03-31'))['filing']);
    expect(filing).toMatchObject({ id, state: 'filed', reference: 'REF-ST67', drifted: true });
    expect(filing['filed_at']).not.toBeNull();

    const drift = (
      await db.query<{ box: string; kind: string; filed: string; ledger: string; difference: string }>(
        `select box, kind, filed::text, ledger::text, difference::text from filing_drift($1)`,
        [id],
      )
    ).rows;
    expect(drift.length).toBeGreaterThan(0);
    const boxes = list(filing['boxes']);
    for (const moved of drift) {
      const box = boxes.find((b) => b['box'] === moved.box && b['kind'] === moved.kind);
      expect(box, `${moved.box}/${moved.kind}`).toBeDefined();
      expect(Number(box?.['filed'])).toBe(Number(moved.filed));
      expect(Number(box?.['ledger'])).toBe(Number(moved.ledger));
      expect(Number(box?.['difference'])).toBe(Number(moved.difference));
    }
    // Every other box held still.
    const named = new Set(drift.map((moved) => `${moved.box}/${moved.kind}`));
    for (const box of boxes.filter((b) => !named.has(`${String(b['box'])}/${String(b['kind'])}`))) {
      expect(box['ledger']).toBe(box['filed']);
      expect(Number(box['difference'])).toBe(0);
    }
  });

  it('leaves filing out, and still answers the live boxes, where the objects are not there', async () => {
    // Refused the way a database without them answers: asynchronously.
    const missing = (what: string): Promise<never> => Promise.reject(new Error(`relation "${what}" does not exist`));
    const older: Backend = {
      ...backend,
      select: (query) => (query.table.startsWith('tax_filing') ? missing(query.table) : backend.select(query)),
    };
    const withoutDrift: Backend = {
      ...backend,
      rpc: (fn, args, schema) => (fn === 'filing_drift' ? missing(fn) : backend.rpc(fn, args, schema)),
    };
    for (const on of [older, withoutDrift]) {
      const answer = await vat('2026-03-01', '2026-03-31', on);
      expect(list(answer['boxes']).length).toBeGreaterThan(0);
      expect('filing' in answer).toBe(false);
    }
    expect(await filingOf(older, { company_id: fx.companyId, report_code: 'ANY', from: '2026-03-01', to: '2026-03-31' })).toBeUndefined();
  });
});
