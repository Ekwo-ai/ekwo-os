import type { KsefFa3Input, Row } from '../src/index.js';

/**
 * A Polish company and its books, as the three views publish them.
 *
 * The customers are those of the golden year of the Polish pack
 * (`packs/pl/golden/scenario.json`), and the taxes its codes, each with the
 * treatment the pack gives it. Every name, number and address is fictional;
 * the NIPs are ten digits whose check digit is right, and belong to nobody
 * we know of.
 */

export const GENERATED_AT = '2026-02-15T10:30:00+01:00';

export const COMPANY: Row = {
  seller_name: 'Meble Przykład',
  seller_legal_name: 'Meble Przykład Sp. z o.o.',
  seller_vat_number: 'PL9876543210',
  seller_address_line1: 'ul. Przykładowa 1',
  seller_postal_code: '00-001',
  seller_city: 'Warszawa',
  seller_country: 'PL',
  seller_email: 'faktury@meble.example',
};

const DOMESTIC: Row = {
  buyer_name: 'Nowoczesne Biuro Sp. z o.o.',
  buyer_vat_number: '1111111111',
  buyer_address_line1: 'ul. Biurowa 10',
  buyer_postal_code: '30-001',
  buyer_city: 'Kraków',
  buyer_country: 'PL',
};

const GERMAN: Row = {
  buyer_name: 'Rheinmetall Werkzeuge GmbH',
  buyer_vat_number: 'DE999999999',
  buyer_address_line1: 'Werkstraße 5',
  buyer_postal_code: '50667',
  buyer_city: 'Köln',
  buyer_country: 'DE',
};

const FRENCH: Row = {
  buyer_name: 'Atelier Numérique SARL',
  buyer_vat_number: 'FR00999999999',
  buyer_address_line1: '12 rue Inventée',
  buyer_postal_code: '75001',
  buyer_city: 'Paris',
  buyer_country: 'FR',
};

const AMERICAN: Row = {
  buyer_name: 'Prairie Import Corp.',
  buyer_vat_number: null,
  buyer_address_line1: '1 Invented Avenue',
  buyer_postal_code: '68102',
  buyer_city: 'Omaha',
  buyer_country: 'US',
};

const TENANT: Row = {
  buyer_name: 'Przychodnia Zdrowie Sp. z o.o.',
  buyer_vat_number: 'PL5555555555',
  buyer_address_line1: 'ul. Zdrowa 3',
  buyer_postal_code: '80-001',
  buyer_city: 'Gdańsk',
  buyer_country: 'PL',
};

const tax = (code: string, treatment: string, rate: string, base: string, charged: string, overrides: Row = {}): Row => ({
  tax_id: `tax-${code}`,
  tax_code: code,
  vat_category: treatment === 'domestic' ? 'S' : null,
  tax_rate: rate,
  base_amount: base,
  tax_charged: charged,
  exemption_reason: null,
  tax_treatment: treatment,
  ...overrides,
});

const line = (taxCode: string, overrides: Row = {}): Row => ({
  sequence: 1,
  line_type: 'product',
  item_name: 'Biurko',
  seller_item_identifier: 'BIU-01',
  quantity: '10.0000',
  unit_code: 'C62',
  unit_price: '1000.0000',
  unit_price_includes_tax: false,
  amount_untaxed: '10000.00',
  tax_id: `tax-${taxCode}`,
  ...overrides,
});

const head = (customer: Row, overrides: Row = {}): Row => ({
  doc_type: 'sale_invoice',
  number: 'FV/0001/2026',
  document_date: '2026-02-15',
  delivery_date: '2026-02-15',
  currency_code: 'PLN',
  due_date: '2026-03-17',
  payment_means_code: '30',
  payee_iban: 'PL61 1090 1014 0000 0712 1981 2874',
  payee_bic: 'WBKPPLPP',
  ...COMPANY,
  ...customer,
  ...overrides,
});

/** A domestic sale at the standard rate, to a company identified by its NIP. */
export function domestic(): KsefFa3Input {
  return {
    header: head(DOMESTIC, { amount_total: '12300.00' }),
    lines: [line('PL-S-23'), { sequence: 2, line_type: 'section', item_name: 'Dostawa' }],
    taxes: [tax('PL-S-23', 'domestic', '23.0000', '10000.00', '2300.00')],
    generatedAt: GENERATED_AT,
  };
}

/** One invoice at the three rates of the structure, delivered the day before it was issued. */
export function threeRates(): KsefFa3Input {
  return {
    header: head(DOMESTIC, { number: 'FV/0002/2026', delivery_date: '2026-02-14', amount_total: '1822.50' }),
    lines: [
      line('PL-S-23', { quantity: '1', unit_price: '1000', amount_untaxed: '1000.00' }),
      line('PL-S-8', { sequence: 2, item_name: 'Usługa montażu', quantity: '2', unit_price: '250', amount_untaxed: '500.00' }),
      line('PL-S-5', { sequence: 3, item_name: 'Kawa', quantity: '0.5', unit_price: '100', amount_untaxed: '50.00' }),
    ],
    taxes: [
      tax('PL-S-23', 'domestic', '23.0000', '1000.00', '230.00'),
      tax('PL-S-5', 'domestic', '5.0000', '50.00', '2.50'),
      tax('PL-S-8', 'domestic', '8.0000', '500.00', '40.00'),
    ],
    generatedAt: GENERATED_AT,
  };
}

/** An intra-Community supply of goods of the European Union, at 0 % WDT, to a German company. */
export function intraCommunityGoods(): KsefFa3Input {
  return {
    header: head(GERMAN, { number: 'FV/0004/2026', amount_total: '5000.00' }),
    lines: [line('PL-S-WDT', { quantity: '5', amount_untaxed: '5000.00' })],
    taxes: [tax('PL-S-WDT', 'intracom_goods', '0.0000', '5000.00', '0.00', { vat_category: 'K' })],
    generatedAt: GENERATED_AT,
  };
}

/** An export of goods outside the European Union, to a customer with no tax identifier. */
export function exportOfGoods(): KsefFa3Input {
  return {
    header: head(AMERICAN, { number: 'FV/0005/2026', amount_total: '2000.00' }),
    lines: [line('PL-S-EXPORT', { quantity: '2', amount_untaxed: '2000.00' })],
    taxes: [tax('PL-S-EXPORT', 'export', '0.0000', '2000.00', '0.00', { vat_category: 'G' })],
    generatedAt: GENERATED_AT,
  };
}

/** Services to a taxable person of another Member State, whose place is there: np II, reverse charged. */
export function intraCommunityServices(): KsefFa3Input {
  return {
    header: head(FRENCH, { number: 'FV/0006/2026', amount_total: '8000.00' }),
    lines: [line('PL-S-USLUGI-UE', { item_name: 'Projekt wnętrza', quantity: '1', unit_price: '8000', amount_untaxed: '8000.00' })],
    taxes: [tax('PL-S-USLUGI-UE', 'intracom_services', '0.0000', '8000.00', '0.00', { vat_category: 'K' })],
    generatedAt: GENERATED_AT,
  };
}

/** Services to a taxable person outside the European Union: np I. */
export function notSubject(): KsefFa3Input {
  return {
    header: head(AMERICAN, { number: 'FV/0009/2026', amount_total: '3000.00' }),
    lines: [line('PL-S-USLUGI-SPOZA-UE', { item_name: 'Doradztwo', quantity: '1', unit_price: '3000', amount_untaxed: '3000.00' })],
    taxes: [tax('PL-S-USLUGI-SPOZA-UE', 'not_subject', '0.0000', '3000.00', '0.00', { vat_category: 'O' })],
    generatedAt: GENERATED_AT,
  };
}

/** An exempt letting of a dwelling, with the provision it is exempt under. */
export function exempt(): KsefFa3Input {
  return {
    header: head(TENANT, { number: 'FV/0007/2026', amount_total: '4000.00' }),
    lines: [line('PL-S-ZW-NAJEM', { item_name: 'Najem lokalu mieszkalnego', quantity: '1', unit_price: '4000', amount_untaxed: '4000.00' })],
    taxes: [
      tax('PL-S-ZW-NAJEM', 'exempt', '0.0000', '4000.00', '0.00', {
        vat_category: 'E',
        exemption_reason: 'art. 43 ust. 1 pkt 36 ustawy o VAT',
      }),
    ],
    generatedAt: GENERATED_AT,
  };
}

/** A credit note for two of the ten desks of `domestic()`, which the national system numbered. */
export function correction(): KsefFa3Input {
  return {
    header: head(DOMESTIC, {
      doc_type: 'sale_credit_note',
      number: 'FK/0001/2026',
      document_date: '2026-04-05',
      delivery_date: null,
      amount_total: '2460.00',
      note: 'Zwrot dwóch biurek',
    }),
    lines: [line('PL-S-23', { quantity: '2', amount_untaxed: '2000.00' })],
    taxes: [tax('PL-S-23', 'domestic', '23.0000', '2000.00', '460.00')],
    generatedAt: '2026-04-05T09:00:00+02:00',
    preceding: { number: 'FV/0001/2026', issueDate: '2026-02-15', identifier: '9876543210-20260215-0A1B2C-3D4E5F-AB' },
  };
}

/** A sale invoiced in euros, whose tax the entry posted in złoty. */
export function foreignCurrency(): KsefFa3Input {
  const input = domestic();
  return {
    ...input,
    header: { ...input.header, number: 'FV/0010/2026', currency_code: 'EUR' },
    accounting: { currency: 'PLN', rate: '0.23500000', taxes: { 'PL-S-23': '9787.23' } },
  };
}
