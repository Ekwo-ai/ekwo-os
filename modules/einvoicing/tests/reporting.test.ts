import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FISCALISATION_FORMATS, fiscalReport, fiscaliseDocument, recordPayment } from '@ekwo-ai/core';
import { freshDatabase, one } from '../../../tests/helpers/db.js';
import { packWhere } from '../../../tests/helpers/packs.js';
import { sale, seller, standardTaxOf, type Seller } from './helpers.js';

// Reporting, the third fiscalisation regime: the data of a period reported to
// the authority, written by the brick the pack's format names, through the
// method a reporting brick provides — `report`.
//
// Nothing here names a country. The pack is the one that declares a reporting
// regime whose format a brick of this release reports in, and every code is
// read from it: its standard sale tax, and its sale tax due on receipt. What
// is asserted is the core: which documents and payments of a period it reads,
// that it records and sends nothing, and that it refuses by name what is not
// a report.

const pack = packWhere(
  'declares a reporting regime that a brick of this release writes, a standard sale tax and a sale tax due on receipt',
  (p) => {
    const regime = p.documents.einvoice_fiscalisation;
    return (
      regime?.kind === 'reporting' &&
      FISCALISATION_FORMATS[regime.format]?.report !== undefined &&
      standardTaxOf(p) !== undefined &&
      p.taxes.some((t) => t.scope === 'sale' && t.cash_basis && t.valid_to === null)
    );
  },
);
const onReceipt = pack.taxes.find((t) => t.scope === 'sale' && t.cash_basis && t.valid_to === null)!.code;
const PLATFORM = { id: 'ZZ01', name: 'Invented platform' };
const SEPTEMBER = { from: '2026-09-01', to: '2026-09-30' };

let db: PGlite;
let s: Seller;
let taxable: string;

beforeAll(async () => {
  db = await freshDatabase();
  s = await seller(db, pack, 'Reporting Seller');
  // The customers of `seller()` carry no VAT number: persons who are not taxable. This one is taxable, in the company's own country.
  taxable = (
    await one<{ id: string }>(
      db,
      `insert into contacts (company_id, name, contact_type, country, vat_number) values ($1, 'Taxable Buyer', 'customer', $2, $3) returning id`,
      [s.companyId, pack.manifest.country, `${pack.manifest.country}888888888`],
    )
  ).id;
}, 300_000);

afterAll(async () => {
  await db.close();
});

const countOf = async (table: string): Promise<number> =>
  Number((await one<{ n: string }>(db, `select count(*)::text as n from einvoicing.${table} where company_id = $1`, [s.companyId])).n);

/** A sale whose lines name a product of `kind`, posted. */
async function saleOf(kind: 'goods' | 'service', input: Parameters<typeof sale>[2] = {}, as: Seller = s): Promise<string> {
  const documentId = await sale(db, as, { ...input, post: false });
  const product = await one<{ id: string }>(
    db,
    `insert into products (company_id, code, name, kind) values ($1, $2, $2, $3::product_kind) returning id`,
    [s.companyId, `P-${documentId.slice(0, 8)}`, kind],
  );
  await db.query(`update document_lines set product_id = $2 where document_id = $1`, [documentId, product.id]);
  await db.query(`select post_document($1)`, [documentId]);
  return documentId;
}

describe('fiscalReport, under the reporting regime of a pack', () => {
  it('reads the posted sales of the period, writes the file of what it reports, and leaves out what is an electronic invoice', async () => {
    // The identifier the declarant is known by, under the ISO 6523 scheme the brick reads it from; invented.
    await db.query(`update companies set identifiers = '{"0002": "999999999"}' where id = $1`, [s.companyId]);
    await saleOf('goods', { date: '2026-09-03' });
    await saleOf('goods', { date: '2026-09-04', contactId: taxable });
    await sale(db, s, { date: '2026-10-02' });
    await sale(db, s, { date: '2026-09-05', post: false });
    const before = [await countOf('issues'), await countOf('fiscal_chain')];

    const result = await fiscalReport(s.backend, s.companyId, { ...SEPTEMBER, data: 'transactions', platform: PLATFORM, generatedAt: '2026-10-05T09:00:00+02:00', includeFile: true });

    expect(result).toMatchObject({ format: pack.documents.einvoice_fiscalisation!.format, data: 'transactions', period: { from: '2026-09-01', to: '2026-09-30' } });
    const files = result['files'] as Record<string, unknown>[];
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ role: 'SE', invoices: 0, totals: 1, violations: [], sendable: true });
    expect(String(files[0]!['content'])).toMatch(/<TransactionsReport>[\s\S]*<TransactionsCount>1<\/TransactionsCount>/);
    expect((result['skipped'] as { reason: string }[]).map((x) => x.reason)).toEqual([expect.stringMatching(/electronic invoice/)]);
    expect([await countOf('issues'), await countOf('fiscal_chain')]).toEqual(before);
  });

  it('names what the books do not hold, and guesses nothing', async () => {
    // The lines of `sale()` name no product: goods or services is not in the books.
    await sale(db, s, { date: '2026-09-15' });
    const result = await fiscalReport(s.backend, s.companyId, { from: '2026-09-11', to: '2026-09-20', data: 'transactions', platform: null, generatedAt: '2026-10-05T09:00:00+02:00' });
    const [file] = result['files'] as { violations: { code: string }[]; sendable: boolean; content?: string }[];
    expect(file!.violations.map((v) => v.code)).toEqual(expect.arrayContaining(['input:product_kind', 'G6.22']));
    expect(file!.sendable).toBe(false);
    expect(file!.content).toBeUndefined();
  });

  it('reads the payments received in the period, and reports only those that settle a tax due on receipt', async () => {
    const service = await saleOf('service', { date: '2026-08-20', lines: [{ name: 'Repair', quantity: '1', price: '100.00' }] }, { ...s, tax: onReceipt });
    const goods = await saleOf('goods', { date: '2026-08-21', lines: [{ name: 'Chair', quantity: '1', price: '100.00' }] });
    for (const [documentId, date] of [[service, '2026-09-12'], [goods, '2026-09-13'], [service, '2026-10-01']] as const) {
      await recordPayment(s.backend, { company_id: s.companyId, document_id: documentId, amount: '10.00', payment_date: date, journal_code: 'BNK' });
    }

    const result = await fiscalReport(s.backend, s.companyId, { ...SEPTEMBER, data: 'payments', platform: PLATFORM, generatedAt: '2026-10-05T09:00:00+02:00', includeFile: true });

    const files = result['files'] as Record<string, unknown>[];
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ role: 'SE', invoices: 0, totals: 1, violations: [] });
    expect(String(files[0]!['content'])).toMatch(/<PaymentsReport>[\s\S]*<Amount>10\.00<\/Amount>/);
    expect((result['skipped'] as { reason: string }[]).map((x) => x.reason)).toEqual([expect.stringMatching(/due on receipt/)]);
  });

  it('writes no file for a period with nothing to report', async () => {
    const result = await fiscalReport(s.backend, s.companyId, { from: '2025-01-01', to: '2025-01-31', data: 'transactions', platform: PLATFORM });
    expect(result['files']).toEqual([]);
    expect(String(result['note'])).toMatch(/no empty one/);
  });

  it('refuses a kind of data the regime does not report, and a period that runs backwards', async () => {
    await expect(fiscalReport(s.backend, s.companyId, { ...SEPTEMBER, data: 'invoices' })).rejects.toThrow(/^fiscal_report_data_unknown:/);
    await expect(fiscalReport(s.backend, s.companyId, { from: '2026-09-30', to: '2026-09-01', data: 'transactions' })).rejects.toThrow(/^bad_period:/);
  });

  it('refuses a format that writes no report, and refuses to chain a record with a reporting brick', async () => {
    const format = pack.documents.einvoice_fiscalisation!.format;
    const chainOnly = { [format]: { format, brick: '@ekwo-ai/invented', specification: 'Invented 1.0' } };
    await expect(fiscalReport(s.backend, s.companyId, { ...SEPTEMBER, data: 'transactions' }, chainOnly)).rejects.toThrow(/^format_without_report:/);
    const documentId = await sale(db, s, { date: '2026-09-08' });
    const system = { name: 'Invented system', id: 'ZZ', version: '1.0', installation: 'test-1', producerName: 'Invented producer', producerTaxId: 'ZZ999999999' };
    await expect(fiscaliseDocument(s.backend, documentId, { system })).rejects.toThrow(/^fiscal_regime_without_chain:/);
  });
});
