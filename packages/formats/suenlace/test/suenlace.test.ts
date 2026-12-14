import { describe, expect, it } from 'vitest';
import {
  RECORD_LENGTH,
  SUENLACE_FILE_NAME,
  SuenlaceError,
  formatSuenlaceAmount,
  suenlaceText,
  writeSuenlace,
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
