import type { PintAunzInput, PintAunzOptions } from '../../src/index.js';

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
  input: PintAunzInput;
  options?: PintAunzOptions;
}

type Header = Partial<PintAunzInput['header']>;
type Line = PintAunzInput['lines'][number];
type Tax = PintAunzInput['taxes'][number];

const invoice: PintAunzInput = {
  header: {
    doc_type: 'sale_invoice',
    number: 'INV-2027-0001',
    document_date: '2027-01-15',
    due_date: '2027-02-14',
    delivery_date: '2027-01-12',
    tax_point_date: '2027-01-15',
    currency_code: 'AUD',
    amount_untaxed: '1300.00',
    amount_tax: '120.00',
    amount_total: '1420.00',
    amount_paid: '0.00',
    amount_residual: '1420.00',
    note: 'Tax invoice',
    payment_terms: 'Payable within 30 days',
    payment_means_code: '30',
    payment_reference: 'INV-2027-0001',
    payee_account_scheme: 'bsb-account',
    payee_account_identifier: '000000 12345678',
    buyer_reference: 'PO-0001',
    seller_name: 'Invented Trading',
    seller_legal_name: 'Invented Trading Pty Ltd',
    seller_legal_form: 'Proprietary company',
    seller_vat_number: '98 999 999 999',
    seller_address_line1: 'Invented Street 1',
    seller_city: 'Sydney',
    seller_postal_code: '2000',
    seller_region: 'NSW',
    seller_country: 'AU',
    seller_email: 'billing@seller.example.test',
    seller_peppol_scheme: '0151',
    seller_peppol_identifier: '98999999999',
    buyer_name: 'Example Stores Pty Ltd',
    buyer_vat_number: 'AU19888888888',
    buyer_registration_number: '19 888 888 888',
    buyer_address_line1: 'Example Road 2',
    buyer_city: 'Melbourne',
    buyer_postal_code: '3000',
    buyer_region: 'VIC',
    buyer_country: 'AU',
    buyer_peppol_scheme: '0151',
    buyer_peppol_identifier: '19888888888',
  },
  lines: [
    { sequence: 10, item_name: 'Consulting', item_description: 'On site', quantity: '8', unit_code: 'HUR', unit_price: '150.00', amount_untaxed: '1200.00', vat_category: 'S', vat_rate: '10.00' },
    { sequence: 20, item_name: 'Residential rent', quantity: '3', unit_code: 'C62', unit_price: '37.037037', discount_percent: '10.00', amount_untaxed: '100.00', vat_category: 'E', vat_rate: '0' },
  ],
  taxes: [
    { vat_category: 'S', tax_rate: '10.00', base_amount: '1200.00', tax_charged: '120.00' },
    { vat_category: 'E', tax_rate: '0', base_amount: '100.00', tax_charged: '0.00', exemption_reason: 'Input-taxed supply.' },
  ],
};

const withHeader = (header: Header, input: PintAunzInput = invoice): PintAunzInput => ({ ...input, header: { ...input.header, ...header } });

const withLine = (line: Partial<Line>, input: PintAunzInput = invoice): PintAunzInput => ({
  ...input,
  lines: input.lines.map((each, i) => (i === 0 ? { ...each, ...line } : each)),
});

const withTax = (tax: Partial<Tax>, input: PintAunzInput = invoice): PintAunzInput => ({
  ...input,
  taxes: input.taxes.map((each, i) => (i === 0 ? { ...each, ...tax } : each)),
});

/** One line of 1 000 in a category that charges nothing. */
const untaxed = (category: string, header: Header = {}, tax: Partial<Tax> = {}): PintAunzInput => ({
  header: { ...invoice.header, amount_untaxed: '1000.00', amount_tax: '0.00', amount_total: '1000.00', amount_residual: '1000.00', ...header },
  lines: [{ sequence: 10, item_name: 'Goods', quantity: '1', unit_code: 'C62', unit_price: '1000.00', amount_untaxed: '1000.00', vat_category: category, vat_rate: '0' }],
  taxes: [{ vat_category: category, tax_rate: '0', base_amount: '1000.00', tax_charged: '0.00', ...tax }],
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

/** The same sale between two companies of New Zealand, at its rate. */
const newZealand: PintAunzInput = {
  header: {
    ...invoice.header,
    currency_code: 'NZD',
    amount_tax: '180.00',
    amount_total: '1480.00',
    amount_residual: '1480.00',
    note: null,
    payee_account_scheme: 'account-number',
    payee_account_identifier: '00-0000-0000000-00',
    seller_legal_name: 'Invented Trading Limited',
    seller_legal_form: 'Limited company',
    seller_vat_number: '99-999-999',
    seller_registration_number: '9429999999996',
    seller_city: 'Wellington',
    seller_postal_code: '6011',
    seller_region: null,
    seller_country: 'NZ',
    seller_peppol_scheme: '0088',
    seller_peppol_identifier: '9429999999996',
    buyer_name: 'Example Stores Limited',
    buyer_vat_number: 'NZ188888888',
    buyer_registration_number: '8888888',
    buyer_city: 'Auckland',
    buyer_postal_code: '1010',
    buyer_region: null,
    buyer_country: 'NZ',
    buyer_peppol_scheme: '0088',
    buyer_peppol_identifier: '9429888888882',
  },
  lines: invoice.lines.map((line) => (line.vat_category === 'S' ? { ...line, vat_rate: '15' } : line)),
  taxes: [{ vat_category: 'S', tax_rate: '15', base_amount: '1200.00', tax_charged: '180.00' }, invoice.taxes[1] as Tax],
};
/** The buyer's registration number is that of the companies register: its NZBN is given apart, beside the ABN it trades under in Australia. */
const nzbn: PintAunzOptions = { buyerNumbers: { ABN: '19888888888', NZBN: '9429888888882' } };

const credit = withHeader({ doc_type: 'sale_credit_note', number: 'CN-2027-0001', document_date: '2027-01-20', tax_point_date: '2027-01-20', project_reference: 'PROJECT-1' });

/** A tax off by `tax - 120`, with totals that agree with it. */
const offBy = (tax: string, total: string): PintAunzInput =>
  withTax({ tax_charged: tax }, withHeader({ amount_tax: tax, amount_total: total, amount_residual: total }));

export const CASES: readonly Case[] = [
  { name: 'invoice', why: 'a taxable line and an input-taxed one, a discount, a transfer to a BSB and an account', input: invoice },
  { name: 'invoice-new-zealand', why: 'the same between two companies of New Zealand, a GST number of eight digits', input: newZealand, options: nzbn },
  {
    name: 'invoice-branch',
    why: 'a seller registered for GST as a branch, whose ABN is the first eleven digits',
    input: withHeader({ seller_vat_number: '98999999999001', seller_registration_number: '999999999' }),
  },
  { name: 'invoice-part-paid', why: 'an invoice part of which was paid', input: withHeader({ amount_paid: '420.00', amount_residual: '1000.00' }) },
  { name: 'invoice-zero-rated', why: 'a GST-free supply inside the country', input: untaxed('Z') },
  { name: 'invoice-export', why: 'an export to a buyer of a third country', input: untaxed('G', abroad, { exemption_reason: 'GST-free export.' }) },
  { name: 'invoice-across-the-tasman', why: 'an export from Australia to New Zealand', input: untaxed('G', { buyer_name: 'Example Stores Limited', buyer_vat_number: '188888888', buyer_registration_number: '9429888888882', buyer_city: 'Auckland', buyer_postal_code: '1010', buyer_region: null, buyer_country: 'NZ', buyer_peppol_scheme: '0088', buyer_peppol_identifier: '9429888888882' }) },
  { name: 'invoice-outside-scope', why: 'a seller that is not registered for GST', input: untaxed('O', { seller_vat_number: null, seller_registration_number: '98999999999', note: null }) },
  {
    name: 'invoice-dollars',
    why: 'a document in another currency, with its tax in Australian dollars',
    input: withHeader({ currency_code: 'USD' }),
    options: { accounting: { currency: 'AUD', taxTotal: '184.62' } },
  },
  { name: 'invoice-tax-one-off', why: 'a tax rounded line by line, one dollar from its base times its rate: the tolerance of the format', input: offBy('121.00', '1421.00') },
  { name: 'invoice-tax-included-price', why: 'a price keyed with its tax in it, whose net price the books hold', input: withLine({ unit_price: '165.00', unit_price_includes_tax: true, net_unit_price: '150.00' }) },
  { name: 'invoice-terms', why: 'no due date, and payment terms', input: withHeader({ due_date: null }) },
  { name: 'credit-note', why: 'a credit note that names its invoice, and a project', input: credit, options: { precedingInvoice: { number: 'INV-2027-0001', issueDate: '2027-01-15' } } },
  {
    name: 'credit-note-dollars',
    why: 'a credit note in another currency',
    input: withHeader({ currency_code: 'USD' }, credit),
    options: { accounting: { currency: 'AUD', taxTotal: '184.62' } },
  },

  { name: 'broken-abn', why: 'Australian Business Numbers whose check digits are wrong', input: withHeader({ seller_vat_number: '72999999999', seller_peppol_identifier: '72999999999' }) },
  { name: 'broken-no-abn', why: 'two parties of Australia without a business number', input: withHeader({ seller_vat_number: null, seller_registration_number: '999999999', buyer_vat_number: null, buyer_registration_number: null }) },
  { name: 'broken-no-nzbn', why: 'two parties of New Zealand without a business number', input: withHeader({ seller_registration_number: '9999999' }, newZealand) },
  { name: 'broken-nzbn', why: 'a New Zealand Business Number whose check digit is wrong', input: withHeader({ seller_registration_number: '9429999999997' }, newZealand), options: nzbn },
  { name: 'broken-seller', why: 'a seller known to nobody', input: withHeader({ seller_vat_number: null }) },
  { name: 'broken-no-endpoint', why: 'parties with no electronic address', input: withHeader({ seller_peppol_scheme: null, seller_peppol_identifier: null, buyer_peppol_scheme: null, buyer_peppol_identifier: null }) },
  { name: 'broken-no-reference', why: 'neither a buyer reference nor an order', input: withHeader({ buyer_reference: null }) },
  { name: 'broken-no-due-date', why: 'an amount due nobody says when', input: withHeader({ due_date: null, payment_terms: null }) },
  { name: 'broken-transfer', why: 'a transfer to no account', input: withHeader({ payee_account_scheme: null, payee_account_identifier: null }) },
  { name: 'broken-payment-means', why: 'a payment means that is no code of the list', input: withHeader({ payment_means_code: '99' }) },
  { name: 'broken-category', why: 'a category of the European standard the format does not have', input: untaxed('AE') },
  { name: 'broken-zero-rated-reason', why: 'a zero-rated group that gives a reason', input: untaxed('Z', {}, { exemption_reason: 'GST-free.' }) },
  { name: 'broken-outside-scope', why: 'a line outside the scope of the tax beside a taxable one', input: { ...invoice, lines: [invoice.lines[0] as Line, { ...(invoice.lines[1] as Line), vat_category: 'O' }], taxes: [invoice.taxes[0] as Tax, { ...(invoice.taxes[1] as Tax), vat_category: 'O' }] } },
  { name: 'broken-tax', why: 'a tax more than one dollar from its base times its rate', input: offBy('121.01', '1421.01') },
  { name: 'broken-exempt-tax', why: 'an exempt group that charges a tax', input: { ...untaxed('E', { amount_tax: '10.00', amount_total: '1010.00', amount_residual: '1010.00' }, { tax_charged: '10.00' }) } },
  { name: 'broken-base', why: 'groups whose bases are not their lines', input: { ...withTax({ base_amount: '1202.00' }), lines: [invoice.lines[0] as Line, { ...(invoice.lines[1] as Line), amount_untaxed: '99.99' }] } },
  { name: 'broken-no-breakdown', why: 'a document without a tax breakdown', input: { ...invoice, taxes: [] } },
  { name: 'broken-rate', why: 'a standard rate of zero', input: { ...untaxed('S') } },
  { name: 'broken-line-amount', why: 'a line that is not its quantity times its price', input: withLine({ unit_price: '149.00' }) },
  { name: 'broken-total', why: 'a total that does not add up', input: withHeader({ amount_total: '1421.00', amount_residual: '1421.00' }) },
  { name: 'broken-decimals', why: 'a tax with three decimals', input: offBy('120.005', '1420.01') },
  { name: 'broken-tax-sign', why: 'a tax given back in one currency and charged in the other', input: withHeader({ currency_code: 'USD' }), options: { accounting: { currency: 'AUD', taxTotal: '-184.62' } } },
];
