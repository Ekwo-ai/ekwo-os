import type { PintJpInput, PintJpOptions } from '../../src/index.js';

/**
 * The documents the tests are made of. Every party, number and address is
 * invented, in the shape the format checks.
 *
 * Each case is written to `<name>.xml` beside this file, byte for byte what the
 * generator returns, and `verdicts.json` records what the two published
 * Schematrons said of that file. A case that is right breaks no rule; a
 * `broken-` one is wrong, and says how.
 */

export interface Case {
  name: string;
  why: string;
  input: PintJpInput;
  options?: PintJpOptions;
}

type Header = Partial<PintJpInput['header']>;
type Line = PintJpInput['lines'][number];
type Tax = PintJpInput['taxes'][number];

const invoice: PintJpInput = {
  header: {
    doc_type: 'sale_invoice',
    number: 'INV-2027-0001',
    document_date: '2027-01-15',
    due_date: '2027-02-28',
    delivery_date: '2027-01-12',
    currency_code: 'JPY',
    amount_untaxed: '131005.00',
    amount_tax: '12880.00',
    amount_total: '143885.00',
    amount_paid: '0.00',
    amount_residual: '143885.00',
    note: '軽減税率対象品目を含みます',
    payment_terms: '月末締め翌月末払い',
    payment_means_code: '30',
    payment_reference: 'INV-2027-0001',
    payee_account_scheme: 'account-number',
    payee_account_identifier: '0000-000-0000001',
    buyer_reference: 'PO-0001',
    seller_name: '架空商事',
    seller_legal_name: '架空商事株式会社',
    seller_vat_number: 'T9999999999999',
    seller_registration_number: '9999-99-999999-9',
    seller_address_line1: '架空町1-1',
    seller_city: '千代田区',
    seller_postal_code: '000-0001',
    seller_region: '東京都',
    seller_country: 'JP',
    seller_email: 'billing@seller.example.test',
    seller_peppol_scheme: '0188',
    seller_peppol_identifier: '9999999999999',
    buyer_name: '見本物産株式会社',
    buyer_vat_number: 'T8888888888888',
    buyer_registration_number: '8888888888888',
    buyer_address_line1: '見本町2-2',
    buyer_city: '札幌市',
    buyer_postal_code: '000-0002',
    buyer_region: '北海道',
    buyer_country: 'JP',
    buyer_peppol_scheme: '0188',
    buyer_peppol_identifier: '8888888888888',
  },
  lines: [
    { sequence: 10, item_name: 'コンサルティング', item_description: '訪問', quantity: '8', unit_code: 'HUR', unit_price: '15000', amount_untaxed: '120000.00', vat_category: 'S', vat_rate: '10.00' },
    { sequence: 20, item_name: '緑茶', quantity: '5', unit_code: 'H87', unit_price: '2201', amount_untaxed: '11005.00', vat_category: 'S', vat_rate: '8.00' },
  ],
  // 11 005 yen at 8 % is 880.4: 880, and the total is 12 880.
  taxes: [
    { tax_code: 'STANDARD', vat_category: 'S', tax_rate: '10.00', base_amount: '120000.00', tax_charged: '12000.00' },
    { tax_code: 'REDUCED', vat_category: 'S', tax_rate: '8.00', base_amount: '11005.00', tax_charged: '880.00' },
  ],
};

const withHeader = (header: Header, input: PintJpInput = invoice): PintJpInput => ({ ...input, header: { ...input.header, ...header } });

const withLine = (line: Partial<Line>, input: PintJpInput = invoice): PintJpInput => ({
  ...input,
  lines: input.lines.map((each, i) => (i === 0 ? { ...each, ...line } : each)),
});

/** The tax of the second group, and totals that agree with it. */
const reducedTax = (tax: string, total: string, sum: string): PintJpInput => ({
  ...withHeader({ amount_tax: total, amount_total: sum, amount_residual: sum }),
  taxes: [invoice.taxes[0] as Tax, { ...(invoice.taxes[1] as Tax), tax_charged: tax }],
});

/** One line of 100 000 in a category that charges nothing. */
const untaxed = (category: string, header: Header = {}): PintJpInput => ({
  header: { ...invoice.header, amount_untaxed: '100000.00', amount_tax: '0.00', amount_total: '100000.00', amount_residual: '100000.00', note: null, ...header },
  lines: [{ sequence: 10, item_name: '商品', quantity: '1', unit_code: 'H87', unit_price: '100000', amount_untaxed: '100000.00', vat_category: category, vat_rate: '0' }],
  taxes: [{ tax_code: 'NONE', vat_category: category, tax_rate: '0', base_amount: '100000.00', tax_charged: '0.00' }],
});

const abroad: Header = {
  buyer_name: 'Voorbeeld Handel',
  buyer_vat_number: 'NL999999999B01',
  buyer_registration_number: '99999999',
  buyer_address_line1: 'Verzonnenstraat 2',
  buyer_city: 'Amsterdam',
  buyer_postal_code: '1000 AA',
  buyer_region: null,
  buyer_country: 'NL',
  buyer_peppol_scheme: '9944',
  buyer_peppol_identifier: 'NL999999999B01',
};

/** The same in dollars, at 150 yen: each tax was rounded once in dollars, and posted in yen. */
const dollars: PintJpInput = {
  header: { ...invoice.header, currency_code: 'USD', amount_untaxed: '1000.10', amount_tax: '98.01', amount_total: '1098.11', amount_residual: '1098.11' },
  lines: [
    { ...(invoice.lines[0] as Line), unit_price: '112.5', amount_untaxed: '900.00' },
    { ...(invoice.lines[1] as Line), unit_price: '20.02', amount_untaxed: '100.10' },
  ],
  taxes: [
    { ...(invoice.taxes[0] as Tax), base_amount: '900.00', tax_charged: '90.00' },
    { ...(invoice.taxes[1] as Tax), base_amount: '100.10', tax_charged: '8.01' },
  ],
};
const inYen: PintJpOptions = { accounting: { currency: 'JPY', taxes: { STANDARD: '13500.00', REDUCED: '1201.00' } } };

const credit: Header = { doc_type: 'sale_credit_note', number: 'CN-2027-0001', document_date: '2027-01-20', delivery_date: null, project_reference: 'PROJECT-1', note: '返品' };
const credited: PintJpOptions = { precedingInvoice: { number: 'INV-2027-0001', issueDate: '2027-01-15' } };

export const CASES: readonly Case[] = [
  { name: 'invoice', why: 'a line at the standard rate and one at the lower one, a tax rounded down to the yen', input: invoice },
  { name: 'invoice-rounded-up', why: 'the same tax rounded up: the direction is the issuer\'s', input: reducedTax('881.00', '12881.00', '143886.00') },
  { name: 'invoice-tax-decimals', why: 'a tax in yen with a decimal part, which the published test of aligned-ibr-jp-06 lets through', input: reducedTax('880.40', '12880.40', '143885.40') },
  { name: 'invoice-discount', why: 'a discount on a price', input: withLine({ unit_price: '20000', discount_percent: '25.00' }) },
  { name: 'invoice-part-paid', why: 'an invoice part of which was paid', input: withHeader({ amount_paid: '43885.00', amount_residual: '100000.00' }) },
  { name: 'invoice-export', why: 'an export to a buyer of a third country', input: untaxed('G', abroad) },
  { name: 'invoice-exempt', why: 'a non-taxable supply', input: untaxed('E') },
  { name: 'invoice-outside-scope', why: 'a supply outside the scope of the tax, whose seller is named by its number all the same', input: untaxed('O') },
  { name: 'invoice-sole-trader', why: 'a seller without a corporate number', input: withHeader({ seller_registration_number: null, seller_legal_name: null }) },
  { name: 'invoice-no-delivery', why: 'a document that says no day of delivery: its own is the day of the transaction', input: withHeader({ delivery_date: null }) },
  { name: 'invoice-dollars', why: 'a document in another currency, with each tax in yen as posted', input: dollars, options: inYen },
  { name: 'invoice-tax-included-price', why: 'a price keyed with its tax in it, whose net price the books hold', input: withLine({ unit_price: '16500', unit_price_includes_tax: true, net_unit_price: '15000' }) },
  { name: 'credit-note', why: 'a credit note, which is an invoice of negative amounts, and names the one it credits', input: withHeader(credit), options: credited },
  { name: 'credit-note-dollars', why: 'a credit note in another currency', input: withHeader(credit, dollars), options: { ...credited, ...inYen } },

  { name: 'broken-no-number', why: 'a seller that is not registered as an issuer of qualified invoices', input: withHeader({ seller_vat_number: null }) },
  { name: 'broken-number', why: 'a seller whose registration number is not one', input: withHeader({ seller_vat_number: '9999999999999' }) },
  { name: 'broken-seller', why: 'a seller known to nobody', input: withHeader({ seller_vat_number: null, seller_registration_number: null }) },
  { name: 'broken-no-endpoint', why: 'parties with no electronic address', input: withHeader({ seller_peppol_scheme: null, seller_peppol_identifier: null, buyer_peppol_scheme: null, buyer_peppol_identifier: null }) },
  { name: 'broken-no-country', why: 'a buyer whose country nobody says', input: withHeader({ buyer_country: null }) },
  { name: 'broken-payment-means', why: 'a payment means that is no code of the list', input: withHeader({ payment_means_code: '99' }) },
  { name: 'broken-category', why: 'a category of the European standard the format does not have', input: untaxed('Z') },
  { name: 'broken-tax', why: 'a tax a yen above its base times its rate, rounded up', input: reducedTax('882.00', '12882.00', '143887.00') },
  { name: 'broken-tax-in-yen', why: 'a tax stated in yen with a decimal part', input: dollars, options: { accounting: { currency: 'JPY', taxes: { STANDARD: '13500', REDUCED: '1201.50' } } } },
  { name: 'broken-tax-sign', why: 'a tax given back in one currency and charged in the other', input: dollars, options: { accounting: { currency: 'JPY', taxes: { STANDARD: '-13500', REDUCED: '-1201' } } } },
  { name: 'broken-decimals', why: 'a tax with three decimals', input: { ...dollars, header: { ...dollars.header, amount_tax: '98.008', amount_total: '1098.108', amount_residual: '1098.108' }, taxes: [dollars.taxes[0] as Tax, { ...(dollars.taxes[1] as Tax), tax_charged: '8.008' }] }, options: inYen },
  { name: 'broken-abn', why: 'an Australian buyer addressed by a business number whose check digits are wrong', input: untaxed('G', { ...abroad, buyer_country: 'AU', buyer_vat_number: null, buyer_peppol_scheme: '0151', buyer_peppol_identifier: '72999999999' }) },
  { name: 'broken-exempt-tax', why: 'an exempt group that charges a tax', input: { ...withHeader({ amount_tax: '1000.00', amount_total: '101000.00', amount_residual: '101000.00' }, untaxed('E')), taxes: [{ tax_code: 'NONE', vat_category: 'E', tax_rate: '0', base_amount: '100000.00', tax_charged: '1000.00' }] } },
  { name: 'broken-no-group', why: 'an exempt line without a tax group', input: { ...untaxed('E'), taxes: [] } },
  { name: 'broken-no-price', why: 'a price keyed with its tax in it, and no net price in the books', input: withLine({ unit_price: '16500', unit_price_includes_tax: true }) },
  { name: 'broken-lines', why: 'lines that do not add up to the total', input: withLine({ quantity: '7', amount_untaxed: '105000.00' }) },
  { name: 'broken-total', why: 'a total that does not add up', input: withHeader({ amount_total: '143886.00', amount_residual: '143886.00' }) },
  { name: 'broken-payable', why: 'an amount due that is not the total', input: withHeader({ amount_residual: '143000.00' }) },
];
