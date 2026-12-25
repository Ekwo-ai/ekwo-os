import type { XRechnungInput, XRechnungOptions } from '../../src/index.js';

/**
 * The documents the tests are made of. Every party, number and address is
 * invented. The IBAN is the dummy one of the test suite KoSIT publishes, and has
 * to stay a short number: SaxonJS computes `mod 97` in floating point, so it
 * finds a real account of twenty digits wrong and warns of it (BR-DE-19).
 *
 * Each case is written to `<name>.xml` beside this file, byte for byte what the
 * generator returns, and `verdicts.json` records what the two published
 * Schematrons said of that file. A case that is right breaks no rule; a
 * `broken-` one is wrong, and says how.
 */

export interface Case {
  name: string;
  why: string;
  input: XRechnungInput;
  options?: XRechnungOptions;
}

const parties = {
  seller_name: 'Muster Werkstatt',
  seller_legal_name: 'Muster Werkstatt GmbH',
  seller_legal_form: 'GmbH',
  seller_vat_number: 'DE999999999',
  seller_registration_number: 'HRB 99999',
  seller_address_line1: 'Beispielstraße 1',
  seller_postal_code: '10115',
  seller_city: 'Berlin',
  seller_country: 'DE',
  seller_email: 'rechnung@seller.example.test',
  seller_phone: '+49 30 0000000',
  buyer_name: 'Beispiel Handel AG',
  buyer_vat_number: 'DE888888888',
  buyer_address_line1: 'Musterweg 2',
  buyer_postal_code: '20095',
  buyer_city: 'Hamburg',
  buyer_country: 'DE',
  buyer_email: 'eingang@buyer.example.test',
};

const invoice: XRechnungInput = {
  header: {
    doc_type: 'sale_invoice',
    number: 'RE-2027-0001',
    document_date: '2027-01-15',
    due_date: '2027-02-14',
    delivery_date: '2027-01-12',
    currency_code: 'EUR',
    amount_untaxed: '1300.00',
    amount_tax: '235.00',
    amount_total: '1535.00',
    amount_paid: '0.00',
    amount_residual: '1535.00',
    payment_terms: 'Zahlbar innerhalb von 30 Tagen',
    payment_means_code: '58',
    payment_reference: 'RE-2027-0001',
    payee_iban: 'DE79 0000 0000 1234 5678 90',
    buyer_reference: 'Bestellung 4711',
    ...parties,
  },
  lines: [
    { sequence: 10, item_name: 'Beratung', item_description: 'Vor Ort', quantity: '8', unit_code: 'HUR', unit_price: '150.00', amount_untaxed: '1200.00', vat_category: 'S', vat_rate: '19.00' },
    { sequence: 20, item_name: 'Handbuch', quantity: '4', unit_code: 'C62', unit_price: '27.7778', discount_percent: '10.00', amount_untaxed: '100.00', vat_category: 'S', vat_rate: '7.00' },
  ],
  taxes: [
    { vat_category: 'S', tax_rate: '19.00', base_amount: '1200.00', tax_charged: '228.00' },
    { vat_category: 'S', tax_rate: '7.00', base_amount: '100.00', tax_charged: '7.00' },
  ],
};

type Header = Partial<XRechnungInput['header']>;

const withHeader = (header: Header, input: XRechnungInput = invoice): XRechnungInput => ({
  ...input,
  header: { ...input.header, ...header },
});

/** One line of 1 000 euros in a category that charges nothing. */
const untaxed = (category: string, tax: { exemption_code?: string; exemption_reason?: string }, header: Header = {}): XRechnungInput => ({
  header: { ...invoice.header, amount_untaxed: '1000.00', amount_tax: '0.00', amount_total: '1000.00', amount_residual: '1000.00', ...header },
  lines: [{ sequence: 10, item_name: 'Leistung', quantity: '1', unit_code: 'C62', unit_price: '1000.00', amount_untaxed: '1000.00', vat_category: category, vat_rate: '0' }],
  taxes: [{ vat_category: category, tax_rate: '0', base_amount: '1000.00', tax_charged: '0.00', ...tax }],
});

const outsideScope = untaxed('O', { exemption_code: 'VATEX-EU-O', exemption_reason: 'Nicht steuerbar.' });

export const CASES: readonly Case[] = [
  { name: 'invoice', why: 'two rates, a discount, a credit transfer, both parties reached by e-mail', input: invoice },
  {
    name: 'invoice-public-buyer',
    why: 'a Leitweg-ID as the buyer reference and the electronic address, and a named contact',
    input: withHeader({ buyer_reference: '04011000-1234512345-06' }),
    options: {
      buyerEndpoint: { scheme: '0204', id: '04011000-1234512345-06' },
      sellerContact: { name: 'Buchhaltung', phone: '+49 30 0000001', email: 'buchhaltung@seller.example.test' },
    },
  },
  {
    name: 'invoice-discount',
    why: 'two discounts for early payment, as the last lines of the payment terms',
    input: withHeader({ payment_terms: '30 Tage netto\n#SKONTO#TAGE=7#PROZENT=2.00#\n#SKONTO#TAGE=14#PROZENT=1.00#BASISBETRAG=1535.00#' }),
  },
  {
    name: 'invoice-tax-number',
    why: 'a seller with a tax number and no VAT identifier',
    input: withHeader({ seller_vat_number: null }),
    options: { sellerTaxNumber: '99/999/99999' },
  },
  {
    name: 'invoice-reverse-charge',
    why: 'the buyer owes the tax',
    input: untaxed('AE', { exemption_code: 'VATEX-EU-AE', exemption_reason: 'Steuerschuldnerschaft des Leistungsempfängers.' }),
  },
  {
    name: 'invoice-supply-abroad',
    why: 'goods delivered to another Member State',
    input: untaxed(
      'K',
      { exemption_code: 'VATEX-EU-IC', exemption_reason: 'Steuerfreie innergemeinschaftliche Lieferung.' },
      {
        buyer_vat_number: 'NL999999999B01', buyer_country: 'NL', buyer_postal_code: '1011 AA', buyer_city: 'Amsterdam',
        delivery_address_line1: 'Verzonnenstraat 2', delivery_postal_code: '1011 AA', delivery_city: 'Amsterdam', delivery_country: 'NL',
      },
    ),
  },
  {
    name: 'invoice-exempt',
    why: 'an exempt supply',
    input: untaxed('E', { exemption_reason: 'Steuerfrei nach § 4 Nr. 21 UStG.' }),
  },
  { name: 'invoice-outside-scope', why: 'a rate of zero on the group and none on the line', input: outsideScope },
  {
    name: 'invoice-outside-scope-no-rate',
    why: 'the books give the group outside the scope of VAT no rate',
    input: { ...outsideScope, taxes: outsideScope.taxes.map((tax) => ({ ...tax, tax_rate: null })) },
  },
  {
    name: 'credit-note',
    why: 'a credit note that names its invoice',
    input: withHeader({ doc_type: 'sale_credit_note', number: 'GS-2027-0001', document_date: '2027-01-20', due_date: null }),
    options: { precedingInvoice: { number: 'RE-2027-0001', issueDate: '2027-01-15' } },
  },

  { name: 'broken-buyer-reference', why: 'no buyer reference', input: withHeader({ buyer_reference: null, order_reference: 'PO-1' }) },
  { name: 'broken-no-contact', why: 'neither a telephone nor an e-mail address of the seller', input: withHeader({ seller_phone: null, seller_email: null }) },
  { name: 'broken-contact-phone', why: 'a contact without a telephone', input: withHeader({ seller_phone: null }) },
  {
    name: 'broken-contact-email',
    why: 'a contact without an e-mail address',
    input: withHeader({ seller_email: null }),
    options: { sellerEndpoint: { scheme: '9930', id: 'DE999999999' } },
  },
  {
    name: 'broken-addresses',
    why: 'three addresses without a city and a postal code',
    input: withHeader({ seller_city: null, seller_postal_code: null, buyer_city: null, buyer_postal_code: null, delivery_country: 'DE' }),
  },
  { name: 'broken-buyer-address', why: 'a buyer with no electronic address', input: withHeader({ buyer_email: null }) },
  { name: 'broken-no-payment', why: 'nothing said of how to pay', input: withHeader({ payment_means_code: null, payee_iban: null, payment_reference: null }) },
  { name: 'broken-transfer', why: 'a transfer to no account', input: withHeader({ payee_iban: null }) },
  { name: 'broken-card', why: 'a card payment, with an account beside it', input: withHeader({ payment_means_code: '54' }) },
  { name: 'broken-direct-debit', why: 'a SEPA direct debit, with an account beside it', input: withHeader({ payment_means_code: '59' }) },
  { name: 'broken-direct-debit-other', why: 'a direct debit without a mandate', input: withHeader({ payment_means_code: '49', payee_iban: null }) },
  { name: 'broken-discount', why: 'a discount with one decimal', input: withHeader({ payment_terms: '#SKONTO#TAGE=7#PROZENT=2.0#' }) },
  { name: 'broken-unidentified-seller', why: 'a seller known to no tax office', input: withHeader({ seller_vat_number: null }) },
  {
    name: 'broken-supply-abroad-seller',
    why: 'a supply to another Member State by a seller with a tax number alone',
    input: untaxed('K', { exemption_code: 'VATEX-EU-IC' }, { seller_vat_number: null, delivery_country: 'NL', delivery_city: 'Amsterdam', delivery_postal_code: '1011 AA' }),
    options: { sellerTaxNumber: '99/999/99999' },
  },
  {
    name: 'broken-group-rate',
    why: 'a group of the breakdown without a rate',
    input: { ...invoice, taxes: [{ ...(invoice.taxes[0] as XRechnungInput['taxes'][number]), tax_rate: null }, invoice.taxes[1] as XRechnungInput['taxes'][number]] },
  },
  { name: 'broken-no-breakdown', why: 'no VAT breakdown', input: { ...invoice, taxes: [] } },
  { name: 'broken-total', why: 'a total that does not add up', input: withHeader({ amount_total: '1536.00', amount_residual: '1536.00' }) },
];
