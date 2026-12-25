import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { produceEinvoice } from '@ekwo-ai/core';
import { freshDatabase } from '../../../tests/helpers/db.js';
import { packIssuing, sale, seller, type Seller } from './helpers.js';

// What the profile reads of the books beyond the three views every format
// reads: the invoice a credit note credits, and the tax number of a seller
// without a VAT identifier. The rules of the format are tested beside its brick.

let db: PGlite;
let s: Seller;

beforeAll(async () => {
  db = await freshDatabase();
  s = await seller(db, packIssuing('xrechnung'), 'Invented Seller');
  await db.query(`update companies set email = 'billing@seller.example.test', phone = '+49 30 0000000' where id = $1`, [s.companyId]);
}, 300_000);

afterAll(async () => {
  await db.close();
});

describe('a sale issued in xrechnung', () => {
  it('names the invoice a credit note credits', async () => {
    const invoice = await sale(db, s, { date: '2026-11-16' });
    const credit = await produceEinvoice(s.backend, await sale(db, s, { docType: 'sale_credit_note', credits: invoice, date: '2026-11-17' }));
    const { number } = await produceEinvoice(s.backend, invoice);
    expect(credit.violations).toEqual([]);
    expect(credit.content).toMatch(new RegExp(`<cac:InvoiceDocumentReference>\\s*<cbc:ID>${number}</cbc:ID>\\s*<cbc:IssueDate>2026-11-16<`));
  });

  it('addresses a customer registered on no network by its e-mail address, and refuses one with neither', async () => {
    const id = await sale(db, s, { contactId: s.unreachableId, date: '2026-11-16' });
    expect((await produceEinvoice(s.backend, id)).violations.map((each) => each.code)).toEqual(['PEPPOL-EN16931-R010']);
    await db.query(`update contacts set email = 'inbox@buyer.example.test' where id = $1`, [s.unreachableId]);
    const reachable = await produceEinvoice(s.backend, id);
    expect(reachable.violations).toEqual([]);
    expect(reachable.content).toContain('<cbc:EndpointID schemeID="EM">inbox@buyer.example.test</cbc:EndpointID>');
  });

  it('identifies a seller without a VAT identifier by the tax number its company keeps', async () => {
    await db.query(`update companies set tax_number = null where id = $1`, [s.companyId]);
    const id = await sale(db, s, { date: '2026-11-18' });
    expect((await produceEinvoice(s.backend, id)).violations.map((each) => each.code).sort()).toEqual(['BR-DE-16', 'BR-S-02']);
    await db.query(`update companies set identifiers = '{"FC": "99/999/99999"}' where id = $1`, [s.companyId]);
    const written = await produceEinvoice(s.backend, id);
    expect(written.violations).toEqual([]);
    expect(written.content).toMatch(/<cbc:CompanyID>99\/999\/99999<\/cbc:CompanyID>\s*<cac:TaxScheme>\s*<cbc:ID>FC</);
  });
});
