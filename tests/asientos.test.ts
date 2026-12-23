import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FecQueryRow } from '@ekwo-ai/ledger-formats/fec';
import { generateAsientos, type Backend, type AsientosExport } from '../packages/core/src/index.js';
import { asUser, freshDatabase, rows } from './helpers/db.js';
import { DEMO_OWNER, demoCompanyId, newCompany, newContact, newDocument } from './helpers/factory.js';
import { backendFor } from './mcp/helpers.js';

// The fields are numbered as the publisher's manual numbers them, from 1.

const YEAR = { from: '2026-01-01', to: '2026-12-31' };

const linesOf = (exported: AsientosExport): string[][] =>
  exported.file.split('\r\n').slice(0, -1).map((line) => line.split('|'));
const cents = (value: string | number): bigint => BigInt(Number(value).toFixed(2).replace('.', ''));

describe('the asientos file from the books of the demo company', () => {
  let db: PGlite;
  let backend: Backend;
  let companyId: string;
  let queried: FecQueryRow[];
  let exported: AsientosExport;

  beforeAll(async () => {
    db = await freshDatabase();
    companyId = await demoCompanyId(db);
    backend = backendFor(db, DEMO_OWNER);
    queried = await rows<FecQueryRow>(db, `select * from fec_lines($1, $2, $3)`, [companyId, YEAR.from, YEAR.to]);
    exported = await generateAsientos(backend, { company_id: companyId, ...YEAR, account_digits: 8 });
  });

  afterAll(async () => {
    await db.close();
  });

  it('writes every line of the period in seventeen fields of plain ASCII', () => {
    expect(queried.length).toBeGreaterThan(0);
    expect(exported).toMatchObject({ period: YEAR, lines: queried.length, violations: [] });
    expect(exported.file).toMatch(/^[\x20-\x7e\r\n]*$/);
    const lines = linesOf(exported);
    expect(lines).toHaveLength(queried.length);
    for (const fields of lines) {
      expect(fields).toHaveLength(17);
      expect(fields[1]).toMatch(/^\d{2}\/\d{2}\/26$/);
      expect(fields[2]).toMatch(/^\d{8}$/);
      expect((fields[3] as string).length).toBeLessThanOrEqual(50);
      expect(fields[4]).toMatch(/^[DH]$/);
      expect(fields[5]).toMatch(/^\d+\.\d{2}$/);
    }
  });

  it('carries the year to the cent, and balances every entry under its own number', () => {
    const lines = linesOf(exported);
    const side = (s: string) => lines.filter((f) => f[4] === s).reduce((sum, f) => sum + cents(f[5] as string), 0n);
    expect(side('D')).toBe(queried.reduce((sum, r) => sum + cents(r.debit), 0n));
    expect(side('H')).toBe(queried.reduce((sum, r) => sum + cents(r.credit), 0n));
    const balances = new Map<string, bigint>();
    for (const f of lines) {
      const amount = cents(f[5] as string);
      balances.set(f[0] as string, (balances.get(f[0] as string) ?? 0n) + (f[4] === 'D' ? amount : -amount));
    }
    expect(balances.size).toBe(new Set(queried.map((r) => r.ecriture_num)).size);
    expect([...balances.values()].every((b) => b === 0n)).toBe(true);
  });

  it('names the accounts whose length the application would refuse, and refuses a length no account has', async () => {
    const short = await generateAsientos(backend, { company_id: companyId, ...YEAR, account_digits: 2 });
    expect(new Set(short.violations.map((v) => v.rule))).toContain('account_digits');
    await expect(generateAsientos(backend, { company_id: companyId, ...YEAR, account_digits: 13 })).rejects.toThrow(/^asientos_refused: account_digits/);
  });
});

describe('the asientos file of a Spanish company, invoice by invoice', () => {
  let db: PGlite;
  let exported: AsientosExport;
  let bare: AsientosExport;
  let lines: string[][];

  beforeAll(async () => {
    db = await freshDatabase();
    const fx = await newCompany(db, { country: 'ES', name: 'Ejemplo SL' });
    const customer = await newContact(db, fx.companyId, { country: 'ES', name: 'Cliente Ejemplo SL' });
    const supplier = await newContact(db, fx.companyId, { type: 'supplier', country: 'ES', name: 'Proveedor Ejemplo SA' });
    const document = (docType: string, contactId: string, date: string, items: [number, string, string][]) =>
      newDocument(db, fx.companyId, {
        docType: docType as 'sale_invoice',
        contactId,
        date,
        lines: items.map(([unitPrice, taxCode, accountCode]) => ({ unitPrice, taxCode, accountCode })),
      });
    const ids = [
      await document('sale_invoice', customer, '2026-03-02', [[100, 'ES-S-21', '700'], [33.33, 'ES-S-21', '705'], [50, 'ES-S-10', '705']]),
      await document('purchase_invoice', supplier, '2026-03-04', [[80, 'ES-P-21', '629']]),
      await document('sale_invoice', customer, '2026-03-05', [[10, 'ES-S-21', '705'], [50, 'ES-S-EXE', '705']]),
      await document('purchase_invoice', supplier, '2026-03-06', [[200, 'ES-P-ISP-21', '629']]),
      await document('purchase_invoice', supplier, '2026-03-07', [[100, 'ES-P-21-VEH', '629']]),
      await document('sale_credit_note', customer, '2026-03-10', [[100, 'ES-S-21', '700']]),
    ];
    await asUser(db, fx.ownerId, async () => {
      // The separator of the file, and letters ASCII does not hold.
      await db.query(`update documents set supplier_reference = 'Ñ|77' where id = $1`, [ids[1]]);
      await db.query(`update documents set reversed_document_id = $2 where id = $1`, [ids[5], ids[0]]);
      for (const id of ids) await db.query(`select post_document($1)`, [id]);
    });
    const backend = backendFor(db, fx.ownerId);
    exported = await generateAsientos(backend, { company_id: fx.companyId, ...YEAR, account_digits: 8 });
    bare = await generateAsientos(backend, { company_id: fx.companyId, ...YEAR });
    lines = linesOf(exported);
  });

  afterAll(async () => {
    await db.close();
  });

  it('puts the number and the base of each rate on its VAT line, and nowhere else', () => {
    expect(exported).toMatchObject({ currency: 'EUR', invoices: 2, violations: [] });
    const carried = lines.filter((f) => f[9] !== '' || f[10] !== '').map((f) => [f[1], f[2], f[4], f[5], f[9], f[10]]);
    // The order of the lines of one entry is the ledger's.
    carried.sort((a, b) => Number(b[5]) - Number(a[5]));
    expect(carried).toEqual([
      ['02/03/26', '47700000', 'H', '28.00', expect.stringMatching(/2026/), '133.33'],
      ['04/03/26', '47200000', 'D', '16.80', 'N 77', '80.00'],
      ['02/03/26', '47700000', 'H', '5.00', expect.stringMatching(/2026/), '50.00'],
    ]);
  });

  it('keeps as its entry every invoice the format cannot carry beyond doubt, and says why', () => {
    expect(exported.invoices_as_entries.map((k) => k.reason).sort()).toEqual([
      expect.stringMatching(/^ES-P-21-VEH has a share/),
      expect.stringMatching(/^ES-P-ISP-21 \(domestic_reverse_charge\)/),
      expect.stringMatching(/^ES-S-EXE \(exempt\)/),
      expect.stringMatching(/credit note/),
    ]);
    // Their entries are in the file all the same.
    expect(new Set(lines.map((f) => f[0])).size).toBe(6);
  });

  it('holds every account to one length when none is given', () => {
    // The chart of the country has accounts of three digits and of four.
    expect(bare.violations.length).toBeGreaterThan(0);
    expect(new Set(bare.violations.map((v) => v.rule))).toEqual(new Set(['account_digits']));
  });
});
