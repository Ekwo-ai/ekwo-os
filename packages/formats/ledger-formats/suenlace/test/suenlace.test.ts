import { describe, expect, it } from 'vitest';
import {
  RECORD_LENGTH,
  SUENLACE_FILE_NAME,
  SuenlaceError,
  formatSuenlaceAmount,
  formatSuenlaceRate,
  suenlaceText,
  writeSuenlace,
  type SuenlaceInvoice,
  type SuenlaceLine,
} from '../src/index.js';

/** Positions as the publisher's document numbers them: from 1, both ends included. */
function field(record: string, from: number, to: number): string {
  return record.slice(from - 1, to);
}

function records(content: string): string[] {
  expect(content.endsWith('\r\n')).toBe(true);
  return content.slice(0, -2).split('\r\n');
}

const sale: SuenlaceLine[] = [
  { entry: 'VE-1', date: '2026-02-01', account: '43000001', accountName: 'Cliente Ejemplo SL', document: 'F2026-0001', description: 'Factura F2026-0001', debit: '1210.00', credit: '0.00' },
  { entry: 'VE-1', date: '2026-02-01', account: '70000000', accountName: 'Ventas', document: 'F2026-0001', description: 'Factura F2026-0001', debit: '0.00', credit: '1000.00' },
  { entry: 'VE-1', date: '2026-02-01', account: '47700000', accountName: 'IVA repercutido', document: 'F2026-0001', description: 'Factura F2026-0001', debit: '0.00', credit: '210.00' },
];

describe('writeSuenlace', () => {
  it('writes records of 254 characters, each closed by CR LF, under the name the application reads', () => {
    const file = writeSuenlace(sale, { companyCode: 1, currency: 'EUR' });
    expect(file.fileName).toBe(SUENLACE_FILE_NAME);
    expect(file.violations).toEqual([]);
    const lines = records(file.content);
    expect(lines).toHaveLength(3);
    for (const record of lines) expect(record).toHaveLength(RECORD_LENGTH);
    expect(Buffer.byteLength(file.content, 'latin1')).toBe(3 * 256);
  });

  it('lays every field of a record 0 at the position the document gives it', () => {
    const [first] = records(writeSuenlace(sale, { companyCode: 1, currency: 'EUR' }).content);
    const r = first as string;
    expect(field(r, 1, 1)).toBe('4');
    expect(field(r, 2, 6)).toBe('00001');
    expect(field(r, 7, 14)).toBe('20260201');
    expect(field(r, 15, 15)).toBe('0');
    expect(field(r, 16, 27)).toBe('43000001    ');
    expect(field(r, 28, 57)).toBe('Cliente Ejemplo SL'.padEnd(30));
    expect(field(r, 58, 58)).toBe('D');
    expect(field(r, 59, 68)).toBe('F2026-0001');
    expect(field(r, 69, 69)).toBe('I');
    expect(field(r, 70, 99)).toBe('Factura F2026-0001'.padEnd(30));
    expect(field(r, 100, 113)).toBe('+0000001210.00');
    expect(field(r, 114, 251).trim()).toBe('');
    expect(field(r, 252, 252)).toBe(' ');
    expect(field(r, 253, 253)).toBe('E');
    expect(field(r, 254, 254)).toBe('N');
  });

  it('opens an entry with I, continues it with M and closes it with U, the side in D or H', () => {
    const lines = records(writeSuenlace(sale, { companyCode: 1, currency: 'EUR' }).content);
    expect(lines.map((r) => field(r, 69, 69))).toEqual(['I', 'M', 'U']);
    expect(lines.map((r) => field(r, 58, 58))).toEqual(['D', 'H', 'H']);
    expect(lines.map((r) => field(r, 100, 113))).toEqual(['+0000001210.00', '+0000001000.00', '+0000000210.00']);
  });

  it('writes the accounts first, as records C', () => {
    const file = writeSuenlace(sale, {
      companyCode: '42',
      currency: 'EUR',
      accounts: [{ code: '43000001', name: 'Cliente Ejemplo SL', taxNumber: 'B00000000', email: 'cuentas@example.com' }],
    });
    const [account, entry] = records(file.content) as [string, string];
    expect(field(account, 2, 6)).toBe('00042');
    expect(field(account, 7, 14)).toBe('20260201');
    expect(field(account, 15, 15)).toBe('C');
    expect(field(account, 16, 27)).toBe('43000001    ');
    expect(field(account, 28, 57)).toBe('Cliente Ejemplo SL'.padEnd(30));
    expect(field(account, 58, 58)).toBe('N');
    expect(field(account, 59, 72)).toBe('+0000000000.00');
    expect(field(account, 73, 73)).toBe(' ');
    expect(field(account, 78, 91)).toBe('B00000000     ');
    expect(field(account, 206, 235)).toBe('cuentas@example.com'.padEnd(30));
    expect(field(account, 253, 254)).toBe('EN');
    expect(field(entry, 15, 15)).toBe('0');
  });

  it('completes a short code with zeros to the digits of the receiving chart, and says when two codes meet', () => {
    const file = writeSuenlace(
      [
        { entry: '1', date: '2026-03-31', account: '572', accountName: 'Banco', debit: '5.00', credit: '0' },
        { entry: '1', date: '2026-03-31', account: '5720', accountName: 'Banco', debit: '0', credit: '5.00' },
      ],
      { companyCode: 1, currency: 'EUR', accountDigits: 8 },
    );
    const lines = records(file.content);
    expect(lines.map((r) => field(r, 16, 27))).toEqual(['57200000    ', '57200000    ']);
    expect(file.violations.map((v) => v.rule)).toEqual(['account_collision']);
  });

  it('reports an account the application would refuse', () => {
    const file = writeSuenlace(
      [
        { entry: '1', date: '2026-03-31', account: '4000', accountName: 'Proveedor', debit: '5.00', credit: '0' },
        { entry: '1', date: '2026-03-31', account: 'BANK-1', accountName: 'Banco', debit: '0', credit: '5.00' },
      ],
      { companyCode: 1, currency: 'EUR' },
    );
    expect(file.violations.map((v) => [v.line, v.rule])).toEqual([
      [0, 'account_digits'],
      [1, 'account_digits'],
    ]);
  });

  it('reports an entry that does not balance, has one line, or comes back later', () => {
    const file = writeSuenlace(
      [
        { entry: 'A', date: '2026-01-05', account: '62900000', accountName: 'Gastos', debit: '10.00', credit: '0' },
        { entry: 'A', date: '2026-01-05', account: '57200000', accountName: 'Banco', debit: '0', credit: '9.99' },
        { entry: 'B', date: '2026-01-06', account: '57200000', accountName: 'Banco', debit: '1.00', credit: '0' },
        { entry: 'A', date: '2026-01-07', account: '57200000', accountName: 'Banco', debit: '0', credit: '0.01' },
      ],
      { companyCode: 1, currency: 'EUR' },
    );
    expect(file.violations.map((v) => [v.line, v.rule])).toEqual([
      [0, 'entry_unbalanced'],
      [2, 'entry_single_line'],
      [2, 'entry_unbalanced'],
      [3, 'entry_split'],
      [3, 'entry_single_line'],
      [3, 'entry_unbalanced'],
    ]);
    expect(file.violations[0]?.message).toContain('+0000000000.01');
  });

  it('writes a line on both sides as its net, and says so', () => {
    const file = writeSuenlace(
      [
        { entry: '1', date: '2026-01-05', account: '62900000', accountName: 'Gastos', debit: '10.00', credit: '4.00' },
        { entry: '1', date: '2026-01-05', account: '57200000', accountName: 'Banco', debit: '0', credit: '6.00' },
      ],
      { companyCode: 1, currency: 'EUR' },
    );
    const [first] = records(file.content) as [string];
    expect(field(first, 58, 58)).toBe('D');
    expect(field(first, 100, 113)).toBe('+0000000006.00');
    expect(file.violations.map((v) => v.rule)).toEqual(['both_sides']);
  });

  it('keeps the sign of a negative amount, and rounds a fraction of a cent with a violation', () => {
    const file = writeSuenlace(
      [
        { entry: '1', date: '2026-01-05', account: '62900000', accountName: 'Gastos', debit: '-2.505', credit: '0' },
        { entry: '1', date: '2026-01-05', account: '57200000', accountName: 'Banco', debit: '0', credit: -2.51 },
      ],
      { companyCode: 1, currency: 'EUR' },
    );
    const lines = records(file.content);
    expect(lines.map((r) => field(r, 100, 113))).toEqual(['-0000000002.51', '-0000000002.51']);
    expect(file.violations.map((v) => v.rule)).toEqual(['amount_scale']);
  });

  it('writes text in ASCII, accents taken off', () => {
    expect(suenlaceText('Compañía Ñandú, señal €', 23)).toBe('Compania Nandu, senal  ');
    expect(suenlaceText('a'.repeat(40), 30)).toBe('a'.repeat(30));
    expect(suenlaceText(null, 3)).toBe('   ');
  });

  it('refuses what cannot be written', () => {
    expect(() => writeSuenlace(sale, { companyCode: 0, currency: 'EUR' })).toThrow(SuenlaceError);
    expect(() => writeSuenlace(sale, { companyCode: 100000, currency: 'EUR' })).toThrow(SuenlaceError);
    expect(() => writeSuenlace(sale, { companyCode: 1, currency: 'USD' })).toThrow(/euros/);
    expect(() => writeSuenlace(sale, { companyCode: 1, currency: 'EUR', accountDigits: 5 })).toThrow(SuenlaceError);
    expect(() =>
      writeSuenlace([{ ...sale[0]!, date: '01/02/2026' }], { companyCode: 1, currency: 'EUR' }),
    ).toThrow(/invalid date/);
    expect(() =>
      writeSuenlace([{ ...sale[0]!, debit: '1,00' }], { companyCode: 1, currency: 'EUR' }),
    ).toThrow(/invalid amount/);
    expect(() => formatSuenlaceAmount(10n ** 12n)).toThrow(/too large/);
  });

  it('writes the largest amount the field holds', () => {
    expect(formatSuenlaceAmount(10n ** 12n - 1n)).toBe('+9999999999.99');
    expect(formatSuenlaceAmount(-5n)).toBe('-0000000000.05');
  });

  it('writes an empty file for no line and no account', () => {
    expect(writeSuenlace([], { companyCode: 1, currency: 'EUR' })).toEqual({
      fileName: SUENLACE_FILE_NAME,
      content: '',
      violations: [],
    });
  });
});

const invoice: SuenlaceInvoice = {
  date: '2026-02-01',
  kind: 'sale',
  account: '43000001',
  accountName: 'Cliente Ejemplo SL',
  document: 'F2026-0001',
  description: 'Factura F2026-0001',
  total: '1720.00',
  lines: [
    { account: '70000000', accountName: 'Ventas', subtype: '01', base: '1000.00', vatRate: '21', vat: '210.00', vatAccount: '47700000' },
    { account: '70500000', accountName: 'Servicios', subtype: '01', base: '500.00', vatRate: 10, vat: '50.00', withholdingRate: '8', withholding: '40.00' },
  ],
};

describe('writeSuenlace, invoices with VAT', () => {
  it('lays the head of an invoice, a record 1, at the positions the document gives it', () => {
    const file = writeSuenlace([], { companyCode: 7, currency: 'EUR', invoices: [invoice] });
    expect(file.violations).toEqual([]);
    const lines = records(file.content);
    expect(lines).toHaveLength(3);
    for (const record of lines) expect(record).toHaveLength(RECORD_LENGTH);
    const r = lines[0] as string;
    expect(field(r, 1, 6)).toBe('400007');
    expect(field(r, 7, 14)).toBe('20260201');
    expect(field(r, 15, 15)).toBe('1');
    expect(field(r, 16, 27)).toBe('43000001    ');
    expect(field(r, 28, 57)).toBe('Cliente Ejemplo SL'.padEnd(30));
    expect(field(r, 58, 58)).toBe('1');
    expect(field(r, 59, 68)).toBe('F2026-0001');
    expect(field(r, 69, 69)).toBe('I');
    expect(field(r, 70, 99)).toBe('Factura F2026-0001'.padEnd(30));
    expect(field(r, 100, 113)).toBe('+0000001720.00');
    expect(field(r, 114, 252).trim()).toBe('');
    expect(field(r, 253, 254)).toBe('EN');
  });

  it('lays every line of the invoice as a record 9, the last one closing the entry', () => {
    const [, first, last] = records(writeSuenlace([], { companyCode: 7, currency: 'EUR', invoices: [invoice] }).content) as [string, string, string];
    expect(field(first, 15, 15)).toBe('9');
    expect(field(first, 16, 27)).toBe('70000000    ');
    expect(field(first, 28, 57)).toBe('Ventas'.padEnd(30));
    expect(field(first, 58, 58)).toBe('C');
    expect(field(first, 59, 68)).toBe('F2026-0001');
    expect(field(first, 69, 69)).toBe('M');
    expect(field(first, 70, 99)).toBe('Factura F2026-0001'.padEnd(30));
    expect(field(first, 100, 101)).toBe('01');
    expect(field(first, 102, 115)).toBe('+0000001000.00');
    expect(field(first, 116, 120)).toBe('21.00');
    expect(field(first, 121, 134)).toBe('+0000000210.00');
    expect(field(first, 135, 139)).toBe('00.00');
    expect(field(first, 140, 153)).toBe('+0000000000.00');
    expect(field(first, 154, 158)).toBe('00.00');
    expect(field(first, 159, 172)).toBe('+0000000000.00');
    expect(field(first, 173, 174)).toBe('  ');
    expect(field(first, 175, 175)).toBe('S');
    expect(field(first, 176, 191).trim()).toBe('');
    expect(field(first, 192, 203)).toBe('47700000    ');
    expect(field(first, 204, 252).trim()).toBe('');
    expect(field(first, 253, 254)).toBe('EN');

    expect(field(last, 69, 69)).toBe('U');
    expect(field(last, 116, 120)).toBe('10.00');
    expect(field(last, 154, 158)).toBe('08.00');
    expect(field(last, 159, 172)).toBe('+0000000040.00');
  });

  it('writes the other party, the dates and the form when they are given', () => {
    const file = writeSuenlace([], {
      companyCode: 1,
      currency: 'EUR',
      invoices: [
        {
          ...invoice,
          kind: 'purchase',
          account: '41000000',
          accountName: 'Proveedores varios',
          total: '121.00',
          taxNumber: 'B00000000',
          partyName: 'Proveedor Ejemplo SL',
          postalCode: '28001',
          operationDate: '2026-01-28',
          invoiceDate: '2026-01-30',
          lines: [{ account: '62900000', accountName: 'Otros servicios', subtype: '01', base: '100', vatRate: '21', vat: '21', form: '01', cashBasis: true }],
        },
      ],
    });
    expect(file.violations).toEqual([]);
    const [r, line] = records(file.content) as [string, string];
    expect(field(r, 58, 58)).toBe('2');
    expect(field(r, 176, 189)).toBe('B00000000     ');
    expect(field(r, 190, 229)).toBe('Proveedor Ejemplo SL'.padEnd(40));
    expect(field(r, 230, 234)).toBe('28001');
    expect(field(r, 237, 244)).toBe('20260128');
    expect(field(r, 245, 252)).toBe('20260130');
    expect(field(line, 173, 174)).toBe('01');
    expect(field(line, 177, 177)).toBe('S');
  });

  it('writes a corrective invoice as a record 2, the corrected invoice in its record 4', () => {
    const file = writeSuenlace([], {
      companyCode: 1,
      currency: 'EUR',
      invoices: [
        {
          ...invoice,
          document: 'R2026-0001',
          total: '121.00',
          corrects: { document: 'F2026-0001', date: '2026-02-01' },
          lines: [{ account: '70000000', accountName: 'Ventas', subtype: '01', base: '100.00', vatRate: '21', vat: '21.00' }],
        },
      ],
    });
    expect(file.violations).toEqual([]);
    const [r, , extension] = records(file.content) as [string, string, string];
    expect(field(r, 15, 15)).toBe('2');
    expect(field(r, 237, 244)).toBe('20260201');
    expect(extension).toHaveLength(RECORD_LENGTH);
    expect(field(extension, 1, 15)).toBe('400001202602014');
    expect(field(extension, 16, 58).trim()).toBe('');
    expect(field(extension, 59, 66)).toBe('20260201');
    expect(field(extension, 67, 76)).toBe('F2026-0001');
    expect(field(extension, 77, 253).trim()).toBe('');
    expect(field(extension, 254, 254)).toBe('N');
  });

  it('turns the side of an allowance, and counts it against the total', () => {
    const file = writeSuenlace([], {
      companyCode: 1,
      currency: 'EUR',
      invoices: [
        {
          ...invoice,
          total: '90.00',
          lines: [
            { account: '70000000', accountName: 'Ventas', subtype: '02', base: '100.00' },
            { account: '70600000', accountName: 'Descuentos', subtype: '02', base: '10.00', side: 'allowance' },
          ],
        },
      ],
    });
    expect(file.violations).toEqual([]);
    expect(records(file.content).slice(1).map((r) => field(r, 58, 58))).toEqual(['C', 'A']);
  });

  it('reports an invoice that does not add up, has no line, a sub-type of another kind, or a tax said not subject', () => {
    const file = writeSuenlace([], {
      companyCode: 1,
      currency: 'EUR',
      invoices: [
        { ...invoice, total: '1719.99' },
        { ...invoice, lines: [] },
        {
          ...invoice,
          kind: 'purchase',
          total: '121.00',
          lines: [{ account: '60000000', accountName: 'Compras', subtype: '05', base: '100', vat: '21', subjectToVat: false }],
        },
      ],
    });
    expect(file.violations.map((v) => [v.invoice, v.rule])).toEqual([
      [0, 'invoice_unbalanced'],
      [1, 'invoice_no_lines'],
      [2, 'invoice_subtype'],
      [2, 'subject_to_vat'],
    ]);
    expect(file.violations[0]?.message).toContain('+0000001720.00');
  });

  it('keeps the last ten characters of a longer number, and says when two invoices of a kind come out the same', () => {
    const file = writeSuenlace([], {
      companyCode: 1,
      currency: 'EUR',
      invoices: [
        { ...invoice, document: 'INV/2026/0001' },
        { ...invoice, document: 'CRN/2026/0001', corrects: { document: 'INV/2026/0001', date: '2026-01-15' } },
        { ...invoice, kind: 'purchase', document: 'INV/2026/0001' },
      ],
    });
    const lines = records(file.content);
    expect(lines.filter((r) => field(r, 15, 15) !== '4').map((r) => field(r, 59, 68))).toEqual(Array(9).fill('/2026/0001'));
    expect(field(lines.find((r) => field(r, 15, 15) === '4') as string, 67, 76)).toBe('/2026/0001');
    // A purchase of the same number is in another book.
    expect(file.violations.map((v) => [v.invoice, v.rule])).toEqual([[1, 'invoice_number_collision']]);
    expect(file.violations[0]?.message).toBe('invoices INV/2026/0001 and CRN/2026/0001 are both written /2026/0001');
  });

  it('writes the invoices after the entries, and dates the accounts by the first invoice when there is no line', () => {
    const both = records(writeSuenlace(sale, { companyCode: 1, currency: 'EUR', invoices: [invoice] }).content);
    expect(both.map((r) => field(r, 15, 15))).toEqual(['0', '0', '0', '1', '9', '9']);
    const accounts = writeSuenlace([], {
      companyCode: 1,
      currency: 'EUR',
      accounts: [{ code: '43000001', name: 'Cliente Ejemplo SL' }],
      invoices: [invoice],
    });
    expect(accounts.violations).toEqual([]);
    expect(field(records(accounts.content)[0] as string, 7, 15)).toBe('20260201C');
  });

  it('writes a rate on five characters, and refuses one the field cannot hold', () => {
    expect(formatSuenlaceRate('5.2')).toBe('05.20');
    expect(formatSuenlaceRate(0.5)).toBe('00.50');
    expect(formatSuenlaceRate(null)).toBe('00.00');
    expect(() => formatSuenlaceRate('100')).toThrow(SuenlaceError);
    expect(() => formatSuenlaceRate('-1')).toThrow(SuenlaceError);
    expect(() => formatSuenlaceRate('5.255')).toThrow(SuenlaceError);
    expect(() =>
      writeSuenlace([], { companyCode: 1, currency: 'EUR', invoices: [{ ...invoice, lines: [{ ...invoice.lines[0]!, form: '1' }] }] }),
    ).toThrow(/form is two digits/);
  });
});
