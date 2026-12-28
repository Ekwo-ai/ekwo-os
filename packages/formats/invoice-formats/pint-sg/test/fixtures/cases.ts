import type { PintSgInput, PintSgOptions } from '../../src/index.js';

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
  input: PintSgInput;
  options?: PintSgOptions;
}

type Header = Partial<PintSgInput['header']>;
type Line = PintSgInput['lines'][number];
type Tax = PintSgInput['taxes'][number];

const invoice: PintSgInput = {
  header: {
    document_id: '00000000-0000-4000-8000-000000000001',
    doc_type: 'sale_invoice',
    number: 'INV-2027-0001',
    document_date: '2027-01-15',
    due_date: '2027-02-14',
    delivery_date: '2027-01-12',
    tax_point_date: '2027-01-15',
    currency_code: 'SGD',
    amount_untaxed: '1300.00',
    amount_tax: '108.00',
    amount_total: '1408.00',
    amount_paid: '0.00',
    amount_residual: '1408.00',
    note: 'Tax invoice',
    payment_terms: 'Payable within 30 days',
    payment_means_code: '30',
    payment_reference: 'INV-2027-0001',
    payee_account_scheme: 'account-number',
    payee_account_identifier: '000000000001',
    buyer_reference: 'PO-0001',
    seller_name: 'Invented Trading',
    seller_legal_name: 'Invented Trading Pte. Ltd.',
    seller_vat_number: 'M99999999X',
    seller_registration_number: '199999999Z',
    seller_address_line1: 'Invented Street 1',
    seller_city: 'Singapore',
    seller_postal_code: '000001',
    seller_country: 'SG',
    seller_email: 'billing@seller.example.test',
    seller_peppol_scheme: '0195',
    seller_peppol_identifier: 'SGUEN199999999Z',
    buyer_name: 'Example Stores Pte. Ltd.',
    buyer_vat_number: 'M88888888X',
    buyer_registration_number: '188888888Z',
    buyer_address_line1: 'Example Road 2',
    buyer_city: 'Singapore',
    buyer_postal_code: '000002',
    buyer_country: 'SG',
    buyer_peppol_scheme: '0195',
    buyer_peppol_identifier: 'SGUEN188888888Z',
  },
  lines: [
    { sequence: 10, item_name: 'Consulting', item_description: 'On site', quantity: '8', unit_code: 'HUR', unit_price: '150.00', amount_untaxed: '1200.00', vat_category: 'S', vat_rate: '9.00' },
    { sequence: 20, item_name: 'Interest on a late payment', quantity: '3', unit_code: 'C62', unit_price: '37.037037', discount_percent: '10.00', amount_untaxed: '100.00', vat_category: 'E', vat_rate: '0', tax_exemption_code: 'ES33' },
  ],
  taxes: [
    { vat_category: 'S', tax_rate: '9.00', base_amount: '1200.00', tax_charged: '108.00' },
    { vat_category: 'E', tax_rate: '0', base_amount: '100.00', tax_charged: '0.00', exemption_code: 'ES33', exemption_reason: 'Exempt financial service.' },
  ],
};

const withHeader = (header: Header, input: PintSgInput = invoice): PintSgInput => ({ ...input, header: { ...input.header, ...header } });

const withLine = (line: Partial<Line>, input: PintSgInput = invoice): PintSgInput => ({
  ...input,
  lines: input.lines.map((each, i) => (i === 0 ? { ...each, ...line } : each)),
});

/** One line of 1 000 in a category that charges nothing. */
const untaxed = (category: string | null, header: Header = {}, code: string | null = null): PintSgInput => ({
  header: { ...invoice.header, amount_untaxed: '1000.00', amount_tax: '0.00', amount_total: '1000.00', amount_residual: '1000.00', ...header },
  lines: [{ sequence: 10, item_name: 'Goods', quantity: '1', unit_code: 'C62', unit_price: '1000.00', amount_untaxed: '1000.00', vat_category: category, vat_rate: category === null ? null : '0', tax_exemption_code: code }],
  taxes: category === null ? [] : [{ vat_category: category, tax_rate: '0', base_amount: '1000.00', tax_charged: '0.00', exemption_code: code }],
});

const abroad: Header = {
  buyer_name: 'Voorbeeld Handel',
  buyer_vat_number: 'NL999999999B01',
  buyer_registration_number: '99999999',
  buyer_address_line1: 'Verzonnenstraat 2',
  buyer_city: 'Amsterdam',
  buyer_postal_code: '1000 AA',
  buyer_country: 'NL',
  buyer_peppol_scheme: '9944',
  buyer_peppol_identifier: 'NL999999999B01',
};
const unregistered: Header = { seller_vat_number: null, note: null };

const credit = withHeader({ doc_type: 'sale_credit_note', number: 'CN-2027-0001', document_date: '2027-01-20', tax_point_date: '2027-01-20', project_reference: 'PROJECT-1', note: 'Hours billed twice' });
/** 0.75 United States dollars for one Singapore dollar: 1 733.33 without GST, and the GST as posted. */
const inDollars: PintSgOptions = { accounting: { currency: 'SGD', rate: '0.75', taxTotal: '144.00' } };

/** A tax off by `tax - 108`, with totals that agree with it. */
const offBy = (tax: string, total: string): PintSgInput => ({
  ...withHeader({ amount_tax: tax, amount_total: total, amount_residual: total }),
  taxes: invoice.taxes.map((each, i) => (i === 0 ? { ...each, tax_charged: tax } : each)),
});

export const CASES: readonly Case[] = [
  { name: 'invoice', why: 'a standard-rated line and an exempt one of regulation 33, a discount, a transfer', input: invoice },
  { name: 'invoice-part-paid', why: 'an invoice part of which was paid', input: withHeader({ amount_paid: '408.00', amount_residual: '1000.00' }) },
  { name: 'invoice-zero-rated', why: 'a zero-rated supply', input: untaxed('Z') },
  { name: 'invoice-export', why: 'an export, which is zero-rated here, to a buyer of a third country', input: untaxed('G', abroad) },
  { name: 'invoice-customer-accounting', why: 'prescribed goods whose GST the customer accounts for', input: untaxed('AE') },
  { name: 'invoice-rent', why: 'an exempt supply that is not one of regulation 33', input: untaxed('E', {}, 'ESN33') },
  {
    name: 'invoice-two-exemptions',
    why: 'the two exempt categories on one document, a group for each',
    input: {
      header: withHeader({ amount_untaxed: '1300.00', amount_tax: '0.00', amount_total: '1300.00', amount_residual: '1300.00' }).header,
      lines: [{ ...(invoice.lines[0] as Line), vat_category: 'E', vat_rate: '0', tax_exemption_code: 'ESN33' }, invoice.lines[1] as Line],
      taxes: [{ vat_category: 'E', tax_rate: '0', base_amount: '1200.00', tax_charged: '0.00', exemption_code: 'ESN33' }, invoice.taxes[1] as Tax],
    },
  },
  { name: 'invoice-outside-scope', why: 'a supply of a registered business outside the scope of GST', input: untaxed('O') },
  { name: 'invoice-unregistered', why: 'a seller that is not registered for GST, to a buyer that is: no GST number at all', input: untaxed(null, unregistered) },
  { name: 'invoice-unregistered-coded', why: 'the same, whose line the books hold as outside the scope of the tax', input: untaxed('O', unregistered) },
  { name: 'invoice-dollars', why: 'a document in another currency, with its GST and its totals in Singapore dollars', input: withHeader({ currency_code: 'USD' }), options: inDollars },
  { name: 'invoice-tax-off', why: 'a tax less than two dollars from its base times its rate: the tolerance of the format', input: offBy('109.99', '1409.99') },
  { name: 'invoice-tax-included-price', why: 'a price keyed with its GST in it, whose net price the books hold', input: withLine({ unit_price: '163.50', unit_price_includes_tax: true, net_unit_price: '150.00' }) },
  { name: 'invoice-terms', why: 'no due date, and payment terms', input: withHeader({ due_date: null }) },
  { name: 'credit-note', why: 'a credit note that names its invoice, says why, and a project', input: credit, options: { precedingInvoice: { number: 'INV-2027-0001', issueDate: '2027-01-15' } } },
  { name: 'credit-note-no-reason', why: 'a credit note that does not say why, which the published test of BR-111-GST-SG lets through', input: withHeader({ note: null }, credit) },
  { name: 'credit-note-dollars', why: 'a credit note in another currency', input: withHeader({ currency_code: 'USD' }, credit), options: inDollars },

  { name: 'broken-no-gst-number', why: 'a seller that charges GST and has no GST registration number', input: withHeader({ seller_vat_number: null }) },
  { name: 'broken-no-uen', why: 'a seller without a registration number', input: withHeader({ seller_registration_number: null }) },
  { name: 'broken-seller', why: 'a seller known to nobody', input: withHeader({ seller_vat_number: null, seller_registration_number: null }) },
  { name: 'broken-address', why: 'two addresses without a street or a postal code', input: withHeader({ seller_address_line1: null, buyer_postal_code: null }) },
  { name: 'broken-no-country', why: 'a buyer whose country nobody says', input: withHeader({ buyer_country: null }) },
  { name: 'broken-no-uuid', why: 'a document without a unique identifier', input: withHeader({ document_id: null }) },
  { name: 'broken-uuid', why: 'a unique identifier that is not a UUID', input: withHeader({ document_id: 'INV-2027-0001' }) },
  { name: 'broken-groups', why: 'a GST that is not the sum of its groups', input: withHeader({ amount_tax: '109.00', amount_total: '1409.00', amount_residual: '1409.00' }) },
  { name: 'broken-no-dollars', why: 'a document in another currency that says nothing in Singapore dollars', input: withHeader({ currency_code: 'USD' }) },
  { name: 'broken-tax-sign', why: 'a tax given back in one currency and charged in the other', input: withHeader({ currency_code: 'USD' }), options: { accounting: { currency: 'SGD', rate: '0.75', taxTotal: '-144.00' } } },
  { name: 'broken-abn', why: 'an Australian buyer addressed by a business number whose check digits are wrong', input: withHeader({ ...abroad, buyer_country: 'AU', buyer_vat_number: null, buyer_peppol_scheme: '0151', buyer_peppol_identifier: '72999999999' }, untaxed('G')) },
  { name: 'broken-no-endpoint', why: 'parties with no electronic address', input: withHeader({ seller_peppol_scheme: null, seller_peppol_identifier: null, buyer_peppol_scheme: null, buyer_peppol_identifier: null }) },
  { name: 'broken-no-reference', why: 'neither a buyer reference nor an order', input: withHeader({ buyer_reference: null }) },
  { name: 'broken-no-due-date', why: 'an amount due nobody says when', input: withHeader({ due_date: null, payment_terms: null }) },
  { name: 'broken-payment-means', why: 'a payment means that is no code of the list', input: withHeader({ payment_means_code: '99' }) },
  { name: 'broken-exempt', why: 'an exempt supply that does not say which one it is', input: untaxed('E') },
  { name: 'broken-category', why: 'a category of the European standard the format does not have', input: untaxed('K') },
  { name: 'broken-no-category', why: 'a line of a registered business under no tax', input: withLine({ vat_category: null, vat_rate: null }) },
  { name: 'broken-tax', why: 'a tax two dollars from its base times its rate', input: offBy('110.00', '1410.00') },
  { name: 'broken-no-breakdown', why: 'a document without a tax breakdown', input: { ...invoice, taxes: [] } },
  { name: 'broken-line-amount', why: 'a line that is not its quantity times its price', input: withLine({ unit_price: '149.00' }) },
  { name: 'broken-no-price', why: 'a price keyed with its GST in it, and no net price in the books', input: withLine({ unit_price: '163.50', unit_price_includes_tax: true }) },
  { name: 'broken-lines', why: 'lines that do not add up to the total', input: withLine({ quantity: '7', amount_untaxed: '1050.00' }) },
  { name: 'broken-total', why: 'a total that does not add up', input: withHeader({ amount_total: '1409.00', amount_residual: '1409.00' }) },
  { name: 'broken-payable', why: 'an amount due that is not the total', input: withHeader({ amount_residual: '1400.00' }) },
  { name: 'broken-decimals', why: 'a tax with three decimals', input: offBy('108.005', '1408.01') },
  {
    name: 'broken-unregistered',
    why: 'a line of the category of an unregistered business on a document of a registered one',
    input: { ...invoice, lines: [invoice.lines[0] as Line, { ...(invoice.lines[1] as Line), vat_category: 'NG', tax_exemption_code: null }], taxes: [invoice.taxes[0] as Tax, { ...(invoice.taxes[1] as Tax), vat_category: 'NG', exemption_code: null }] },
  },
  {
    name: 'broken-unregistered-group',
    why: 'the same, without a group of its own',
    input: { ...invoice, lines: [invoice.lines[0] as Line, { ...(invoice.lines[1] as Line), vat_category: 'NG', tax_exemption_code: null }], taxes: [invoice.taxes[0] as Tax] },
  },
  { name: 'broken-unregistered-tax', why: 'an unregistered business whose document charges a tax', input: withHeader({ amount_tax: '90.00', amount_total: '1090.00', amount_residual: '1090.00' }, untaxed(null, unregistered)) },
  { name: 'broken-unregistered-base', why: 'an unregistered business whose lines do not add up to its total', input: withLine({ quantity: '0.9', amount_untaxed: '900.00' }, untaxed(null, unregistered)) },
];
