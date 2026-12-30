import type { SelfBillingInput, SelfBillingOptions } from '../../src/index.js';

/**
 * The documents the tests are made of: a power producer sells its surplus to
 * an energy community, which invoices it itself. Every party, number and
 * address is invented; `0999999922` and `0999999823` pass the check digits of
 * a Belgian enterprise number in a range none was issued in, and
 * `BE68539007547034` is the IBAN the ISO 13616 documentation prints.
 *
 * As in the books, `seller_*` is the company that keeps them — here the buyer
 * — and `buyer_*` its contact, the supplier.
 *
 * Each case is written to `<name>.xml` beside this file, byte for byte what the
 * generator returns, and `verdicts.json` records what the two published
 * Schematrons said of that file. A case that is right breaks no rule; a
 * `broken-` one is wrong, and says how.
 */

export interface Case {
  name: string;
  why: string;
  input: SelfBillingInput;
  options?: SelfBillingOptions;
}

const options: SelfBillingOptions = {
  supplierRegistrationScheme: '0208',
  buyerRegistrationScheme: '0208',
  supplierAccount: { account: 'BE68 5390 0754 7034' },
};

const invoice: SelfBillingInput = {
  header: {
    doc_type: 'purchase_invoice',
    number: 'SB-2027-0001',
    document_date: '2027-01-31',
    due_date: '2027-03-02',
    delivery_date: '2027-01-31',
    currency_code: 'EUR',
    amount_untaxed: '1150.00',
    amount_tax: '216.00',
    amount_total: '1366.00',
    amount_paid: '0.00',
    amount_residual: '1366.00',
    payment_terms: '30 days net',
    payment_means_code: '58',
    payment_reference: 'SB-2027-0001',
    // The company's own account, as the view gives it: written nowhere.
    payee_iban: 'BE00 0000 0000 0000',
    payee_bic: 'XXXXBEBB',
    buyer_reference: 'Agreement 12',
    contract_reference: 'SBA-2026-12',
    seller_name: 'Demo Community',
    seller_legal_name: 'Demo Community ASBL',
    seller_legal_form: 'ASBL',
    seller_vat_number: 'BE0999999922',
    seller_registration_number: '0999.999.922',
    seller_address_line1: 'Rue Inventée 1',
    seller_postal_code: '1000',
    seller_city: 'Bruxelles',
    seller_country: 'BE',
    seller_email: 'billing@community.example.test',
    seller_phone: '+32 2 000 00 00',
    seller_peppol_scheme: '0208',
    seller_peppol_identifier: '0999999922',
    buyer_name: 'Example Producer SRL',
    buyer_vat_number: 'BE0999999823',
    buyer_registration_number: '0999.999.823',
    buyer_address_line1: 'Quai Imaginaire 3',
    buyer_postal_code: '4000',
    buyer_city: 'Liège',
    buyer_country: 'BE',
    buyer_email: 'office@producer.example.test',
    buyer_phone: '+32 4 000 00 00',
    buyer_peppol_scheme: '0208',
    buyer_peppol_identifier: '0999999823',
  },
  lines: [
    { sequence: 10, item_name: 'Electricity fed in, January', quantity: '10000', unit_code: 'KWH', unit_price: '0.0980', amount_untaxed: '980.00', vat_category: 'S', vat_rate: '21.00' },
    { sequence: 20, item_name: 'Printed readings', quantity: '10', unit_code: 'C62', unit_price: '17.0000', amount_untaxed: '170.00', vat_category: 'S', vat_rate: '6.00' },
  ],
  taxes: [
    { vat_category: 'S', tax_rate: '21.00', base_amount: '980.00', tax_charged: '205.80' },
    { vat_category: 'S', tax_rate: '6.00', base_amount: '170.00', tax_charged: '10.20' },
  ],
};

type Header = Partial<SelfBillingInput['header']>;

const withHeader = (header: Header, input: SelfBillingInput = invoice): SelfBillingInput => ({
  ...input,
  header: { ...input.header, ...header },
});

/** One line of 1 000 euros in a category that charges nothing. */
const untaxed = (category: string, tax: { exemption_code?: string; exemption_reason?: string }, header: Header = {}): SelfBillingInput => ({
  header: { ...invoice.header, amount_untaxed: '1000.00', amount_tax: '0.00', amount_total: '1000.00', amount_residual: '1000.00', ...header },
  lines: [{ sequence: 10, item_name: 'Service', quantity: '1', unit_code: 'C62', unit_price: '1000.00', amount_untaxed: '1000.00', vat_category: category, vat_rate: '0' }],
  taxes: [{ vat_category: category, tax_rate: '0', base_amount: '1000.00', tax_charged: '0.00', ...tax }],
});

const addressed = (scheme: string, id: string): Header => ({ buyer_peppol_scheme: scheme, buyer_peppol_identifier: id });

const CASES_OF: readonly Case[] = [
  { name: 'invoice', why: 'two rates, paid into the account of the supplier', input: invoice },
  {
    name: 'invoice-reverse-charge',
    why: 'the buyer owes the tax',
    input: untaxed('AE', { exemption_code: 'VATEX-EU-AE', exemption_reason: 'Reverse charge.' }),
  },
  { name: 'invoice-exempt', why: 'an exempt supply', input: untaxed('E', { exemption_reason: 'Exempt.' }) },
  {
    name: 'invoice-outside-scope',
    why: 'nobody is named by a VAT identifier',
    input: untaxed('O', { exemption_code: 'VATEX-EU-O', exemption_reason: 'Outside the scope of VAT.' }),
  },
  { name: 'invoice-no-account', why: 'a means of payment that asks for no account, and no account given', input: withHeader({ payment_means_code: '1' }), options: { supplierAccount: undefined } },
  { name: 'invoice-no-due-date', why: 'an amount due with neither a date nor terms, which the standard no longer refuses', input: withHeader({ due_date: null, payment_terms: null }) },
  { name: 'invoice-negative', why: 'an invoice that corrects another by a negative amount', input: {
    header: { ...invoice.header, number: 'SB-2027-0002', amount_untaxed: '-98.00', amount_tax: '-20.58', amount_total: '-118.58', amount_residual: '-118.58' },
    lines: [{ sequence: 10, item_name: 'Electricity fed in, January, reading corrected', quantity: '-1000', unit_code: 'KWH', unit_price: '0.0980', amount_untaxed: '-98.00', vat_category: 'S', vat_rate: '21.00' }],
    taxes: [{ vat_category: 'S', tax_rate: '21.00', base_amount: '-98.00', tax_charged: '-20.58' }],
  }, options: { precedingInvoice: { number: 'SB-2027-0001', issueDate: '2027-01-31' } } },
  { name: 'invoice-new-scheme', why: 'an electronic address scheme the lists gained', input: withHeader(addressed('0246', '99999999')) },
  { name: 'invoice-new-currency', why: 'a currency the lists gained', input: withHeader({ currency_code: 'XCG' }) },
  {
    name: 'credit-note',
    why: 'a self-billed credit note that names its invoice',
    input: withHeader({ doc_type: 'purchase_credit_note', number: 'SBC-2027-0001', document_date: '2027-02-05' }),
    options: { precedingInvoice: { number: 'SB-2027-0001', issueDate: '2027-01-31' } },
  },

  { name: 'broken-no-account', why: 'a transfer, and the account of the header is not the supplier’s', input: invoice, options: { supplierAccount: undefined } },
  { name: 'broken-no-supplier-address', why: 'a supplier the network does not reach', input: withHeader({ buyer_peppol_scheme: null, buyer_peppol_identifier: null }) },
  { name: 'broken-no-buyer-address', why: 'a company with no electronic address', input: withHeader({ seller_peppol_scheme: null, seller_peppol_identifier: null }) },
  { name: 'broken-unidentified-supplier', why: 'a supplier with neither a VAT identifier nor a registration number', input: withHeader({ buyer_vat_number: null, buyer_registration_number: null }) },
  { name: 'broken-gone-scheme', why: 'an electronic address scheme Peppol no longer delivers to', input: withHeader(addressed('0037', '999999')) },
  { name: 'broken-unknown-scheme', why: 'a scheme no list holds', input: withHeader(addressed('0000', '999999')) },
  { name: 'broken-registration-scheme', why: 'a registration number under a scheme that is none', input: invoice, options: { supplierRegistrationScheme: '9999' } },
  { name: 'broken-gone-currency', why: 'a currency the lists lost', input: withHeader({ currency_code: 'BGN' }) },
  { name: 'broken-reference', why: 'neither a buyer reference nor a purchase order', input: withHeader({ buyer_reference: null }) },
  { name: 'broken-total', why: 'a total that does not add up', input: withHeader({ amount_total: '1367.00', amount_residual: '1367.00' }) },
  { name: 'broken-no-breakdown', why: 'no VAT breakdown', input: { ...invoice, taxes: [] } },
];

export const CASES: readonly Case[] = CASES_OF.map((each) => ({ ...each, options: { ...options, ...each.options } }));
