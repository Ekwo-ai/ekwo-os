import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { KSEF_FA3, KsefFa3Error, NAMESPACE } from '../src/index.js';
import {
  correction,
  domestic,
  exempt,
  exportOfGoods,
  foreignCurrency,
  intraCommunityGoods,
  intraCommunityServices,
  notSubject,
  threeRates,
} from './fixtures.js';

const here = dirname(fileURLToPath(import.meta.url));
const tag = (xml: string, name: string): string[] => [...xml.matchAll(new RegExp(`<${name}>([^<]*)</${name}>`, 'g'))].map((m) => m[1] as string);
const codes = (input: Parameters<typeof KSEF_FA3.write>[0]): string[] => KSEF_FA3.write(input).violations.map((each) => each.code);

describe('the file of a posted sale', () => {
  it('a domestic invoice is VAT, names both parties by their NIP, and groups its 23 % in P_13_1 and P_14_1', () => {
    const written = KSEF_FA3.write(domestic());
    expect(written.violations).toEqual([]);
    expect(written).toMatchObject({ rodzajFaktury: 'VAT', filename: 'FV_0001_2026.xml', mediaType: 'application/xml' });
    expect(written.content).toContain(`<Faktura xmlns="${NAMESPACE}">`);
    expect(written.content).toContain('<KodFormularza kodSystemowy="FA (3)" wersjaSchemy="1-0E">FA</KodFormularza>');
    expect(tag(written.content, 'NIP')).toEqual(['9876543210', '1111111111']);
    expect(tag(written.content, 'P_13_1')).toEqual(['10000.00']);
    expect(tag(written.content, 'P_14_1')).toEqual(['2300.00']);
    expect(tag(written.content, 'P_15')).toEqual(['12300.00']);
    expect(tag(written.content, 'P_12')).toEqual(['23']);
    // A section of the books is not a line of the file, and the delivery on the day of issue is no P_6.
    expect(tag(written.content, 'NrWierszaFa')).toEqual(['1']);
    expect(written.content).not.toContain('<P_6>');
    expect(tag(written.content, 'P_18')).toEqual(['2']);
    expect(tag(written.content, 'P_19N')).toEqual(['1']);
    expect(tag(written.content, 'FormaPlatnosci')).toEqual(['6']);
    expect(tag(written.content, 'NrRB')).toEqual(['PL61109010140000071219812874']);
  });

  it('matches its golden file, byte for byte', () => {
    expect(KSEF_FA3.write(domestic()).content).toBe(readFileSync(join(here, 'fixtures', 'FV_0001_2026.xml'), 'utf8'));
  });

  it('writes each rate in its own group, and the delivery date where it differs from the date of issue', () => {
    const written = KSEF_FA3.write(threeRates());
    expect(written.violations).toEqual([]);
    expect(tag(written.content, 'P_6')).toEqual(['2026-02-14']);
    expect(tag(written.content, 'P_13_2')).toEqual(['500.00']);
    expect(tag(written.content, 'P_14_3')).toEqual(['2.50']);
    expect(tag(written.content, 'P_12')).toEqual(['23', '8', '5']);
    expect(tag(written.content, 'P_8B')).toEqual(['1', '2', '0.5']);
  });

  it('an intra-Community supply of goods of the European Union is 0 WDT in P_13_6_2, to the VAT number of the customer', () => {
    const written = KSEF_FA3.write(intraCommunityGoods());
    expect(written.violations).toEqual([]);
    expect(tag(written.content, 'KodUE')).toEqual(['DE']);
    expect(tag(written.content, 'NrVatUE')).toEqual(['999999999']);
    expect(tag(written.content, 'P_12')).toEqual(['0 WDT']);
    expect(tag(written.content, 'P_13_6_2')).toEqual(['5000.00']);
  });

  it('an export is 0 EX in P_13_6_3, to a customer with no tax identifier (BrakID)', () => {
    const written = KSEF_FA3.write(exportOfGoods());
    expect(written.violations).toEqual([]);
    expect(tag(written.content, 'BrakID')).toEqual(['1']);
    expect(tag(written.content, 'P_13_6_3')).toEqual(['2000.00']);
  });

  it('services to a taxable person of another Member State are np II in P_13_9, and reverse charged (P_18)', () => {
    const written = KSEF_FA3.write(intraCommunityServices());
    expect(written.violations).toEqual([]);
    expect(tag(written.content, 'P_12')).toEqual(['np II']);
    expect(tag(written.content, 'P_13_9')).toEqual(['8000.00']);
    expect(tag(written.content, 'P_18')).toEqual(['1']);
  });

  it('services outside the territory are np I in P_13_8', () => {
    const written = KSEF_FA3.write(notSubject());
    expect(written.violations).toEqual([]);
    expect(tag(written.content, 'P_12')).toEqual(['np I']);
    expect(tag(written.content, 'P_13_8')).toEqual(['3000.00']);
  });

  it('an exempt supply is zw in P_13_7, with the provision of its tax in P_19A', () => {
    const written = KSEF_FA3.write(exempt());
    expect(written.violations).toEqual([]);
    expect(tag(written.content, 'P_13_7')).toEqual(['4000.00']);
    expect(tag(written.content, 'P_19')).toEqual(['1']);
    expect(tag(written.content, 'P_19A')).toEqual(['art. 43 ust. 1 pkt 36 ustawy o VAT']);
  });

  it('a credit note is KOR, written by the difference, naming the invoice and the number the system gave it', () => {
    const written = KSEF_FA3.write(correction());
    expect(written.violations).toEqual([]);
    expect(written.rodzajFaktury).toBe('KOR');
    expect(tag(written.content, 'P_13_1')).toEqual(['-2000.00']);
    expect(tag(written.content, 'P_14_1')).toEqual(['-460.00']);
    expect(tag(written.content, 'P_15')).toEqual(['-2460.00']);
    expect(tag(written.content, 'P_8B')).toEqual(['-2']);
    expect(tag(written.content, 'P_11')).toEqual(['-2000.00']);
    expect(tag(written.content, 'PrzyczynaKorekty')).toEqual(['Zwrot dwóch biurek']);
    expect(tag(written.content, 'NrFaKorygowanej')).toEqual(['FV/0001/2026']);
    expect(tag(written.content, 'NrKSeFFaKorygowanej')).toEqual(['9876543210-20260215-0A1B2C-3D4E5F-AB']);
    // Nothing is due on a correction.
    expect(written.content).not.toContain('<Platnosc>');
  });

  it('an invoice in another currency carries the tax in the currency of the books (P_14_1W)', () => {
    const written = KSEF_FA3.write(foreignCurrency());
    expect(written.violations).toEqual([]);
    expect(tag(written.content, 'KodWaluty')).toEqual(['EUR']);
    expect(tag(written.content, 'P_14_1W')).toEqual(['9787.23']);
  });
});

describe('what the books do not hold, named', () => {
  it('a company without a NIP, or with a NIP whose check digit is wrong', () => {
    const input = domestic();
    expect(codes({ ...input, header: { ...input.header, seller_vat_number: null } })).toEqual(['NIP']);
    expect(codes({ ...input, header: { ...input.header, seller_vat_number: 'PL9876543211' } })).toEqual(['NIP']);
  });

  it('an intra-Community supply to a customer without a VAT number of another Member State', () => {
    const input = intraCommunityGoods();
    expect(codes({ ...input, header: { ...input.header, buyer_vat_number: null } })).toEqual(['NrVatUE']);
  });

  it('an exempt supply whose tax names no provision', () => {
    const input = exempt();
    expect(codes({ ...input, taxes: input.taxes.map((tax) => ({ ...tax, exemption_reason: null })) })).toEqual(['P_19A']);
  });

  it('an intra-Community supply of the European Union whose row has a category and no treatment: goods or services, it cannot say', () => {
    const input = intraCommunityGoods();
    expect(codes({ ...input, taxes: input.taxes.map((tax) => ({ ...tax, tax_treatment: null })) })).toEqual(['P_12']);
  });

  it('a rate the structure has no code for', () => {
    const input = domestic();
    expect(codes({ ...input, taxes: input.taxes.map((tax) => ({ ...tax, tax_rate: '19.0000' })) })).toEqual(['P_12']);
  });

  it('a total that is not the bases and the taxes of the groups', () => {
    const input = domestic();
    expect(codes({ ...input, header: { ...input.header, amount_total: '12300.01' } })).toEqual(['P_15']);
  });

  it('a price keyed with its tax in it, which has no net unit price in the books', () => {
    const input = domestic();
    expect(codes({ ...input, lines: input.lines.map((line) => ({ ...line, unit_price_includes_tax: true })) })).toEqual(['P_9A']);
  });

  it('a credit note linked to no invoice', () => {
    expect(codes({ ...correction(), preceding: null })).toEqual(['DaneFaKorygowanej']);
  });

  it('a moment of generation the structure does not take', () => {
    expect(codes({ ...domestic(), generatedAt: '2026-02-15' })).toEqual(['DataWytworzeniaFa']);
  });

  it('refuses a purchase, an unnumbered document and a document with no line', () => {
    const input = domestic();
    expect(() => KSEF_FA3.write({ ...input, header: { ...input.header, doc_type: 'purchase_invoice' } })).toThrow(KsefFa3Error);
    expect(() => KSEF_FA3.write({ ...input, header: { ...input.header, number: null } })).toThrow(KsefFa3Error);
    expect(() => KSEF_FA3.write({ ...input, lines: [] })).toThrow(KsefFa3Error);
  });
});
