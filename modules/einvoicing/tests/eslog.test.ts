import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { produceEinvoice } from '@ekwo-ai/core';
import { freshDatabase } from '../../../tests/helpers/db.js';
import { packIssuing, sale, seller, type Seller } from './helpers.js';

// What the profile reads of the books beyond the three views every format
// reads: the tax number of a party that has no VAT number, the rate of a
// reverse charge in the attributes of a line, the invoice a credit note
// credits, and the tax in the company's currency. The rules of the format are
// tested beside its brick.

let db: PGlite;
let s: Seller;

beforeAll(async () => {
  db = await freshDatabase();
  s = await seller(db, packIssuing('eslog-2.0'), 'Invented Seller');
  await db.query(`update contacts set identifiers = '{"AHP": "88888888"}' where id = $1`, [s.customerId]);
}, 300_000);

afterAll(async () => {
  await db.close();
});

const post = (id: string) => db.query(`select post_document($1)`, [id]);
const codes = (violations: { code: string }[]) => [...new Set(violations.map((each) => each.code))].sort();
const flat = (content: string): string => content.replace(/>\s+</g, '><');

describe('a sale issued in eslog-2.0', () => {
  it('names a customer that has no VAT number by the tax number its contact keeps, and refuses one with neither', async () => {
    const written = await produceEinvoice(s.backend, await sale(db, s, { date: '2026-11-16' }));
    expect(written.violations).toEqual([]);
    expect(flat(written.content)).toContain('<D_1153>AHP</D_1153><D_1154>88888888</D_1154>');
    const unknown = await produceEinvoice(s.backend, await sale(db, s, { contactId: s.unreachableId, date: '2026-11-16' }));
    expect(codes(unknown.violations)).toEqual(['NBT-013']);
  });

  it('names the invoice a credit note credits', async () => {
    const invoice = await sale(db, s, { date: '2026-11-16' });
    const { number } = await produceEinvoice(s.backend, invoice);
    const credit = await produceEinvoice(s.backend, await sale(db, s, { docType: 'sale_credit_note', credits: invoice, date: '2026-11-17' }));
    expect(credit.violations).toEqual([]);
    expect(flat(credit.content)).toContain('<D_1001>381</D_1001>');
    expect(flat(credit.content)).toMatch(new RegExp(`<D_1153>OI</D_1153><D_1154>${number}</D_1154>.{0,60}<D_2005>384</D_2005><D_2380>2026-11-16<`));
  });

  it('states what the buyer owes under the domestic reverse charge at the rate the line gives, and reports a line without one', async () => {
    const { rows } = await db.query<{ code: string }>(
      `select code from taxes where company_id = $1 and applies_to = 'sale' and treatment = 'domestic_reverse_charge' order by code`,
      [s.companyId],
    );
    expect(rows.length).toBeGreaterThan(0);
    await db.query(`update contacts set tax_number = $2 where id = $1`, [s.customerId, `${s.pack.manifest.country}88888888`]);
    const lines = [{ name: 'Construction', quantity: '1', price: '1000.00' }];
    for (const { code } of rows) {
      const silent = await sale(db, { ...s, tax: code }, { date: '2026-11-16', lines });
      expect(codes((await produceEinvoice(s.backend, silent)).violations), code).toEqual(['NBT-053']);

      const id = await sale(db, { ...s, tax: code }, { date: '2026-11-16', lines, post: false });
      await db.query(`update document_lines set attributes = '{"reverse_charge_rate": "22"}' where document_id = $1`, [id]);
      await post(id);
      const written = await produceEinvoice(s.backend, id);
      expect(written.violations, code).toEqual([]);
      expect(flat(written.content)).toMatch(/<D_5153>OTH<.*<D_5278>22<.*<D_5025>125<\/D_5025><D_5004>1000\.00<.*<D_5025>124<\/D_5025><D_5004>220\.00</);
    }
  });

  it('issues every sale tax that charges nothing, with the sentence that says why', async () => {
    const { rows } = await db.query<{ code: string }>(
      `select code from taxes where company_id = $1 and applies_to = 'sale' and tax_category in ('E', 'G') order by code`,
      [s.companyId],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const { code } of rows) {
      const written = await produceEinvoice(s.backend, await sale(db, { ...s, tax: code }, { date: '2026-11-16' }));
      expect(written.violations, code).toEqual([]);
      expect(flat(written.content)).toContain('<D_4451>AGM</D_4451><C_C107><D_4441>VATEX-');
    }
  });

  it('writes the tax of an invoice in another currency as the entry posted it', async () => {
    const id = await sale(db, s, { date: '2026-11-16', post: false, lines: [{ name: 'Consulting', quantity: '3', price: '333.33' }] });
    await db.query(`update documents set currency_code = 'USD', exchange_rate = 1.16 where id = $1`, [id]);
    await post(id);
    const { rows } = await db.query<{ tax: string; currency: string }>(
      `select abs(sum(l.credit - l.debit))::numeric(18,2)::text as tax, c.currency_code as currency
         from documents d join entry_lines l on l.entry_id = d.entry_id and l.tax_line and l.posting_type = 'tax'
         join companies c on c.id = d.company_id
        where d.id = $1 group by c.currency_code`,
      [id],
    );
    const written = await produceEinvoice(s.backend, id);
    expect(written.violations).toEqual([]);
    expect(flat(written.content)).toContain(`<D_6347>6</D_6347><D_6345>${rows[0]?.currency}</D_6345>`);
    expect(flat(written.content)).toContain(`<D_5025>2</D_5025><D_5004>${rows[0]?.tax}</D_5004>`);
  });
});
