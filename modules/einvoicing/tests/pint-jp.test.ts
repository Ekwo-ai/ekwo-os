import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { produceEinvoice } from '@ekwo-ai/core';
import { freshDatabase } from '../../../tests/helpers/db.js';
import { packsWhere } from '../../../tests/helpers/packs.js';
import { decimal, profileOf, sale, seller, type Seller } from './helpers.js';

// What the profile reads of the books beyond the three views every format
// reads: the category of a rate below the standard one, amounts in a currency
// without a decimal part, the invoice a credit note credits, and the tax of
// each rate in the company's currency — for every pack that declares it, with
// every tax it sells under. The rules of the format are tested beside its brick.

const packs = packsWhere('issues in pint-jp', (pack) => profileOf(pack) === 'pint-jp');
const DATE = '2026-11-16';

let db: PGlite;
const sellers: Seller[] = [];

beforeAll(async () => {
  db = await freshDatabase();
  for (const pack of packs) {
    const s = await seller(db, pack, `Invented Seller ${pack.manifest.country}`);
    await db.query(`update companies set tax_number = 'T9999999999999' where id = $1`, [s.companyId]);
    sellers.push(s);
  }
}, 300_000);

afterAll(async () => {
  await db.close();
});

const codes = (violations: { code: string }[]) => [...new Set(violations.map((each) => each.code))].sort();
const flat = (content: string): string => content.replace(/>\s+</g, '><');
const categories = (content: string) => [...new Set([...flat(content).matchAll(/TaxCategory><cbc:ID>([^<]+)</g)].map((each) => each[1]))];
const amounts = (content: string, element: string, currency: string) =>
  [...content.matchAll(new RegExp(`<cbc:${element} currencyID="${currency}">([^<]+)<`, 'g'))].map((each) => each[1] as string);

describe('a sale issued in pint-jp', () => {
  it('issues under every sale tax of the pack, a rate below the highest in the category of a reduced one', async () => {
    for (const s of sellers) {
      const { rows } = await db.query<{ code: string; price_include: boolean; tax_category: string; reduced: boolean }>(
        `select code, price_include, tax_category, tax_category = 'S' and amount < max(amount) over () as reduced from taxes
          where company_id = $1 and applies_to = 'sale' and (valid_to is null or valid_to >= $2::date) order by code`,
        [s.companyId, DATE],
      );
      expect(rows.some((each) => each.reduced)).toBe(true);
      for (const { code, price_include, tax_category, reduced } of rows) {
        const written = await produceEinvoice(s.backend, await sale(db, { ...s, tax: code }, { date: DATE }));
        // The net price of a price keyed with its tax in it is not in the books.
        expect(codes(written.violations), code).toEqual(price_include ? ['ibr-026', 'ibr-027'] : []);
        expect(categories(written.content), code).toEqual([reduced ? 'AA' : tax_category]);
        // A unit price, and what is taken off it, may have a fraction of a yen; no amount has.
        expect(flat(written.content).replace(/<cac:Price>.*?<\/cac:Price>/g, ''), code).not.toMatch(/Amount currencyID="JPY">-?\d+\./);
      }
    }
  });

  it('writes a credit note as the negative of an invoice, and names the one it credits', async () => {
    for (const s of sellers) {
      const invoice = await sale(db, s, { date: DATE });
      const issued = await produceEinvoice(s.backend, invoice);
      const credit = await produceEinvoice(s.backend, await sale(db, s, { docType: 'sale_credit_note', credits: invoice, date: '2026-11-17' }));
      expect(credit.violations).toEqual([]);
      expect(credit.content).toContain('<cbc:InvoiceTypeCode>380<');
      expect(flat(credit.content)).toContain(`<cac:InvoiceDocumentReference><cbc:ID>${issued.number}</cbc:ID><cbc:IssueDate>${DATE}<`);
      expect(amounts(credit.content, 'TaxInclusiveAmount', 'JPY')).toEqual(amounts(issued.content, 'TaxInclusiveAmount', 'JPY').map((each) => `-${each}`));
    }
  });

  it('states the tax of an invoice in another currency as the entry posted it', async () => {
    for (const s of sellers) {
      const id = await sale(db, s, { date: DATE, post: false, lines: [{ name: 'Consulting', quantity: '3', price: '333.33' }] });
      await db.query(`update documents set currency_code = 'USD', exchange_rate = 0.0065 where id = $1`, [id]);
      await db.query(`select post_document($1)`, [id]);
      const { rows } = await db.query<{ tax: string; currency: string }>(
        `select abs(sum(l.credit - l.debit))::text as tax, c.currency_code as currency
           from documents d join entry_lines l on l.entry_id = d.entry_id and l.tax_line and l.posting_type = 'tax'
           join companies c on c.id = d.company_id
          where d.id = $1 group by c.currency_code`,
        [id],
      );
      const posted = rows[0] as (typeof rows)[number];
      const { content, violations } = await produceEinvoice(s.backend, id);
      expect(violations).toEqual([]);
      expect(content).toContain(`<cbc:TaxCurrencyCode>${posted.currency}<`);
      const tax = decimal(posted.tax) as string;
      expect(amounts(content, 'TaxAmount', posted.currency)).toEqual([tax, tax]);
    }
  });
});
