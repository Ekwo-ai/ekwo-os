import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RECORD_LENGTH, writeSuenlace, type SuenlaceLine } from '@ekwo-ai/suenlace';
import type { FecQueryRow } from '@ekwo-ai/fec';
import { freshDatabase, one, rows } from './helpers/db.js';
import { demoCompanyId } from './helpers/factory.js';

// The format itself is tested where it lives, in `packages/formats/suenlace`.
// What is tested here is the join: a year of books, as `fec_lines()` returns
// it, becomes a file every entry of which the receiving application can read.

/** A `fec_lines()` row as a line of the file: the account, its name, the entry. */
function toLine(row: FecQueryRow): SuenlaceLine {
  return {
    entry: row.ecriture_num,
    date: row.ecriture_date,
    account: row.compte_num,
    accountName: row.compte_lib,
    document: row.piece_ref,
    description: row.ecriture_lib,
    debit: row.debit,
    credit: row.credit,
  };
}

describe('SUENLACE.DAT from the books of the demo company', () => {
  let db: PGlite;
  let companyId: string;
  let queried: FecQueryRow[];
  let currency: string;

  beforeAll(async () => {
    db = await freshDatabase();
    companyId = await demoCompanyId(db);
    queried = await rows<FecQueryRow>(db, `select * from fec_lines($1, '2026-01-01', '2026-12-31')`, [companyId]);
    ({ currency } = await one<{ currency: string }>(db, `select currency_code as currency from companies where id = $1`, [companyId]));
  });

  afterAll(async () => {
    await db.close();
  });

  it('writes one record per line, each entry opened by I and closed by U, with nothing to report', () => {
    expect(queried.length).toBeGreaterThan(0);
    const file = writeSuenlace(queried.map(toLine), { companyCode: 1, currency, accountDigits: 8 });
    expect(file.violations).toEqual([]);

    const records = file.content.slice(0, -2).split('\r\n');
    expect(records).toHaveLength(queried.length);
    expect(records.every((r) => r.length === RECORD_LENGTH && r[14] === '0')).toBe(true);

    const marks = records.map((r) => r[68]).join('');
    // Every entry is I, any number of M, then U.
    expect(marks).toMatch(/^(IM*U)+$/);
    expect(marks.split('I').length - 1).toBe(new Set(queried.map((r) => r.ecriture_num)).size);
  });

  it('carries the year to the cent, debit and credit alike', () => {
    const file = writeSuenlace(queried.map(toLine), { companyCode: 1, currency, accountDigits: 8 });
    const cents = (side: 'D' | 'H') =>
      file.content
        .slice(0, -2)
        .split('\r\n')
        .filter((r) => r[57] === side)
        .reduce((sum, r) => sum + BigInt(r.slice(99, 113).replace('.', '')), 0n);
    const total = (column: 'debit' | 'credit') =>
      queried.reduce((sum, r) => sum + BigInt(Number(r[column]).toFixed(2).replace('.', '')), 0n);
    expect(cents('D')).toBe(total('debit'));
    expect(cents('H')).toBe(total('credit'));
  });
});
