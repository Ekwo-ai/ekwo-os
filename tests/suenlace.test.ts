import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RECORD_LENGTH, SUENLACE_CURRENCY } from '@ekwo-ai/ledger-formats/suenlace';
import type { FecQueryRow } from '@ekwo-ai/ledger-formats/fec';
import { generateSuenlace, type Backend, type SuenlaceExport } from '../packages/core/src/index.js';
import { asUser, freshDatabase, rows } from './helpers/db.js';
import { DEMO_OWNER, demoCompanyId, newCompany, newContact, newDocument } from './helpers/factory.js';
import { packWhere } from './helpers/packs.js';
import { backendFor } from './mcp/helpers.js';

// The format itself is tested where it lives, in `packages/formats/ledger-formats/suenlace`.
// What is tested here is the join: a year of books, as `fec_lines()` returns
// it, becomes through `generateSuenlace()` a file every entry of which the
// receiving application can read.

const YEAR = { from: '2026-01-01', to: '2026-12-31' };

describe('SUENLACE.DAT from the books of the demo company', () => {
  let db: PGlite;
  let backend: Backend;
  let companyId: string;
  let queried: FecQueryRow[];
  let exported: SuenlaceExport;

  beforeAll(async () => {
    db = await freshDatabase();
    companyId = await demoCompanyId(db);
    backend = backendFor(db, DEMO_OWNER);
    queried = await rows<FecQueryRow>(db, `select * from fec_lines($1, $2, $3)`, [companyId, YEAR.from, YEAR.to]);
    exported = await generateSuenlace(backend, { company_id: companyId, ...YEAR, company_code: 1, account_digits: 8 });
  });

  afterAll(async () => {
    await db.close();
  });

  it('writes every posted invoice with its VAT, and every other entry as records 0', () => {
    expect(queried.length).toBeGreaterThan(0);
    expect(exported).toMatchObject({ period: YEAR, lines: queried.length, filename: 'SUENLACE.DAT' });
    // The demo numbers its invoices and its credit notes in two series, which
    // the ten characters of the file can no longer tell apart: said, not hidden.
    expect(exported.violations.map((v) => v.rule)).toEqual(['invoice_number_collision']);
    expect(exported.invoices).toBeGreaterThan(0);
    // An invoice the file cannot carry without guessing stays an entry, and says why.
    for (const kept of exported.invoices_as_entries) expect(kept.reason).not.toBe('');

    const records = exported.file.slice(0, -2).split('\r\n');
    expect(records.every((r) => r.length === RECORD_LENGTH)).toBe(true);
    // The company there, on five digits, on every record.
    expect(records.every((r) => r.slice(1, 6) === '00001')).toBe(true);

    const plain = records.filter((r) => r[14] === '0');
    const marks = plain.map((r) => r[68]).join('');
    // Every entry is I, any number of M, then U.
    expect(marks).toMatch(/^(IM*U)+$/);
    // Then each invoice: its head, its lines, the invoice a credit note corrects.
    const invoices = records.slice(plain.length).map((r) => r[14]).join('');
    expect(invoices).toMatch(/^((19+)|(29+4))+$/);
    expect(invoices.replace(/[^12]/g, '')).toHaveLength(exported.invoices);
  });

  it('carries the year to the cent, entries and invoices alike', async () => {
    const records = exported.file.slice(0, -2).split('\r\n');
    const cents = (value: string) => BigInt(value.replace('.', ''));
    const asInvoices = new Set(
      (
        await rows<{ number: string }>(
          db,
          `select e.number from entries e join documents d on d.entry_id = e.id
            where e.company_id = $1 and d.state = 'posted'
              and d.doc_type in ('sale_invoice', 'sale_credit_note', 'purchase_invoice', 'purchase_credit_note')`,
          [companyId],
        )
      ).map((r) => r.number),
    );
    const kept = new Set(exported.invoices_as_entries.map((k) => k.entry));
    const rest = queried.filter((r) => !asInvoices.has(r.ecriture_num) || kept.has(r.ecriture_num));
    const side = (s: 'D' | 'H') =>
      records.filter((r) => r[14] === '0' && r[57] === s).reduce((sum, r) => sum + cents(r.slice(99, 113)), 0n);
    const total = (column: 'debit' | 'credit') =>
      rest.reduce((sum, r) => sum + BigInt(Number(r[column]).toFixed(2).replace('.', '')), 0n);
    expect(side('D')).toBe(total('debit'));
    expect(side('H')).toBe(total('credit'));

    // The head of each invoice carries what the document owes, to the cent.
    const heads = records.filter((r) => r[14] === '1' || r[14] === '2').reduce((sum, r) => sum + cents(r.slice(99, 113)), 0n);
    const owed = await rows<{ total: string }>(
      db,
      `select coalesce(sum(d.amount_total), 0)::text as total from documents d join entries e on e.id = d.entry_id
        where d.company_id = $1 and d.state = 'posted' and e.entry_date between $2 and $3
          and d.doc_type in ('sale_invoice', 'sale_credit_note', 'purchase_invoice', 'purchase_credit_note')
          and e.number <> all($4::text[])`,
      [companyId, YEAR.from, YEAR.to, [...kept]],
    );
    expect(heads).toBe(BigInt(Number(owed[0]?.total).toFixed(2).replace('.', '')));
  });

  it('refuses by name a value the file cannot hold', async () => {
    await expect(generateSuenlace(backend, { company_id: companyId, ...YEAR, company_code: 0 })).rejects.toThrow(/^suenlace_refused: companyCode/);
  });

  it('refuses by name a company that keeps its books in another currency', async () => {
    const other = packWhere('a pack in another currency than the file', (p) => p.manifest.defaults.currency !== SUENLACE_CURRENCY);
    const fx = await newCompany(db, { country: other.manifest.country, name: 'Elsewhere Ltd' });
    await expect(
      generateSuenlace(backendFor(db, fx.ownerId), { company_id: fx.companyId, ...YEAR, company_code: 1 }),
    ).rejects.toThrow(/^suenlace_currency: /);
  });
});

describe('SUENLACE.DAT of a Spanish company, invoice by invoice', () => {
  let db: PGlite;
  let exported: SuenlaceExport;
  let records: string[];

  /** Positions as the publisher's document numbers them: from 1, both ends included. */
  const field = (record: string, from: number, to: number) => record.slice(from - 1, to);
  const byType = (type: string) => records.filter((r) => r[14] === type);

  beforeAll(async () => {
    db = await freshDatabase();
    const fx = await newCompany(db, { country: 'ES', name: 'Ejemplo SL' });
    const customer = await newContact(db, fx.companyId, { country: 'ES', vat: 'ESB00000000', name: 'Cliente Ejemplo SL' });
    const supplier = await newContact(db, fx.companyId, { type: 'supplier', country: 'ES', name: 'Proveedor Ejemplo SA' });
    const abroad = await newContact(db, fx.companyId, { country: 'FR', name: 'Client Exemple SAS' });
    const invoice = await newDocument(db, fx.companyId, {
      docType: 'sale_invoice',
      contactId: customer,
      date: '2026-03-02',
      lines: [
        { unitPrice: 100, taxCode: 'ES-S-21', accountCode: '700' },
        { unitPrice: 33.33, taxCode: 'ES-S-21', accountCode: '705' },
        { unitPrice: 50, taxCode: 'ES-S-EXE', accountCode: '705' },
      ],
    });
    const notSubject = await newDocument(db, fx.companyId, {
      docType: 'sale_invoice',
      contactId: abroad,
      date: '2026-03-03',
      lines: [{ unitPrice: 200, taxCode: 'ES-S-NS', accountCode: '705' }],
    });
    const bill = await newDocument(db, fx.companyId, {
      docType: 'purchase_invoice',
      contactId: supplier,
      date: '2026-03-04',
      lines: [{ unitPrice: 80, taxCode: 'ES-P-21', accountCode: '629' }],
    });
    const credit = await newDocument(db, fx.companyId, {
      docType: 'sale_credit_note',
      contactId: customer,
      date: '2026-03-10',
      lines: [{ unitPrice: 100, taxCode: 'ES-S-21', accountCode: '700' }],
    });
    await asUser(db, fx.ownerId, async () => {
      await db.query(`update documents set supplier_reference = 'P-77' where id = $1`, [bill]);
      for (const id of [invoice, notSubject, bill]) await db.query(`select post_document($1)`, [id]);
      await db.query(`update documents set reversed_document_id = $2 where id = $1`, [credit, invoice]);
      await db.query(`select post_document($1)`, [credit]);
    });
    exported = await generateSuenlace(backendFor(db, fx.ownerId), { company_id: fx.companyId, ...YEAR, company_code: 7, account_digits: 8 });
    records = exported.file.slice(0, -2).split('\r\n');
  });

  afterAll(async () => {
    await db.close();
  });

  it('writes the invoices, the purchase and the credit note with their VAT, and nothing to report', () => {
    expect(exported.violations).toEqual([]);
    expect(exported.invoices).toBe(3);
    expect(records.map((r) => r[14]).join('')).toBe('00' + '1999' + '19' + '294');
  });

  it('keeps the invoice it cannot write beyond doubt as its entry, and says why', () => {
    expect(exported.invoices_as_entries).toEqual([
      { document: expect.stringMatching(/2026/), entry: expect.stringMatching(/2026/), reason: expect.stringContaining('ES-S-NS (not_subject)') },
    ]);
    expect(byType('0').map((r) => [field(r, 58, 58), field(r, 100, 113)])).toEqual([
      ['H', '+0000000200.00'],
      ['D', '+0000000200.00'],
    ]);
  });

  it('gives each line its sub-type, and spreads the tax of one rate over its accounts to the cent', () => {
    const [sale] = byType('1');
    expect(field(sale as string, 58, 58)).toBe('1');
    expect(field(sale as string, 100, 113)).toBe('+0000000211.33');
    // One account holds every customer: the record names the party.
    expect(field(sale as string, 176, 189)).toBe('ESB00000000   ');
    expect(field(sale as string, 190, 229).trim()).toBe('Cliente Ejemplo SL');
    const lines = byType('9').slice(0, 3).map((r) => [field(r, 16, 27).trim(), field(r, 100, 101), field(r, 102, 115), field(r, 116, 120), field(r, 121, 134)]);
    expect(lines).toEqual([
      ['70000000', '01', '+0000000100.00', '21.00', '+0000000021.00'],
      ['70500000', '01', '+0000000033.33', '21.00', '+0000000007.00'],
      ['70500000', '02', '+0000000050.00', '00.00', '+0000000000.00'],
    ]);
  });

  it("writes a purchase under the supplier's number, and a credit note as a record 2 naming its invoice", () => {
    const purchase = byType('1')[1] as string;
    expect([field(purchase, 58, 58), field(purchase, 59, 68), field(purchase, 100, 113)]).toEqual(['2', 'P-77      ', '+0000000096.80']);
    const credit = byType('2')[0] as string;
    expect([field(credit, 58, 58), field(credit, 100, 113), field(credit, 237, 244)]).toEqual(['1', '+0000000121.00', '20260302']);
    const corrected = byType('4')[0] as string;
    expect(field(corrected, 59, 66)).toBe('20260302');
    expect(field(corrected, 67, 76).trim()).toBe(field(byType('1')[0] as string, 59, 68).trim());
  });
});
