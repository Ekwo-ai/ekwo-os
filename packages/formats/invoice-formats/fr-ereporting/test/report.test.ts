import { describe, expect, it } from 'vitest';
import { FR_EREPORTING, SPECIFICATION, spread } from '../src/index.js';
import {
  DOMESTIC_CUSTOMER,
  EU_CUSTOMER,
  EU_SUPPLIER,
  FOREIGN_CUSTOMER,
  PAYMENTS_PERIOD,
  document,
  goods,
  input,
  payment,
  service,
  tax,
} from './fixtures.js';

const report = FR_EREPORTING.report;

/** The text of the first element `name` in `xml`, or null. */
const first = (xml: string, name: string): string | null => new RegExp(`<${name}(?: [^>]*)?>([^<]*)</${name}>`).exec(xml)?.[1] ?? null;
const all = (xml: string, name: string): string[] => [...xml.matchAll(new RegExp(`<${name}(?: [^>]*)?>([^<]*)</${name}>`, 'g'))].map((m) => m[1] as string);

describe('the format', () => {
  it('is registered under the name the pack declares, and says what it follows', () => {
    expect(FR_EREPORTING.format).toBe('fr-ereporting');
    expect(FR_EREPORTING.brick).toBe('@ekwo-ai/invoice-formats/fr-ereporting');
    expect(SPECIFICATION).toMatch(/v3\.2 \(2026-04-30\).*Annexe 6 v1\.10, Annexe 7 v1\.9/);
  });

  it('writes no file for a period with nothing to report', () => {
    expect(report(input())).toEqual({ files: [], skipped: [] });
  });
});

describe('transaction data', () => {
  it('totals a sale to a person who is not taxable by day, currency and category (flow 10.3)', () => {
    const { files, skipped } = report(
      input({
        documents: [
          document({ header: { number: 'F-1' } }),
          document({ header: { number: 'F-2' }, lines: [goods('50.00')], taxes: [tax({ base_amount: '50.00', tax_charged: '10.00' })] }),
          document({ header: { number: 'F-3' }, lines: [service('30.00')], taxes: [tax({ base_amount: '30.00', tax_charged: '6.00' })] }),
        ],
      }),
    );
    expect(skipped).toEqual([]);
    expect(files).toHaveLength(1);
    const [file] = files;
    expect(file).toMatchObject({ data: 'transactions', role: 'SE', invoices: 0, totals: 2, violations: [] });
    expect(all(file!.content, 'CategoryCode')).toEqual(['TLB1', 'TPS1']);
    expect(all(file!.content, 'TaxExclusiveAmount')).toEqual(['150.00', '30.00']);
    expect(all(file!.content, 'TransactionsCount')).toEqual(['2', '1']);
    expect(file!.content).not.toMatch(/<Invoice>/);
  });

  it('spreads a tax over the goods and the services it covers', () => {
    const { files } = report(input({ documents: [document({ lines: [goods('60.00'), service('40.00')] })] }));
    expect(all(files[0]!.content, 'CategoryCode')).toEqual(['TLB1', 'TPS1']);
    expect(all(files[0]!.content, 'TaxTotal')).toEqual(['12.00', '12.00', '8.00', '8.00']);
  });

  it('reports an operation outside the scope of French VAT as TNT1, and a margin scheme where the pack says so', () => {
    const { files } = report(
      input({
        documents: [
          document({ header: { number: 'F-O' }, taxes: [tax({ vat_category: 'O', tax_rate: '0', tax_charged: '0.00' })] }),
          document({ header: { number: 'F-M' }, taxes: [tax({ ereporting_category: 'TMA1' })] }),
        ],
      }),
    );
    expect(all(files[0]!.content, 'CategoryCode')).toEqual(['TMA1', 'TNT1']);
    expect(files[0]!.violations).toEqual([]);
  });

  it('counts a credit note to a person who is not taxable against its day', () => {
    const { files } = report(
      input({
        documents: [
          document({ header: { number: 'F-1' } }),
          document({ header: { number: 'AV-1', doc_type: 'sale_credit_note' }, lines: [goods('40.00')], taxes: [tax({ base_amount: '40.00', tax_charged: '8.00' })] }),
        ],
      }),
    );
    expect(first(files[0]!.content, 'TaxExclusiveAmount')).toBe('60.00');
    expect(first(files[0]!.content, 'TaxTotal')).toBe('12.00');
    expect(files[0]!.violations).toEqual([]);
  });

  it('reports a sale to a taxable customer of another Member State invoice by invoice (flow 10.1)', () => {
    const { files } = report(
      input({ documents: [document({ party: EU_CUSTOMER, taxes: [tax({ vat_category: 'K', tax_rate: '0', tax_charged: '0.00', exemption_code: 'VATEX-EU-IC' })] })] }),
    );
    const xml = files[0]!.content;
    expect(files[0]).toMatchObject({ role: 'SE', invoices: 1, totals: 0, violations: [] });
    expect(first(xml, 'ID')).toBe('F2026-0101');
    expect(first(xml, 'TypeCode')).toBe('IN');
    expect(all(xml, 'TypeCode')).toEqual(['IN', '380']);
    expect(xml).toContain('<CompanyId schemeId="0223">DE000000001</CompanyId>');
    expect(xml).toContain('<CompanyId schemeId="0002">900000001</CompanyId>');
    expect(xml).toContain('<TypeID>urn.cpro.gouv.fr:1p0:ereporting</TypeID>');
    expect(xml).toContain('<TaxAmount CurrencyCode="EUR">0.00</TaxAmount>');
  });

  it('identifies a customer outside the European Union by its country and the start of its name (scheme 0227)', () => {
    const { files } = report(input({ documents: [document({ party: FOREIGN_CUSTOMER, taxes: [tax({ vat_category: 'G', tax_rate: '0', tax_charged: '0.00', exemption_code: 'VATEX-EU-G' })] })] }));
    expect(files[0]!.content).toContain('<CompanyId schemeId="0227">CHExample Trading </CompanyId>');
    expect(files[0]!.violations).toEqual([]);
  });

  it('reports a credit note to a customer of another Member State with the invoice it credits', () => {
    const { files } = report(
      input({
        documents: [
          document({
            party: EU_CUSTOMER,
            header: { doc_type: 'sale_credit_note', number: 'AV-7', rectified_number: 'F2026-0090', rectified_date: '2026-08-20' },
            taxes: [tax({ vat_category: 'K', tax_rate: '0', tax_charged: '0.00', exemption_code: 'VATEX-EU-IC' })],
          }),
        ],
      }),
    );
    const xml = files[0]!.content;
    expect(all(xml, 'TypeCode')).toEqual(['IN', '381']);
    expect(xml).toMatch(/<ReferencedDocument>\s*<ID>F2026-0090<\/ID>\s*<IssueDate>20260820<\/IssueDate>/);
    expect(files[0]!.violations).toEqual([]);
  });

  it('reports a purchase from a supplier of another Member State in a file of its own, the company as buyer', () => {
    const { files } = report(
      input({
        documents: [
          document({}),
          document({
            party: EU_SUPPLIER,
            header: { doc_type: 'purchase_invoice', number: 'ACH-12', supplier_reference: 'FV-2026-77' },
            lines: [service('100.00')],
            taxes: [tax({ vat_category: 'AE', exemption_code: 'VATEX-EU-AE', tax_charged: '0.00', tax_rate: '0' })],
          }),
        ],
      }),
    );
    expect(files.map((f) => f.role)).toEqual(['SE', 'BY']);
    const xml = files[1]!.content;
    expect(first(xml, 'Id')).toBe('TR-20260901-20260910-BY');
    expect(first(xml, 'ID')).toBe('FV-2026-77');
    expect(xml).toMatch(/<Seller>\s*<CompanyId schemeId="0223">ES00000001X<\/CompanyId>/);
    expect(xml).toMatch(/<Buyer>\s*<CompanyId schemeId="0002">900000001<\/CompanyId>/);
    expect(files[1]!.violations).toEqual([]);
  });

  it('leaves out a sale between two taxable persons of the same country, and says why', () => {
    const { files, skipped } = report(input({ documents: [document({ party: DOMESTIC_CUSTOMER, header: { number: 'F-B2B' } })] }));
    expect(files).toEqual([]);
    expect(skipped).toEqual([{ document: 'F-B2B', reason: expect.stringMatching(/electronic invoice \(flow 1\)/) }]);
  });

  it('writes the tax of an invoice in another currency in euros, as the entry posted it', () => {
    const { files } = report(
      input({
        documents: [
          document({
            party: FOREIGN_CUSTOMER,
            header: { currency_code: 'USD' },
            taxes: [tax({ vat_category: 'S', tax_charged: '20.00' })],
            accounting: { currency: 'EUR', rate: '0.9', taxes: { 'S-20': '18.00' } },
          }),
        ],
      }),
    );
    expect(first(files[0]!.content, 'CurrencyCode')).toBe('USD');
    expect(files[0]!.content).toContain('<TaxAmount CurrencyCode="EUR">18.00</TaxAmount>');
    expect(files[0]!.violations).toEqual([]);
  });

  it('marks a corrective transmission RE', () => {
    const { files } = report(input({ kind: 'corrective', documents: [document({})] }));
    expect(all(files[0]!.content, 'TypeCode')).toEqual(['RE']);
  });
});

describe('payment data', () => {
  const onReceipt = (fields: Record<string, unknown> = {}) => tax({ tax_id: 'tax-20e', cash_basis: true, ...fields });

  it('reports a payment received on a service to a customer of another Member State per invoice (flow 10.2)', () => {
    const invoice = document({ party: EU_CUSTOMER, header: { number: 'F-S1' }, lines: [service('100.00', 'tax-20e')], taxes: [onReceipt()] });
    const { files } = report(input({ data: 'payments', period: PAYMENTS_PERIOD, transmissionId: 'PA-202609', generatedAt: '2026-10-05T10:00:00+02:00', payments: [payment(invoice, '60.00')] }));
    const xml = files[0]!.content;
    expect(files[0]).toMatchObject({ data: 'payments', role: 'SE', invoices: 1, totals: 0, violations: [] });
    expect(xml).toMatch(/<PaymentsReport>/);
    expect(xml).not.toMatch(/<TransactionsReport>/);
    expect(first(xml, 'InvoiceID')).toBe('F-S1');
    expect(first(xml, 'Amount')).toBe('60.00');
    expect(first(xml, 'TaxPercent')).toBe('20');
  });

  it('totals the payments received from persons who are not taxable by day (flow 10.4), and reports only the taxes due on receipt', () => {
    const mixed = document({
      header: { number: 'F-S2' },
      lines: [service('100.00', 'tax-20e'), goods('100.00', 'tax-10')],
      taxes: [onReceipt(), tax({ tax_id: 'tax-10', tax_code: 'S-10', tax_rate: '10', base_amount: '100.00', tax_charged: '10.00' })],
    });
    const other = document({ header: { number: 'F-S3' }, lines: [service('50.00', 'tax-20e')], taxes: [onReceipt({ base_amount: '50.00', tax_charged: '10.00' })] });
    const { files } = report(
      input({
        data: 'payments',
        period: PAYMENTS_PERIOD,
        transmissionId: 'PA-202609',
        generatedAt: '2026-10-05T10:00:00+02:00',
        payments: [payment(mixed, '230.00'), payment(other, '60.00')],
      }),
    );
    const xml = files[0]!.content;
    expect(files[0]).toMatchObject({ invoices: 0, totals: 1, violations: [] });
    // 230.00 over 120.00 at 20 % and 110.00 at 10 %: the 20 % share, 120.00, and the other invoice's 60.00.
    expect(all(xml, 'TaxPercent')).toEqual(['20']);
    expect(first(xml, 'Amount')).toBe('180.00');
  });

  it('leaves out a payment on a tax due on invoicing, and a payment to a supplier', () => {
    const onInvoicing = document({ header: { number: 'F-G1' } });
    const purchase = document({ party: EU_SUPPLIER, header: { doc_type: 'purchase_invoice', number: 'ACH-1', supplier_reference: 'X-1' }, taxes: [onReceipt()] });
    const { files, skipped } = report(input({ data: 'payments', period: PAYMENTS_PERIOD, generatedAt: '2026-10-05T10:00:00+02:00', payments: [payment(onInvoicing, '120.00'), payment(purchase, '120.00')] }));
    expect(files).toEqual([]);
    expect(skipped.map((s) => s.document)).toEqual(['X-1', 'F-G1']);
  });
});

describe('spreading an amount', () => {
  it('gives every cent to somebody', () => {
    expect(spread(10000n, [1n, 1n, 1n])).toEqual([3334n, 3333n, 3333n]);
    expect(spread(-100n, [3n, 1n])).toEqual([-75n, -25n]);
    expect(spread(5n, [0n, 0n])).toEqual([0n, 0n]);
  });
});
