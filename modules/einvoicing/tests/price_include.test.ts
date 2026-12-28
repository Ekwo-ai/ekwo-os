import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EINVOICE_FORMATS, netUnitPrice, produceEinvoice, type EinvoiceSource } from '@ekwo-ai/core';
import { freshDatabase, one } from '../../../tests/helpers/db.js';
import { packsWhere } from '../../../tests/helpers/packs.js';
import { profileOf, sale, seller } from './helpers.js';

// A price keyed with its tax in it, as a shop keys it. Every format states the
// price without the tax; the books hold the base of the line and its quantity,
// and the file states the price that gives that base back. Every pack that sells
// under such a tax and issues in a format is here, with every such tax.

const DATE = '2026-11-16';
/** Line prices no rate divides evenly, one of them discounted. */
const LINES = [
  { name: 'Invented lamp', quantity: '3', price: '100.00' },
  { name: 'Invented cable', quantity: '7', price: '19.99', discount: '12.5' },
  { name: 'Invented bulb', quantity: '1000', price: '0.99' },
];

const packs = packsWhere(
  'sells at a price with the tax in it and issues in a format a brick writes',
  (pack) =>
    EINVOICE_FORMATS[String(profileOf(pack))] !== undefined &&
    pack.taxes.some((tax) => tax.price_include && tax.scope === 'sale' && tax.valid_to === null),
);

let db: PGlite;

beforeAll(async () => {
  db = await freshDatabase();
}, 300_000);

afterAll(async () => {
  await db.close();
});

describe('the net price of a line keyed with its tax in it', () => {
  it.each([
    ['100.00', '2', '50.00'],
    ['100.00', '3', '33.333'],
    ['1091', '3', '363.667'],
    ['825.00', '1000', '0.825'],
    ['10.00', '0.5', '20.00'],
    ['-100.00', '3', '-33.333'],
    ['-100.00', '-3', '33.333'],
    ['0.00', '4', '0.00'],
    ['123456.78', '100000', '1.2345678'],
  ])('is %s over %s = %s, with the fewest decimals that give the base back', (base, quantity, price) => {
    expect(netUnitPrice(base, quantity)).toBe(price);
    expect(Math.abs(Number(price) * Number(quantity) - Number(base))).toBeLessThan(0.005);
  });

  it('is not said where there is nothing to divide by', () => {
    expect(netUnitPrice('100.00', '0')).toBeNull();
    expect(netUnitPrice('100.00', null)).toBeNull();
    expect(netUnitPrice(undefined, '1')).toBeNull();
  });
});

describe('a sale at a price with its tax in it', () => {
  for (const pack of packs) {
    const profile = profileOf(pack) as string;
    const taxes = pack.taxes.filter((tax) => tax.price_include && tax.scope === 'sale' && tax.valid_to === null).map((tax) => tax.code);

    it(`${pack.slug}: issued in ${profile} under ${taxes.join(', ')}, each line its quantity times its price`, async () => {
      const s = await seller(db, pack, `Invented Shop ${pack.slug}`);
      // What a format asks of the parties beyond this seller is its own tests' matter; the price is this one's.
      const plain = await produceEinvoice(s.backend, await sale(db, s, { date: DATE, lines: LINES }));
      for (const code of taxes) {
        const id = await sale(db, { ...s, tax: code }, { date: DATE, lines: LINES });
        const written = await produceEinvoice(s.backend, id);
        // No rule is broken that the same sale keyed without the tax does not break.
        expect(written.violations, code).toEqual(plain.violations);

        const { net } = await one<{ net: string }>(db, `select amount_untaxed::text as net from documents where id = $1`, [id]);
        const found = [...written.content.matchAll(
          /<cbc:InvoicedQuantity[^>]*>([^<]+)<[\s\S]*?<cbc:LineExtensionAmount[^>]*>([^<]+)<[\s\S]*?<cbc:PriceAmount[^>]*>([^<]+)</g,
        )].map((each) => each.slice(1).map(Number) as [number, number, number]);
        expect(found).toHaveLength(LINES.length);
        for (const [quantity, amount, price] of found) expect(Math.abs(quantity * price - amount), code).toBeLessThan(0.005 + 1e-9);
        expect(found.reduce((total, [, amount]) => total + amount, 0), code).toBeCloseTo(Number(net), 6);
      }
    });
  }

  it('is reported in Factur-X where the line has no quantity to divide by, and written where it has', () => {
    const line = { sequence: 10, item_name: 'Invented lamp', quantity: '3', unit_price: '40.00', unit_price_includes_tax: true, amount_untaxed: '100.00', vat_category: 'S', vat_rate: '20' };
    const source = (net: string | null): EinvoiceSource => ({
      header: { doc_type: 'sale_invoice', number: 'INV-1', document_date: DATE, tax_point_date: DATE, currency_code: 'EUR' },
      lines: [{ ...line, net_unit_price: net }],
      taxes: [],
      preceding: null,
    });
    const write = (net: string | null) => EINVOICE_FORMATS['factur-x-en16931']!.write(source(net));
    expect(write(null).violations.map((each) => each.code)).toContain('BR-26');
    expect(write('33.333').violations.map((each) => each.code)).not.toContain('BR-26');
    expect(write('33.333').content).toContain('<ram:ChargeAmount>33.33<');
  });
});
