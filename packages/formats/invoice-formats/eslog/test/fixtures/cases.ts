import type { EslogInput, EslogOptions } from '../../src/index.js';

/**
 * The documents the tests are made of. Every party, number and address is
 * invented, in the shape the format checks.
 *
 * Each case is written to `<name>.xml` beside this file, byte for byte what the
 * generator returns, and `verdicts.json` records what the published schema said
 * of that file. A case that is right breaks no rule; a `broken-` one is wrong,
 * and `breaks` names what the manual or the European standard says of it, which
 * a schema does not see.
 */

export interface Case {
  name: string;
  why: string;
  input: EslogInput;
  options?: EslogOptions;
  breaks?: string[];
}

const invoice: EslogInput = {
  header: {
    doc_type: 'sale_invoice',
    number: '2026-0001',
    document_date: '2026-11-16',
    due_date: '2026-12-16',
    delivery_date: '2026-11-12',
    tax_point_date: '2026-11-12',
    currency_code: 'EUR',
    amount_untaxed: '1294.50',
    amount_tax: '271.09',
    amount_total: '1565.59',
    amount_paid: '0.00',
    amount_residual: '1565.59',
    payment_terms: 'Plačilo v 30 dneh.',
    payment_means_code: '30',
    payment_reference: 'SI00 2026-0001',
    payee_iban: 'SI56 0000 0000 0000 000',
    payee_bic: 'INVESI2X',
    buyer_reference: 'ODDELEK-1',
    order_reference: 'N-0001',
    contract_reference: 'P-0001',
    project_reference: 'PROJEKT-1',
    note: 'Prva vrstica & <druga>\nTretja vrstica',
    seller_name: 'Izmišljena trgovina',
    seller_legal_name: 'Izmišljena trgovina d.o.o.',
    seller_legal_form: 'd.o.o.',
    seller_vat_number: 'SI99999999',
    seller_registration_number: '9999999000',
    seller_address_line1: 'Izmišljena ulica 1',
    seller_address_line2: 'Vhod B',
    seller_postal_code: '1000',
    seller_city: 'Ljubljana',
    seller_country: 'SI',
    seller_email: 'racuni@prodajalec.example.test',
    seller_phone: '+386 1 000 00 00',
    seller_peppol_scheme: '9949',
    seller_peppol_identifier: 'SI99999999',
    buyer_name: 'Primer kupca d.d.',
    buyer_vat_number: 'SI88888888',
    buyer_registration_number: '8888888000',
    buyer_address_line1: 'Primerova cesta 2',
    buyer_postal_code: '2000',
    buyer_city: 'Maribor',
    buyer_country: 'SI',
    buyer_email: 'prejem@kupec.example.test',
    delivery_address_line1: 'Skladiščna ulica 3',
    delivery_postal_code: '3000',
    delivery_city: 'Celje',
    delivery_country: 'SI',
  },
  lines: [
    { sequence: 10, item_name: 'Svetovanje', item_description: 'Na lokaciji', seller_item_identifier: 'SVET-1', quantity: '8', unit_code: 'HUR', unit_price: '150.00', amount_untaxed: '1200.00', vat_category: 'S', vat_rate: '22.0000' },
    { sequence: 20, item_name: 'Živila', quantity: '3', unit_code: 'KGM', unit_price: '20.00', discount_percent: '12.50', amount_untaxed: '52.50', vat_category: 'S', vat_rate: '9.5000' },
    { sequence: 30, item_name: 'Knjiga', quantity: '2', unit_code: 'C62', unit_price: '21.00', amount_untaxed: '42.00', vat_category: 'S', vat_rate: '5.0000' },
    { line_type: 'note', sequence: 40, item_name: 'Hvala', quantity: null, unit_price: null, amount_untaxed: '0' },
  ],
  taxes: [
    { vat_category: 'S', tax_rate: '22.0000', base_amount: '1200.00', tax_charged: '264.00' },
    { vat_category: 'S', tax_rate: '9.5000', base_amount: '52.50', tax_charged: '4.99' },
    { vat_category: 'S', tax_rate: '5.0000', base_amount: '42.00', tax_charged: '2.10' },
  ],
};

type Header = Partial<EslogInput['header']>;
type Line = EslogInput['lines'][number];

const withHeader = (header: Header, input: EslogInput = invoice): EslogInput => ({ ...input, header: { ...input.header, ...header } });
const withLine = (line: Partial<Line>, input: EslogInput = invoice): EslogInput => ({
  ...input,
  lines: input.lines.map((each, i) => (i === 0 ? { ...each, ...line } : each)),
});

/** One line of 1 000 in a category that charges nothing. */
const untaxed = (category: string, tax: Partial<EslogInput['taxes'][number]>, line: Partial<Line> = {}, header: Header = {}): EslogInput => ({
  header: { ...invoice.header, amount_untaxed: '1000.00', amount_tax: '0.00', amount_total: '1000.00', amount_residual: '1000.00', ...header },
  lines: [{ sequence: 10, item_name: 'Blago', quantity: '1', unit_code: 'C62', unit_price: '1000.00', amount_untaxed: '1000.00', vat_category: category, vat_rate: '0', ...line }],
  taxes: [{ vat_category: category, tax_rate: '0', base_amount: '1000.00', tax_charged: '0.00', ...tax }],
});

const abroad: Header = {
  buyer_name: 'Voorbeeld Handel',
  buyer_vat_number: 'NL999999999B99',
  buyer_registration_number: null,
  buyer_address_line1: 'Verzonnenstraat 2',
  buyer_postal_code: '1000 AA',
  buyer_city: 'Amsterdam',
  buyer_region: 'Noord-Holland',
  buyer_country: 'NL',
  delivery_address_line1: 'Verzonnenstraat 2',
  delivery_postal_code: '1000 AA',
  delivery_city: 'Amsterdam',
  delivery_country: 'NL',
};

const construction = (line: Partial<Line>): EslogInput =>
  untaxed(
    'AE',
    { exemption_code: 'VATEX-EU-AE', exemption_reason: 'Obrnjena davčna obveznost, 76.a člen ZDDV-1.', tax_treatment: 'domestic_reverse_charge' },
    { item_name: 'Gradbena storitev', ...line },
  );

const exempt = { exemption_code: 'VATEX-EU-135-1', exemption_reason: 'Oproščeno plačila DDV, 44. člen ZDDV-1.' };

const small: Header = {
  seller_vat_number: '99999999',
  buyer_vat_number: null,
  payment_reference: 'Račun 2026-0001',
};

export const CASES: Case[] = [
  { name: 'invoice', why: 'the three rates, a discount, a delivery address and every reference', input: invoice },
  {
    name: 'credit-note',
    why: 'a credit note names the invoice it credits',
    input: withHeader({ doc_type: 'sale_credit_note', number: '2026-D-0001', document_date: '2026-11-20', due_date: null, payment_terms: null }),
    options: { precedingInvoice: { number: '2026-0001', issueDate: '2026-11-16' } },
  },
  { name: 'invoice-long-number', why: 'a number longer than the reference of a message', input: withHeader({ number: 'PODRUZNICA-LJUBLJANA/2026/000001' }) },
  { name: 'invoice-part-paid', why: 'an amount paid before', input: withHeader({ amount_paid: '500.00', amount_residual: '1065.59' }) },
  {
    name: 'invoice-long-text',
    why: 'payment terms longer than one text element',
    input: withHeader({ payment_terms: Array.from({ length: 120 }, (_, i) => `pogoj ${i + 1}`).join(' ') }),
  },
  {
    name: 'invoice-other-member-state',
    why: 'goods to another Member State',
    input: untaxed('K', { exemption_code: 'VATEX-EU-IC', exemption_reason: 'Oproščeno plačila DDV, 46. člen ZDDV-1.' }, {}, abroad),
  },
  {
    name: 'invoice-export',
    why: 'goods out of the European Union',
    input: untaxed('G', { exemption_code: 'VATEX-EU-G', exemption_reason: 'Oproščeno plačila DDV, 52. člen ZDDV-1.' }, {}, {
      ...abroad,
      buyer_vat_number: null,
      buyer_country: 'RS',
      delivery_country: 'RS',
    }),
    options: { buyerTaxNumber: '999999999' },
  },
  { name: 'invoice-construction', why: 'the domestic reverse charge states the base and the tax due', input: construction({ reverse_charge_rate: '22' }) },
  {
    name: 'invoice-services-abroad',
    why: 'the reverse charge of another Member State states no Slovenian rate',
    input: untaxed(
      'AE',
      { exemption_code: 'VATEX-EU-AE', exemption_reason: 'Obrnjena davčna obveznost, 25. člen ZDDV-1.', tax_treatment: 'intracom_services' },
      { item_name: 'Svetovanje' },
      abroad,
    ),
  },
  { name: 'invoice-exempt', why: 'an exempt lease', input: untaxed('E', exempt) },
  {
    name: 'invoice-two-exemptions',
    why: 'two reasons, one text segment each',
    input: {
      ...untaxed('E', exempt, {}, { amount_untaxed: '1200.00', amount_total: '1200.00', amount_residual: '1200.00', ...abroad }),
      lines: [
        ...untaxed('E', exempt).lines,
        { sequence: 20, item_name: 'Blago', quantity: '1', unit_code: 'C62', unit_price: '200.00', amount_untaxed: '200.00', vat_category: 'K', vat_rate: '0' },
      ],
      taxes: [
        ...untaxed('E', exempt).taxes,
        { vat_category: 'K', tax_rate: '0', base_amount: '200.00', tax_charged: '0.00', exemption_code: 'VATEX-EU-IC', exemption_reason: 'Oproščeno plačila DDV, 46. člen ZDDV-1.' },
      ],
    },
  },
  {
    name: 'invoice-small-business',
    why: 'a seller not identified for VAT, and a buyer that is not either, have a tax number alone',
    input: untaxed('O', { exemption_code: 'VATEX-EU-O', exemption_reason: 'DDV ni obračunan, 94. člen ZDDV-1.' }, {}, small),
    options: { buyerTaxNumber: '88888888' },
  },
  {
    name: 'invoice-dollars',
    why: 'the total VAT in euros beside the one in dollars',
    input: withHeader({ currency_code: 'USD' }),
    options: { accounting: { currency: 'EUR', taxTotal: '232.49' } },
  },

  { name: 'broken-buyer-tax-number', why: 'a buyer without any tax number', input: withHeader({ buyer_vat_number: null }), breaks: ['NBT-013'] },
  { name: 'broken-seller-vat-number', why: 'a seller that charges VAT under a number without its prefix', input: withHeader({ seller_vat_number: '99999999' }), breaks: ['BT-31'] },
  { name: 'broken-reverse-charge', why: 'the domestic reverse charge without its rate', input: construction({}), breaks: ['NBT-053'] },
  {
    name: 'broken-exemption-sentence',
    why: 'the code of an exemption without its sentence',
    input: untaxed('E', { exemption_code: 'VATEX-EU-135-1' }),
    breaks: ['BT-120'],
  },
  {
    name: 'broken-exemption',
    why: 'no reason for charging no tax',
    input: untaxed('E', {}),
    breaks: ['BR-E-10'],
  },
  { name: 'broken-total', why: 'a total that is not the sum', input: withHeader({ amount_total: '1565.60' }), breaks: ['BR-CO-15', 'BR-CO-16'] },
  {
    name: 'broken-total-decimals',
    why: 'a total VAT with three decimals',
    input: withHeader({ amount_tax: '271.091' }),
    breaks: ['BR-CO-14', 'BR-DEC-13'],
  },
  {
    name: 'broken-long-address',
    why: 'an address, a city and a bank identifier longer than the schema holds',
    input: withHeader({
      buyer_address_line1: 'Primerova cesta v zelo dolgi izmišljeni ulici 2',
      buyer_city: 'Sveti Primer v zelo dolgih Slovenskih goricah',
      payee_bic: 'INVESI2XXXXX',
    }),
  },
  { name: 'broken-long-name', why: 'a line whose name is longer than the schema holds', input: withLine({ item_name: 'Svetovanje '.repeat(24).trim() }) },
  { name: 'broken-line-number', why: 'a line numbered beyond six characters', input: withLine({ sequence: 1000000 }) },
  { name: 'broken-price', why: 'a price of seven decimals', input: withLine({ unit_price: '150.0000001' }) },
];
