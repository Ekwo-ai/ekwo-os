import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { produceEinvoice } from '@ekwo-ai/core';
import { freshDatabase } from '../../../tests/helpers/db.js';
import { packsWhere } from '../../../tests/helpers/packs.js';
import { decimal, profileOf, sale, seller, type Seller } from './helpers.js';

// What the profile reads of the books beyond the three views every format
// reads: the exempt category the pack gives a tax as its exemption code, the
// document's own identifier, a company that is registered for no tax, and the
// totals in the company's currency — for every pack that declares it, with
// every tax it sells under. The rules of the format are tested beside its brick.

const packs = packsWhere('issues in pint-sg', (pack) => profileOf(pack) === 'pint-sg');
const DATE = '2026-11-16';

let db: PGlite;
const sellers: Seller[] = [];

beforeAll(async () => {
  db = await freshDatabase();
  for (const pack of packs) sellers.push(await seller(db, pack, `Invented Seller ${pack.manifest.country}`));
}, 300_000);

afterAll(async () => {
  await db.close();
});

const codes = (violations: { code: string }[]) => [...new Set(violations.map((each) => each.code))].sort();
const flat = (content: string): string => content.replace(/>\s+</g, '><');
const categories = (content: string) => [...new Set([...flat(content).matchAll(/TaxCategory><cbc:ID>([^<]+)</g)].map((each) => each[1]))];

describe('a sale issued in pint-sg', () => {
  it('issues under every sale tax of the pack, an exempt one in the category its exemption code names', async () => {
    for (const s of sellers) {
      const { rows } = await db.query<{ code: string; price_include: boolean; exemption_code: string | null; exempt: boolean }>(
        `select code, price_include, exemption_code, treatment = 'exempt' as exempt from taxes
          where company_id = $1 and applies_to = 'sale' and (valid_to is null or valid_to >= $2::date) order by code`,
        [s.companyId, DATE],
      );
      expect(rows.filter((each) => each.exempt).length).toBeGreaterThan(1);
      for (const { code, price_include, exemption_code, exempt } of rows) {
        const id = await sale(db, { ...s, tax: code }, { date: DATE });
        const written = await produceEinvoice(s.backend, id);
        // The net price of a price keyed with its tax in it is not in the books.
        expect(codes(written.violations), code).toEqual(price_include ? ['PEPPOL-EN16931-R120-SG', 'ibr-026', 'ibr-027'] : []);
        expect(written.content, code).toContain(`<cbc:UUID>${id}<`);
        if (exempt) expect(categories(written.content), code).toEqual([exemption_code]);
      }
    }
  });

  it('issues for a company that is registered for no tax, and names nobody by a tax number', async () => {
    for (const s of sellers) {
      const { rows } = await db.query<{ tax_number: string }>(`select tax_number from companies where id = $1`, [s.companyId]);
      await db.query(`update companies set tax_number = null where id = $1`, [s.companyId]);
      const written = await produceEinvoice(s.backend, await sale(db, { ...s, tax: '' }, { date: DATE }));
      await db.query(`update companies set tax_number = $2 where id = $1`, [s.companyId, rows[0]?.tax_number]);
      expect(written.violations).toEqual([]);
      expect(categories(written.content)).toEqual(['NG']);
      expect(written.content).not.toContain('<cac:PartyTaxScheme>');

      const registered = await produceEinvoice(s.backend, await sale(db, { ...s, tax: '' }, { date: DATE }));
      expect(codes(registered.violations)).toContain('BR-CO-04-GST-SG');
    }
  });

  it('names the invoice a credit note credits', async () => {
    for (const s of sellers) {
      const invoice = await sale(db, s, { date: DATE });
      const { number } = await produceEinvoice(s.backend, invoice);
      const credit = await produceEinvoice(s.backend, await sale(db, s, { docType: 'sale_credit_note', credits: invoice, date: '2026-11-17' }));
      expect(credit.violations).toEqual([]);
      expect(flat(credit.content)).toContain(`<cac:InvoiceDocumentReference><cbc:ID>${number}</cbc:ID><cbc:IssueDate>${DATE}<`);
    }
  });

  it('states the tax of an invoice in another currency as the entry posted it, and the totals it makes', async () => {
    for (const s of sellers) {
      const id = await sale(db, s, { date: DATE, post: false, lines: [{ name: 'Consulting', quantity: '3', price: '333.33' }] });
      await db.query(`update documents set currency_code = 'USD', exchange_rate = 0.75 where id = $1`, [id]);
      await db.query(`select post_document($1)`, [id]);
      const { rows } = await db.query<{ tax: string; net: string; total: string; currency: string }>(
        `select tax::text, net::text, (net + tax)::text as total, currency from (
           select abs(sum(l.credit - l.debit))::numeric(18,2) as tax, round(d.amount_untaxed / d.exchange_rate, 2)::numeric(18,2) as net,
                  c.currency_code as currency
             from documents d join entry_lines l on l.entry_id = d.entry_id and l.tax_line and l.posting_type = 'tax'
             join companies c on c.id = d.company_id
            where d.id = $1 group by c.currency_code, d.amount_untaxed, d.exchange_rate) posted`,
        [id],
      );
      const posted = rows[0] as (typeof rows)[number];
      const { content, violations } = await produceEinvoice(s.backend, id);
      expect(violations).toEqual([]);
      expect(content).toContain(`<cbc:TaxCurrencyCode>${posted.currency}<`);
      expect(content).toContain(`<cbc:TaxAmount currencyID="${posted.currency}">${posted.tax}<`);
      const stated = [...content.matchAll(/<cbc:DocumentDescription>([^<]+)</g)].map((each) => decimal(each[1]));
      expect(stated).toEqual([decimal(posted.net), decimal(posted.total)]);
    }
  });
});
