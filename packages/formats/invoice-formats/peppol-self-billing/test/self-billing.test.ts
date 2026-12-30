import { describe, expect, it } from 'vitest';
import { SelfBillingError, generateSelfBilling } from '../src/index.js';
import { CASES } from './fixtures/cases.js';

const { input, options } = CASES[0] as (typeof CASES)[number];
const party = (file: string, element: string): string =>
  new RegExp(`<cac:${element}>[\\s\\S]*?</cac:${element}>`).exec(file)?.[0] ?? '';

describe('who is who', () => {
  const { file, filename } = generateSelfBilling(input, options);

  it('writes the contact of the purchase as the supplier, and nothing of the company beside it', () => {
    const supplier = party(file, 'AccountingSupplierParty');
    for (const its of ['Example Producer SRL', 'BE0999999823', 'Quai Imaginaire 3', '+32 4 000 00 00']) expect(supplier).toContain(its);
    for (const other of ['Demo Community', '0999999922', 'ASBL', 'Rue Inventée']) expect(supplier).not.toContain(other);
  });

  it('writes the company as the customer, by its legal name', () => {
    const customer = party(file, 'AccountingCustomerParty');
    for (const its of ['Demo Community ASBL', 'BE0999999922', 'Rue Inventée 1']) expect(customer).toContain(its);
    expect(customer).not.toContain('Example Producer');
  });

  it('writes the type of a self-billed document, and a name that says so', () => {
    expect(file).toContain('<cbc:InvoiceTypeCode>389</cbc:InvoiceTypeCode>');
    expect(filename).toBe('self-billed-invoice-SB-2027-0001.xml');
    const credit = generateSelfBilling({ ...input, header: { ...input.header, doc_type: 'purchase_credit_note' } }, options);
    expect(credit.file).toContain('<cbc:CreditNoteTypeCode>261</cbc:CreditNoteTypeCode>');
  });
});

describe('the account it is paid into', () => {
  it('is the one given, never the one of the header', () => {
    const paid = generateSelfBilling(input, options).file;
    expect(paid).toContain('<cbc:ID>BE68539007547034</cbc:ID>');
    expect(paid).not.toContain('BE0000000000000');

    const header = { ...input.header, payee_account_scheme: 'iban', payee_account_identifier: 'BE00 0000 0000 0000' };
    const unpaid = generateSelfBilling({ ...input, header }, { ...options, supplierAccount: undefined });
    expect(unpaid.file).not.toContain('PayeeFinancialAccount');
    expect(unpaid.violations.map((each) => each.code)).toEqual(['BR-61']);
  });
});

describe('what is refused', () => {
  it.each(['sale_invoice', 'sale_credit_note', 'purchase_order', 'constructor'])('a %s', (docType) => {
    expect(() => generateSelfBilling({ ...input, header: { ...input.header, doc_type: docType } })).toThrow(SelfBillingError);
  });

  it('a purchase that was never numbered', () => {
    expect(() => generateSelfBilling({ ...input, header: { ...input.header, number: null } })).toThrow(/never issued/);
  });
});
