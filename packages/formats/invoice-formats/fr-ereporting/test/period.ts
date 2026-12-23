/**
 * One fictitious period of the company, used by the schema test and the
 * golden files: the five cases the specification distinguishes.
 */

import type { ReportInput } from '../src/index.js';
import { EU_CUSTOMER, EU_SUPPLIER, PAYMENTS_PERIOD, document, goods, input, payment, service, tax } from './fixtures.js';

const k = tax({ vat_category: 'K', tax_rate: '0', tax_charged: '0.00', exemption_code: 'VATEX-EU-IC' });
const onReceipt = (fields: Record<string, unknown> = {}) => tax({ tax_id: 'tax-20e', cash_basis: true, ...fields });

/** A sale to a person who is not taxable, a sale to a customer of another Member State, a purchase from a supplier of another Member State, and a credit note. */
export const TRANSACTIONS: ReportInput = input({
  documents: [
    document({ header: { number: 'F2026-0101', document_date: '2026-09-02' }, lines: [goods('80.00'), service('20.00')] }),
    document({ header: { number: 'F2026-0102', document_date: '2026-09-02' }, lines: [goods('40.00')], taxes: [tax({ base_amount: '40.00', tax_charged: '8.00' })] }),
    document({
      header: { number: 'AV2026-0003', doc_type: 'sale_credit_note', document_date: '2026-09-04' },
      lines: [goods('10.00')],
      taxes: [tax({ base_amount: '10.00', tax_charged: '2.00' })],
    }),
    document({ party: EU_CUSTOMER, header: { number: 'F2026-0103', document_date: '2026-09-05', due_date: '2026-10-05' }, taxes: [k] }),
    document({
      party: EU_CUSTOMER,
      header: { number: 'AV2026-0004', doc_type: 'sale_credit_note', document_date: '2026-09-08', rectified_number: 'F2026-0103', rectified_date: '2026-09-05' },
      lines: [goods('25.00')],
      taxes: [tax({ vat_category: 'K', tax_rate: '0', tax_charged: '0.00', exemption_code: 'VATEX-EU-IC', base_amount: '25.00' })],
    }),
    document({
      party: EU_SUPPLIER,
      header: { doc_type: 'purchase_invoice', number: 'ACH2026-0042', supplier_reference: 'FV-2026-77', document_date: '2026-09-07' },
      lines: [service('300.00')],
      taxes: [tax({ vat_category: 'AE', tax_rate: '20', base_amount: '300.00', tax_charged: '0.00', exemption_code: 'VATEX-EU-AE' })],
    }),
  ],
});

/** A payment received on a service from a customer of another Member State, and two from persons who are not taxable. */
export const PAYMENTS: ReportInput = input({
  data: 'payments',
  period: PAYMENTS_PERIOD,
  transmissionId: 'PA-20260901-20260930',
  generatedAt: '2026-10-05T10:00:00+02:00',
  payments: [
    payment(document({ party: EU_CUSTOMER, header: { number: 'F2026-0110' }, lines: [service('500.00', 'tax-20e')], taxes: [onReceipt({ base_amount: '500.00', tax_charged: '100.00' })] }), '600.00', '2026-09-20'),
    payment(document({ header: { number: 'F2026-0111' }, lines: [service('100.00', 'tax-20e')], taxes: [onReceipt()] }), '120.00', '2026-09-12'),
    payment(document({ header: { number: 'F2026-0112' }, lines: [service('50.00', 'tax-20e')], taxes: [onReceipt({ base_amount: '50.00', tax_charged: '10.00' })] }), '30.00', '2026-09-12'),
  ],
});
