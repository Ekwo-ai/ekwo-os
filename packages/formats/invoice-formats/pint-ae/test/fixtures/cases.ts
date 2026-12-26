import type { PintAeInput, PintAeOptions } from '../../src/index.js';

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
  input: PintAeInput;
  options?: PintAeOptions;
}

const parties = {
  seller_name: 'Invented Trading',
  seller_legal_name: 'Invented Trading LLC',
  seller_legal_form: 'LLC',
  seller_vat_number: '199999999999903',
  seller_registration_number: '000001',
  seller_address_line1: 'Invented Street 1',
  seller_city: 'Dubai',
  seller_region: 'Dubai',
  seller_country: 'AE',
  seller_email: 'billing@seller.example.test',
  seller_peppol_scheme: '0235',
  seller_peppol_identifier: '1999999999',
  buyer_name: 'Example Stores LLC',
  buyer_vat_number: 'AE188888888888803',
  buyer_registration_number: '000002',
  buyer_address_line1: 'Example Road 2',
  buyer_city: 'Abu Dhabi',
  buyer_region: 'AE-AZ',
  buyer_country: 'AE',
  buyer_peppol_scheme: '0235',
  buyer_peppol_identifier: '1888888888',
};

const registered: PintAeOptions = {
  sellerRegistration: { type: 'TL', id: '000001', issuer: 'Invented Economic Department' },
  buyerRegistration: { type: 'TL', id: '000002', issuer: 'Invented Economic Department' },
};

const invoice: PintAeInput = {
  header: {
    document_id: '00000000-0000-4000-8000-000000000001',
    doc_type: 'sale_invoice',
    number: 'INV-2027-0001',
    document_date: '2027-01-15',
    due_date: '2027-02-14',
    delivery_date: '2027-01-12',
    tax_point_date: '2027-01-12',
    currency_code: 'AED',
    amount_untaxed: '1300.00',
    amount_tax: '60.00',
    amount_total: '1360.00',
    amount_paid: '0.00',
    amount_residual: '1360.00',
    payment_terms: 'Payable within 30 days',
    payment_means_code: '30',
    payment_reference: 'INV-2027-0001',
    payee_iban: 'AE070331234567890123456',
    buyer_reference: 'PO-0001',
    ...parties,
  },
  lines: [
    { sequence: 10, item_name: 'Consulting', item_description: 'On site', quantity: '8', unit_code: 'HUR', unit_price: '150.00', amount_untaxed: '1200.00', vat_category: 'S', vat_rate: '5.00' },
    { sequence: 20, item_name: 'Residential lease', quantity: '3', unit_code: 'C62', unit_price: '37.037037', discount_percent: '10.00', amount_untaxed: '100.00', vat_category: 'E', vat_rate: '0', tax_exemption_code: 'DL8.46.2' },
  ],
  taxes: [
    { vat_category: 'S', tax_rate: '5.00', base_amount: '1200.00', tax_charged: '60.00' },
    { vat_category: 'E', tax_rate: '0', base_amount: '100.00', tax_charged: '0.00', exemption_reason: 'Exempt supply.' },
  ],
};

type Header = Partial<PintAeInput['header']>;
type Line = PintAeInput['lines'][number];

const withHeader = (header: Header, input: PintAeInput = invoice): PintAeInput => ({ ...input, header: { ...input.header, ...header } });

const withLine = (line: Partial<Line>, input: PintAeInput = invoice): PintAeInput => ({
  ...input,
  lines: input.lines.map((each, i) => (i === 0 ? { ...each, ...line } : each)),
});

/** One line of 1 000 in a category that charges nothing. */
const untaxed = (category: string, line: Partial<Line> = {}, header: Header = {}): PintAeInput => ({
  header: { ...invoice.header, amount_untaxed: '1000.00', amount_tax: '0.00', amount_total: '1000.00', amount_residual: '1000.00', ...header },
  lines: [{ sequence: 10, item_name: 'Goods', quantity: '1', unit_code: 'C62', unit_price: '1000.00', amount_untaxed: '1000.00', vat_category: category, vat_rate: '0', ...line }],
  taxes: [{ vat_category: category, tax_rate: '0', base_amount: '1000.00', tax_charged: '0.00' }],
});

const abroad: Header = {
  buyer_name: 'Voorbeeld Handel',
  buyer_vat_number: null,
  buyer_registration_number: '99999999',
  buyer_address_line1: 'Verzonnenstraat 2',
  buyer_city: 'Amsterdam',
  buyer_region: 'Noord-Holland',
  buyer_country: 'NL',
  buyer_peppol_scheme: null,
  buyer_peppol_identifier: null,
};
const seller: PintAeOptions = { sellerRegistration: registered.sellerRegistration ?? null };

const exported = untaxed('G', { hs_code: '09024000' }, abroad);
const reverse = untaxed('AE', { item_name: 'Crude oil', hs_code: '27090090', gtin: '00000000000000', reverse_charge_goods: 'DL8.48.3.1' });

const dollars: PintAeInput = {
  header: { ...invoice.header, currency_code: 'USD', amount_untaxed: '1000.00', amount_tax: '50.00', amount_total: '1050.00', amount_residual: '1050.00' },
  lines: [
    { sequence: 10, item_name: 'Licence', quantity: '3', unit_code: 'C62', unit_price: '333.333333', amount_untaxed: '1000.00', vat_category: 'S', vat_rate: '5' },
  ],
  taxes: [{ vat_category: 'S', tax_rate: '5', base_amount: '1000.00', tax_charged: '50.00' }],
};
/** The dirham's peg, the other way round: 1 ÷ 3.6725. */
const inDollars: PintAeOptions = { ...registered, accounting: { currency: 'AED', rate: '0.27229408', taxTotal: '183.62' } };

const credit = withHeader({ doc_type: 'sale_credit_note', number: 'CN-2027-0001', document_date: '2027-01-20', due_date: null });
const preceding = { number: 'INV-2027-0001', issueDate: '2027-01-15' };

export const CASES: readonly Case[] = [
  { name: 'invoice', why: 'a standard-rated line and an exempt one, a discount, a credit transfer', input: invoice, options: registered },
  {
    name: 'invoice-dollars',
    why: 'a document in another currency, with its tax and its total in dirhams',
    input: dollars,
    options: inDollars,
  },
  { name: 'invoice-zero-rated', why: 'a zero-rated supply inside the country', input: untaxed('Z', { hs_code: '71081200' }), options: registered },
  { name: 'invoice-export', why: 'an export to a buyer on no network, delivered at the buyer', input: exported, options: seller },
  {
    name: 'invoice-export-delivered',
    why: 'an export delivered elsewhere in the city of the buyer, whom a network reaches',
    input: withHeader(
      { delivery_address_line1: 'Verzonnenkade 3', delivery_city: 'Amsterdam', delivery_country: 'NL', buyer_vat_number: 'NL999999999B01', buyer_peppol_scheme: '9944', buyer_peppol_identifier: 'NL999999999B01' },
      exported,
    ),
    options: seller,
  },
  {
    name: 'invoice-transport',
    why: 'a zero-rated transport the books file with the exports, to a buyer of the country: no export',
    input: untaxed('G', { service_accounting_code: '996521' }),
    options: registered,
  },
  { name: 'invoice-reverse-charge', why: 'the buyer owes the tax', input: reverse, options: registered },
  {
    name: 'invoice-goods-and-services',
    why: 'a line that is both goods and a service',
    input: withLine({ hs_code: '84713000', service_accounting_code: '998313' }),
    options: registered,
  },
  { name: 'invoice-outside-scope', why: 'an invoice that carries no tax is of type 480', input: untaxed('O'), options: registered },
  {
    name: 'invoice-passport',
    why: 'a buyer named by a passport, and a seller by a Cabinet decision',
    input: invoice,
    options: { sellerRegistration: { type: 'CD', id: '1/2020' }, buyerRegistration: { type: 'PAS', id: 'X0000000', issuer: 'NL' } },
  },
  {
    name: 'credit-note',
    why: 'a credit note that names its invoice and its reason',
    input: withLine({ credit_reason: 'DL8.61.1.D' }, credit),
    options: { ...registered, precedingInvoice: preceding },
  },
  {
    name: 'credit-note-volume-discount',
    why: 'a volume discount, which names no invoice',
    input: credit,
    options: { ...registered, creditReasons: ['VD'], precedingInvoice: preceding },
  },
  {
    name: 'credit-note-exempt',
    why: 'a credit note that carries no tax is of type 81',
    input: untaxed('E', { tax_exemption_code: 'DL8.46.3', credit_reason: 'DL8.61.1.A' }, { doc_type: 'sale_credit_note', number: 'CN-2027-0002', due_date: null }),
    options: { ...registered, precedingInvoice: preceding },
  },

  { name: 'broken-untyped-registrations', why: 'registration numbers that do not say what they are', input: invoice },
  {
    name: 'broken-buyer-registration',
    why: 'a buyer addressed by another number than a tax identification number, without a tax registration number',
    input: withHeader({ buyer_vat_number: null, buyer_peppol_identifier: '2888888888' }),
    options: seller,
  },
  {
    name: 'broken-issuers',
    why: 'a licence without its authority, a passport without its country',
    input: invoice,
    options: { sellerRegistration: { type: 'TL', id: '000001' }, buyerRegistration: { type: 'PAS', id: 'X0000000' } },
  },
  {
    name: 'broken-issuers-other',
    why: 'the same, the other way round',
    input: invoice,
    options: { sellerRegistration: { type: 'PAS', id: 'X0000000' }, buyerRegistration: { type: 'TL', id: '000002' } },
  },
  { name: 'broken-seller', why: 'a seller known to nobody', input: withHeader({ seller_vat_number: null, seller_registration_number: null }), options: { buyerRegistration: registered.buyerRegistration ?? null } },
  { name: 'broken-tax-number', why: 'a tax registration number of the wrong shape', input: withHeader({ seller_vat_number: '299999999999903' }), options: registered },
  { name: 'broken-addresses', why: 'an emirate the format does not know, and no emirate', input: withHeader({ seller_region: 'Invented Emirate', buyer_region: null }), options: registered },
  { name: 'broken-seller-address', why: 'a seller whose address has no emirate', input: withHeader({ seller_region: null }), options: registered },
  { name: 'broken-no-endpoint', why: 'a buyer of the country with no electronic address', input: withHeader({ buyer_peppol_scheme: null, buyer_peppol_identifier: null }), options: registered },
  { name: 'broken-no-identifier', why: 'no unique identifier', input: withHeader({ document_id: null }), options: registered },
  { name: 'broken-no-due-date', why: 'an amount due nobody says when', input: withHeader({ due_date: null }), options: registered },
  { name: 'broken-no-payment', why: 'nothing said of how to pay', input: withHeader({ payment_means_code: null, payee_iban: null, payment_reference: null }), options: registered },
  { name: 'broken-transfer', why: 'a transfer to no account', input: withHeader({ payee_iban: null }), options: registered },
  { name: 'broken-payment-means', why: 'a SEPA transfer, which the format does not list', input: withHeader({ payment_means_code: '58' }), options: registered },
  { name: 'broken-no-rate', why: 'a document in dollars the books give no dirhams for', input: dollars, options: registered },
  { name: 'broken-exempt-line', why: 'an exempt line without its article', input: untaxed('E'), options: registered },
  { name: 'broken-reverse-charge', why: 'a reverse charge without its goods, its GTIN and the number of the buyer', input: untaxed('AE', {}, { buyer_vat_number: null }), options: registered },
  { name: 'broken-reverse-charge-goods', why: 'a reverse charge for goods the law does not name', input: withLine({ reverse_charge_goods: 'DL8.48.9.9' }, reverse), options: registered },
  { name: 'broken-category', why: 'a category of the European standard the format does not have', input: untaxed('K'), options: registered },
  { name: 'broken-standard-rate', why: 'a standard rate that is not the one of the country', input: withHeader({ amount_tax: '120.00', amount_total: '1420.00', amount_residual: '1420.00' }, { ...withLine({ vat_rate: '10' }), taxes: [{ vat_category: 'S', tax_rate: '10', base_amount: '1200.00', tax_charged: '120.00' }, invoice.taxes[1] as PintAeInput['taxes'][number]] }), options: registered },
  { name: 'broken-line-amount', why: 'a line that is not its quantity times its price', input: withLine({ unit_price: '149.00' }), options: registered },
  { name: 'broken-tax-included-price', why: 'a price keyed with its tax in it', input: withLine({ unit_price: '157.50', unit_price_includes_tax: true }), options: registered },
  { name: 'broken-total', why: 'a total that does not add up', input: withHeader({ amount_total: '1361.00', amount_residual: '1361.00' }), options: registered },
  { name: 'broken-outside-scope-buyer', why: 'an invoice that carries no tax, to a buyer without a registration number', input: untaxed('O', {}, { buyer_registration_number: null }), options: seller },
  {
    name: 'broken-export-delivery',
    why: 'an export delivered to a city the books name no subdivision for',
    input: withHeader({ delivery_address_line1: 'Verzonnenkade 3', delivery_city: 'Rotterdam', delivery_country: 'NL' }, exported),
    options: seller,
  },
  { name: 'broken-credit-note', why: 'a credit note without a reason', input: credit, options: { ...registered, precedingInvoice: preceding } },
  { name: 'broken-credit-note-reason', why: 'a reason of its own, and no invoice', input: credit, options: { ...registered, creditReasons: ['ERROR'] } },
];
