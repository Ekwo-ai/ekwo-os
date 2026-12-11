/**
 * A fictitious company and its fictitious customers and suppliers. Every
 * name, SIREN and VAT number here is invented for the tests, and the SIREN
 * are not keyed to pass the INSEE check.
 */

import type { ReportedDocument, ReportedPayment, ReportInput, Row } from '../src/index.js';

/** The company, the `seller_*` side of every header. */
export const COMPANY: Row = {
  seller_name: 'Atelier Exemple',
  seller_legal_name: 'Atelier Exemple SAS',
  seller_vat_number: 'FR00900000001',
  seller_registration_number: '90000000100015',
  seller_identifiers: { '0009': '90000000100015' },
  seller_country: 'FR',
};

/** A person who is not taxable. */
export const PRIVATE: Row = { buyer_name: 'Camille Martin', buyer_vat_number: null, buyer_identifiers: {}, buyer_country: 'FR' };

/** A taxable customer of another Member State. */
export const EU_CUSTOMER: Row = { buyer_name: 'Beispiel GmbH', buyer_vat_number: 'DE000000001', buyer_identifiers: {}, buyer_country: 'DE' };

/** A taxable customer outside the European Union. */
export const FOREIGN_CUSTOMER: Row = { buyer_name: 'Example Trading Limited', buyer_vat_number: 'CHE000000001', buyer_identifiers: {}, buyer_country: 'CH' };

/** A taxable customer of the company's own country. */
export const DOMESTIC_CUSTOMER: Row = {
  buyer_name: 'Client Exemple SARL',
  buyer_vat_number: 'FR00900000002',
  buyer_identifiers: { '0002': '900000002' },
  buyer_country: 'FR',
};

/** A supplier of another Member State. */
export const EU_SUPPLIER: Row = { buyer_name: 'Ejemplo Servicios SL', buyer_vat_number: 'ES00000001X', buyer_identifiers: {}, buyer_country: 'ES' };

export const goods = (amount: string, taxId = 'tax-20'): Row => ({ line_type: 'product', item_name: 'Chaise', product_kind: 'goods', tax_id: taxId, amount_untaxed: amount });
export const service = (amount: string, taxId = 'tax-20'): Row => ({ line_type: 'product', item_name: 'Réparation', product_kind: 'service', tax_id: taxId, amount_untaxed: amount });

export const tax = (fields: Partial<Record<string, unknown>> = {}): Row => ({
  tax_id: 'tax-20',
  tax_code: 'S-20',
  vat_category: 'S',
  tax_rate: '20.0000',
  base_amount: '100.00',
  tax_charged: '20.00',
  exemption_code: null,
  exemption_reason: null,
  cash_basis: false,
  ...fields,
});

export function document(fields: {
  header?: Partial<Record<string, unknown>>;
  party?: Row;
  lines?: Row[];
  taxes?: Row[];
  accounting?: ReportedDocument['accounting'];
}): ReportedDocument {
  const taxes = fields.taxes ?? [tax()];
  const untaxed = taxes.reduce((a, t) => a + Number(t['base_amount']), 0);
  const charged = taxes.reduce((a, t) => a + Number(t['tax_charged']), 0);
  return {
    header: {
      doc_type: 'sale_invoice',
      number: 'F2026-0101',
      document_date: '2026-09-03',
      currency_code: 'EUR',
      amount_untaxed: untaxed.toFixed(2),
      amount_tax: charged.toFixed(2),
      amount_total: (untaxed + charged).toFixed(2),
      ...COMPANY,
      ...(fields.party ?? PRIVATE),
      ...fields.header,
    },
    lines: fields.lines ?? [goods('100.00')],
    taxes,
    ...(fields.accounting === undefined ? {} : { accounting: fields.accounting }),
  };
}

export const PLATFORM = { id: 'PA01', name: 'Plateforme Exemple' };

export function input(fields: Partial<ReportInput> = {}): ReportInput {
  return {
    data: 'transactions',
    period: { start: '2026-09-01', end: '2026-09-10' },
    transmissionId: 'TR-20260901-20260910',
    generatedAt: '2026-09-11T08:30:00+02:00',
    platform: PLATFORM,
    documents: [],
    payments: [],
    ...fields,
  };
}

export const payment = (doc: ReportedDocument, amount: string, paidOn = '2026-09-15'): ReportedPayment => ({ document: doc, amount, paidOn });

/** The period of the payment fixtures: September 2026. */
export const PAYMENTS_PERIOD = { start: '2026-09-01', end: '2026-09-30' };
