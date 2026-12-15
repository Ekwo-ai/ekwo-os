import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RECORD_LENGTH, SUENLACE_CURRENCY } from '@ekwo-ai/suenlace';
import type { FecQueryRow } from '@ekwo-ai/fec';
import { generateSuenlace, type Backend, type SuenlaceExport } from '../packages/core/src/index.js';
import { freshDatabase, rows } from './helpers/db.js';
import { DEMO_OWNER, demoCompanyId, newCompany } from './helpers/factory.js';
import { packWhere } from './helpers/packs.js';
import { backendFor } from './mcp/helpers.js';

// The format itself is tested where it lives, in `packages/formats/suenlace`.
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

  it('writes one record per line, each entry opened by I and closed by U, with nothing to report', () => {
    expect(queried.length).toBeGreaterThan(0);
    expect(exported).toMatchObject({ period: YEAR, lines: queried.length, violations: [], filename: 'SUENLACE.DAT' });

    const records = exported.file.slice(0, -2).split('\r\n');
    expect(records).toHaveLength(queried.length);
    expect(records.every((r) => r.length === RECORD_LENGTH && r[14] === '0')).toBe(true);
    // The company there, on five digits, on every record.
    expect(records.every((r) => r.slice(1, 6) === '00001')).toBe(true);

    const marks = records.map((r) => r[68]).join('');
    // Every entry is I, any number of M, then U.
    expect(marks).toMatch(/^(IM*U)+$/);
    expect(marks.split('I').length - 1).toBe(new Set(queried.map((r) => r.ecriture_num)).size);
  });

  it('carries the year to the cent, debit and credit alike', () => {
    const cents = (side: 'D' | 'H') =>
      exported.file
        .slice(0, -2)
        .split('\r\n')
        .filter((r) => r[57] === side)
        .reduce((sum, r) => sum + BigInt(r.slice(99, 113).replace('.', '')), 0n);
    const total = (column: 'debit' | 'credit') =>
      queried.reduce((sum, r) => sum + BigInt(Number(r[column]).toFixed(2).replace('.', '')), 0n);
    expect(cents('D')).toBe(total('debit'));
    expect(cents('H')).toBe(total('credit'));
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
