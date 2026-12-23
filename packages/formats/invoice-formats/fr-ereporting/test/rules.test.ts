import { describe, expect, it } from 'vitest';
import { EreportingError, FR_EREPORTING, type ReportInput } from '../src/index.js';
import { COMPANY, EU_CUSTOMER, EU_SUPPLIER, PAYMENTS_PERIOD, document, goods, input, payment, service, tax } from './fixtures.js';

/**
 * One case per rule this package re-reads, each breaking that rule alone on
 * a report that otherwise breaks none. The code is the rule's own code in
 * Annexe 7 v1.9, `xsd:` for a term the schema makes mandatory, and `input:`
 * for what the books do not hold.
 */

const sale = (fields: Parameters<typeof document>[0] = {}) => document({ party: EU_CUSTOMER, ...fields });
const k = tax({ vat_category: 'K', tax_rate: '0', tax_charged: '0.00', exemption_code: 'VATEX-EU-IC' });

const CASES: Array<[string, string, ReportInput]> = [
  ['G6.22', 'no accredited platform named', input({ platform: null, documents: [sale({ taxes: [k] })] })],
  ['G6.22', 'a platform number that is not four characters', input({ platform: { id: 'PA-0001', name: 'P' }, documents: [sale({ taxes: [k] })] })],
  ['G6.26', 'a company without a SIREN', input({ documents: [sale({ taxes: [k], header: { seller_identifiers: {}, seller_registration_number: null } })] })],
  ['G1.104', 'a transmission identifier with a character the rule refuses', input({ transmissionId: 'TR#1', documents: [sale({ taxes: [k] })] })],
  ['G7.53', 'a creation time that is not one', input({ generatedAt: 'yesterday', documents: [sale({ taxes: [k] })] })],
  ['G7.43', 'a file created before its period ends', input({ generatedAt: '2026-09-10T18:00:00+02:00', documents: [sale({ taxes: [k] })] })],
  ['G6.25', 'a period that ends on its first day', input({ period: { start: '2026-09-10', end: '2026-09-10' }, documents: [sale({ taxes: [k] })] })],
  ['G1.36', 'a date before 2000', input({ documents: [sale({ taxes: [k], header: { document_date: '1999-12-31' } })] })],
  ['G1.05', 'an invoice number longer than 35 characters', input({ documents: [sale({ taxes: [k], header: { number: 'F'.repeat(36) } })] })],
  ['input:number', 'an invoice without a number', input({ documents: [sale({ taxes: [k], header: { number: null } })] })],
  ['input:supplier_reference', "a purchase without the supplier's number", input({ documents: [document({ party: EU_SUPPLIER, header: { doc_type: 'purchase_invoice' }, taxes: [k] })] })],
  ['G1.32', 'a credit note that credits no invoice', input({ documents: [sale({ taxes: [k], header: { doc_type: 'sale_credit_note' } })] })],
  ['G6.28', 'a customer outside the European Union with neither an identifier nor a name', input({ documents: [sale({ taxes: [k], header: { buyer_country: 'CH', buyer_name: null } })] })],
  ['G2.19', 'a SIREN that is not nine digits', input({ documents: [sale({ taxes: [k], header: { seller_identifiers: { '0002': '12345' } } })] })],
  ['G2.33', 'a seller identified by SIREN without its VAT number', input({ documents: [sale({ taxes: [k], header: { seller_vat_number: null } })] })],
  ['G6.08', 'a seller without a country', input({ documents: [document({ party: EU_SUPPLIER, header: { doc_type: 'purchase_invoice', supplier_reference: 'X-1', buyer_country: null, buyer_vat_number: 'ES00000001X' } , taxes: [k] })] })],
  ['G2.01', 'a country that is not ISO 3166 alpha-2', input({ documents: [sale({ taxes: [k], header: { buyer_country: 'DEU' } })] })],
  ['G1.10', 'a currency that is not ISO 4217', input({ documents: [sale({ taxes: [k], header: { currency_code: 'EURO' } })] })],
  ['G1.24', 'a rate the specification does not accept', input({ documents: [sale({ taxes: [tax({ tax_rate: '21', tax_charged: '21.00' })] })] })],
  ['G2.31', 'a VAT category the specification does not accept', input({ documents: [sale({ taxes: [tax({ vat_category: 'L' })] })] })],
  ['G1.40', 'an exemption without its code and its reason', input({ documents: [sale({ taxes: [tax({ vat_category: 'E', tax_rate: '0', tax_charged: '0.00' })] })] })],
  ['G1.102', 'an exemption on an invoice whose seller has no VAT number', input({ documents: [document({ party: EU_SUPPLIER, header: { doc_type: 'purchase_invoice', supplier_reference: 'X-1', buyer_vat_number: null, buyer_identifiers: { '0223': 'ES00000001X' } }, taxes: [tax({ vat_category: 'E', tax_rate: '0', tax_charged: '0.00', exemption_code: 'VATEX-EU-132', exemption_reason: 'Exonération' })] })] })],
  ['G6.21', 'the code of a credit note net of tax on an invoice', input({ documents: [sale({ taxes: [tax({ vat_category: 'E', tax_rate: '0', tax_charged: '0.00', exemption_code: 'VATEX-FR-CNWVAT', exemption_reason: 'Avoir net de taxe' })] })] })],
  ['G1.53', 'a header whose totals are not the sum of its taxes', input({ documents: [sale({ taxes: [k], header: { amount_untaxed: '100.05' } })] })],
  ['G1.14', 'an amount with more than two decimals', input({ documents: [sale({ taxes: [tax({ vat_category: 'K', tax_rate: '0', tax_charged: '0.00', exemption_code: 'VATEX-EU-IC', base_amount: '1234567890123456789.00' })], header: { amount_untaxed: '1234567890123456789.00' } })] })],
  ['G6.23', 'an invoice in another currency without its tax in euros', input({ documents: [sale({ taxes: [k], header: { currency_code: 'USD' } })] })],
  ['G1.68', 'a category of transactions the specification does not have', input({ documents: [document({ taxes: [tax({ ereporting_category: 'TXX9' })] })] })],
  ['input:product_kind', 'a sale to a person who is not taxable whose line names no product', input({ documents: [document({ lines: [{ ...goods('100.00'), product_kind: null }] })] })],
  ['xsd:TG-23', 'an invoice without a tax row', input({ documents: [sale({ taxes: [] })] })],
  [
    'G6.27',
    'a payment on a document in another currency',
    input({
      data: 'payments',
      period: PAYMENTS_PERIOD,
      generatedAt: '2026-10-05T10:00:00+02:00',
      payments: [payment(document({ header: { currency_code: 'USD' }, lines: [service('100.00')], taxes: [tax({ cash_basis: true })] }), '120.00')],
    }),
  ],
];

describe('every rule re-read, broken alone', () => {
  it.each(CASES)('%s — %s', (code, _, given) => {
    const { files } = FR_EREPORTING.report(given);
    const violations = files.flatMap((file) => file.violations);
    expect(violations.map((v) => v.code)).toContain(code);
    expect(violations.every((v) => v.message.length > 0)).toBe(true);
  });

  it('names the document a violation concerns', () => {
    const { files } = FR_EREPORTING.report(input({ documents: [sale({ taxes: [k], header: { number: 'F-77', currency_code: 'EURO' } })] }));
    expect(files[0]!.violations).toContainEqual(expect.objectContaining({ code: 'G1.10', document: 'F-77' }));
  });

  it('breaks no rule on the reports the other tests write', () => {
    const { files } = FR_EREPORTING.report(input({ documents: [sale({ taxes: [k] }), document({})] }));
    expect(files[0]!.violations).toEqual([]);
  });
});

describe('what is refused outright', () => {
  it('a kind of data that is neither transactions nor payments', () => {
    expect(() => FR_EREPORTING.report({ ...input(), data: 'invoices' as never })).toThrow(EreportingError);
  });

  it('an amount that is not a number', () => {
    expect(() => FR_EREPORTING.report(input({ documents: [document({ header: { ...COMPANY, amount_untaxed: 'cent' } })] }))).toThrow(/not a number/);
  });
});
