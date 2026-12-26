import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { produceEinvoice } from '@ekwo-ai/core';
import { freshDatabase } from '../../../tests/helpers/db.js';
import { packIssuing, sale, seller, type Seller } from './helpers.js';

// What the profile reads of the books beyond the three views every format
// reads: the registration of the parties, the attributes of a line, the reason
// code of an exemption, the invoice a credit note credits, and the tax in the
// company's currency. The rules of the format are tested beside its brick.

let db: PGlite;
let s: Seller;

beforeAll(async () => {
  db = await freshDatabase();
  s = await seller(db, packIssuing('pint-ae'), 'Invented Seller');
  await db.query(
    `update companies set region = 'Dubai', tax_number = '199999999999903',
            identifiers = '{"TL_AUTHORITY": "Invented Licensing Authority"}' where id = $1`,
    [s.companyId],
  );
  await db.query(
    `update contacts set region = 'Abu Dhabi', tax_number = '188888888888803',
            identifiers = '{"PAS": "X0000001", "PAS_COUNTRY": "BE"}' where id = $1`,
    [s.customerId],
  );
}, 300_000);

afterAll(async () => {
  await db.close();
});

const post = (id: string) => db.query(`select post_document($1)`, [id]);
const codes = (violations: { code: string }[]) => [...new Set(violations.map((each) => each.code))].sort();

describe('a sale issued in pint-ae', () => {
  it('names each party by its registration, its type and who issued it', async () => {
    const written = await produceEinvoice(s.backend, await sale(db, s, { date: '2026-11-16' }));
    expect(written.violations).toEqual([]);
    expect(written.content).toMatch(/<cbc:CompanyID schemeAgencyID="TL" schemeAgencyName="Invented Licensing Authority">99999999</);
    expect(written.content).toMatch(/<cbc:CompanyID schemeAgencyID="PAS" schemeAgencyName="BE">X0000001</);
  });

  it('writes the invoice a credit note credits and the reason its lines carry, and reports a credit note without one', async () => {
    const invoice = await sale(db, s, { date: '2026-11-16' });
    const { number } = await produceEinvoice(s.backend, invoice);
    const silent = await sale(db, s, { docType: 'sale_credit_note', credits: invoice, date: '2026-11-17' });
    expect(codes((await produceEinvoice(s.backend, silent)).violations)).toEqual(['ibr-055-ae', 'ibr-158-ae']);

    const id = await sale(db, s, { docType: 'sale_credit_note', credits: invoice, date: '2026-11-17', post: false });
    await db.query(`update document_lines set attributes = '{"credit_reason": "DL8.61.1.D"}' where document_id = $1`, [id]);
    await post(id);
    const credit = await produceEinvoice(s.backend, id);
    expect(credit.violations).toEqual([]);
    expect(credit.content).toContain('DL8.61.1.D');
    expect(credit.content).toMatch(new RegExp(`<cac:InvoiceDocumentReference>\\s*<cbc:ID>${number}</cbc:ID>\\s*<cbc:IssueDate>2026-11-16<`));
  });

  it('says under which article a line is exempt, by the code of its tax', async () => {
    const { rows } = await db.query<{ code: string; exemption_code: string }>(
      `select code, exemption_code from taxes
        where company_id = $1 and applies_to = 'sale' and tax_category = 'E' order by code`,
      [s.companyId],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const tax of rows) {
      const written = await produceEinvoice(s.backend, await sale(db, { ...s, tax: tax.code }, { date: '2026-11-16' }));
      expect(written.violations, tax.code).toEqual([]);
      expect(written.content).toContain(`<cbc:TaxExemptionReasonCode>${tax.exemption_code}<`);
    }
  });

  it('writes the tax of an invoice in another currency as the entry posted it', async () => {
    const id = await sale(db, s, { date: '2026-11-16', post: false, lines: [{ name: 'Consulting', quantity: '3', price: '333.33' }] });
    await db.query(`update documents set currency_code = 'USD', exchange_rate = 0.27229408 where id = $1`, [id]);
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
    expect(written.content).toContain(`<cbc:TaxAmount currencyID="${rows[0]?.currency}">${rows[0]?.tax}<`);
  });
});
