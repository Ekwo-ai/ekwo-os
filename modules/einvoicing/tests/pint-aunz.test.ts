import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { produceEinvoice } from '@ekwo-ai/core';
import { freshDatabase } from '../../../tests/helpers/db.js';
import { packsWhere } from '../../../tests/helpers/packs.js';
import { profileOf, sale, seller, type Seller } from './helpers.js';

// What the profile reads of the books beyond the three views every format
// reads: the business number of the parties, the account in its scheme, the
// invoice a credit note credits, and the tax in the company's currency — for
// every pack that declares it, with every tax it sells under. The rules of the
// format are tested beside its brick.

const packs = packsWhere('issues in pint-aunz', (pack) => profileOf(pack) === 'pint-aunz');
/** Invented, with the check digits of their registers. */
const NUMBERS = {
  seller: { ABN: '98999999999', NZBN: '9429999999996' },
  buyer: { ABN: '19888888888', NZBN: '9429888888882' },
};

let db: PGlite;
const sellers: Seller[] = [];

beforeAll(async () => {
  db = await freshDatabase();
  for (const pack of packs) {
    const s = await seller(db, pack, `Invented Seller ${pack.manifest.country}`);
    await db.query(`update companies set identifiers = $2 where id = $1`, [s.companyId, NUMBERS.seller]);
    await db.query(`update contacts set identifiers = $2 where id = $1`, [s.customerId, NUMBERS.buyer]);
    sellers.push(s);
  }
}, 300_000);

afterAll(async () => {
  await db.close();
});

const post = (id: string) => db.query(`select post_document($1)`, [id]);
const codes = (violations: { code: string }[]) => [...new Set(violations.map((each) => each.code))].sort();
const flat = (content: string): string => content.replace(/>\s+</g, '><');

describe('a sale issued in pint-aunz', () => {
  it('names each party by the business number of its country, and reports one without', async () => {
    const schemes = new Set<string>();
    for (const s of sellers) {
      const written = await produceEinvoice(s.backend, await sale(db, s, { date: '2026-11-16' }));
      expect(written.violations, s.pack.manifest.country).toEqual([]);
      const named = [...written.content.matchAll(/<cbc:CompanyID schemeID="(\d+)">(\d+)</g)];
      expect(named.map((each) => each[2])).toEqual(
        named[0]?.[1] === '0151' ? [NUMBERS.seller.ABN, NUMBERS.buyer.ABN] : [NUMBERS.seller.NZBN, NUMBERS.buyer.NZBN],
      );
      schemes.add(named[0]?.[1] ?? '');

      const unknown = await produceEinvoice(s.backend, await sale(db, s, { contactId: s.unreachableId, date: '2026-11-16' }));
      expect(codes(unknown.violations)).toEqual([expect.stringMatching(/^aligned-ibr-00[45]-aunz$/), 'ibr-080']);
    }
    expect([...schemes].sort()).toEqual(['0088', '0151']);
  });

  it('issues under every sale tax of the pack, and reports a price keyed with its tax in it, whose net price the books do not say', async () => {
    for (const s of sellers) {
      const { rows } = await db.query<{ code: string; price_include: boolean }>(
        `select code, price_include from taxes where company_id = $1 and applies_to = 'sale' order by code`,
        [s.companyId],
      );
      expect(rows.length).toBeGreaterThan(5);
      for (const { code, price_include } of rows) {
        const written = await produceEinvoice(s.backend, await sale(db, { ...s, tax: code }, { date: '2026-11-16' }));
        expect(codes(written.violations), code).toEqual(price_include ? ['aligned-ibrp-053', 'ibr-026', 'ibr-027'] : []);
        expect(flat(written.content), code).not.toContain('<cac:TaxScheme><cbc:ID>VAT<');
      }
    }
  });

  it('names the invoice a credit note credits', async () => {
    for (const s of sellers) {
      const invoice = await sale(db, s, { date: '2026-11-16' });
      const { number } = await produceEinvoice(s.backend, invoice);
      const credit = await produceEinvoice(s.backend, await sale(db, s, { docType: 'sale_credit_note', credits: invoice, date: '2026-11-17' }));
      expect(credit.violations).toEqual([]);
      expect(flat(credit.content)).toContain(`<cac:InvoiceDocumentReference><cbc:ID>${number}</cbc:ID><cbc:IssueDate>2026-11-16<`);
    }
  });

  it('writes the tax of an invoice in another currency as the entry posted it', async () => {
    for (const s of sellers) {
      const id = await sale(db, s, { date: '2026-11-16', post: false, lines: [{ name: 'Consulting', quantity: '3', price: '333.33' }] });
      await db.query(`update documents set currency_code = 'USD', exchange_rate = 0.65 where id = $1`, [id]);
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
      expect(written.content).toContain(`<cbc:TaxCurrencyCode>${rows[0]?.currency}<`);
      expect(written.content).toContain(`<cbc:TaxAmount currencyID="${rows[0]?.currency}">${rows[0]?.tax}<`);
    }
  });
});
