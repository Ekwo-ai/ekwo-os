/**
 * The MCP tool `owed_on_documents`: what the unpaid invoices of a company are
 * still owed, per side and currency, read by `owed_on_documents()` as the
 * person asking. The rule itself — which documents count, what is overdue —
 * is held in `tests/overview_readings.test.ts`; this file holds the tool to
 * the function's answer, to its refusal and to the schema that has it.
 */

import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SCHEMA_FEATURES } from '../../packages/core/src/index.js';
import { readTools } from '../../packages/mcp/src/index.js';
import { freshDatabase, one } from '../helpers/db.js';
import { newCompany, newContact, newDocument, newUser } from '../helpers/factory.js';
import { packsWhere } from '../helpers/packs.js';
import type { Pack } from '../../packages/cli/src/index.js';
import { backendFor } from './helpers.js';

/** The first line of a golden sale invoice that names a tax and an account. */
function saleLineOf(pack: Pack): { tax: string; account: string } | null {
  for (const document of pack.golden?.documents ?? []) {
    if (document.type !== 'sale_invoice') continue;
    for (const line of document.lines) {
      if (line.tax && line.account) return { tax: line.tax, account: line.account };
    }
  }
  return null;
}

const pack = packsWhere('whose golden books a sale invoice', (p) => saleLineOf(p) !== null)[0]!;
const ON = '2026-09-14';

let db: PGlite;
let companyId: string;
let ownerId: string;
let strangerId: string;
let total: string;

interface Answer {
  on: string;
  owed: { side: string; currency_code: string; invoices: number; owed: string; overdue: string }[];
  note: string;
}

beforeAll(async () => {
  db = await freshDatabase();
  strangerId = await newUser(db);
  const company = await newCompany(db, { country: pack.manifest.country, chart: pack.golden?.chart ?? null });
  companyId = company.companyId;
  ownerId = company.ownerId;
  const customer = await newContact(db, companyId, { name: 'Customer', country: pack.manifest.country });
  const line = saleLineOf(pack)!;
  // One invoice past its due date, one not yet due: both still owed in full.
  for (const [date, due] of [
    ['2026-08-01', '2026-09-01'],
    ['2026-09-10', '2026-10-10'],
  ] as const) {
    const id = await newDocument(db, companyId, {
      docType: 'sale_invoice',
      contactId: customer,
      date,
      dueDate: due,
      lines: [{ unitPrice: 1_000, taxCode: line.tax, accountCode: line.account }],
    });
    await db.query(`select post_document($1)`, [id]);
  }
  total = (
    await one<{ total: string }>(
      db,
      `select sum(amount_total)::text as total from documents where company_id = $1 and doc_type = 'sale_invoice'`,
      [companyId],
    )
  ).total;
}, 120_000);

afterAll(async () => {
  await db.close();
});

describe('owed_on_documents', () => {
  it('answers what customers owe on their invoices, and the part past its due date', async () => {
    const answer = (await readTools.owedOnDocuments(backendFor(db, ownerId), { company_id: companyId, on: ON })) as Answer;
    expect(answer.on).toBe(ON);
    expect(answer.owed).toHaveLength(1);
    const [sale] = answer.owed;
    expect(sale!.side).toBe('sale');
    expect(sale!.invoices).toBe(2);
    expect(Number(sale!.owed)).toBe(Number(total));
    expect(Number(sale!.overdue)).toBeGreaterThan(0);
    expect(Number(sale!.overdue)).toBeLessThan(Number(sale!.owed));
    expect(answer.note).toContain('financial_analysis');
  });

  it('reads today when no day is given', async () => {
    const answer = (await readTools.owedOnDocuments(backendFor(db, ownerId), { company_id: companyId })) as Answer;
    expect(answer.on).toBe(new Date().toISOString().slice(0, 10));
  });

  it('refuses by name whoever may not read the documents', async () => {
    await expect(
      readTools.owedOnDocuments(backendFor(db, strangerId), { company_id: companyId, on: ON }),
    ).rejects.toThrow(/not_allowed|unknown_company/);
  });

  it('is refused by name on a schema older than the one that brought it', async () => {
    const definition = (
      await one<{ definition: string }>(
        db,
        `select pg_get_functiondef('ekwo.ekwo_schema_version()'::regprocedure) as definition`,
      )
    ).definition;
    await db.query(
      `create or replace function ekwo.ekwo_schema_version() returns text language sql immutable as $$ select '0.31.0'::text $$`,
    );
    try {
      await expect(
        readTools.owedOnDocuments(backendFor(db, ownerId), { company_id: companyId, on: ON }),
      ).rejects.toThrow(new RegExp(`schema_too_old_for: owed_on_documents\\(\\) needs schema ${SCHEMA_FEATURES.owed_on_documents.since.replace(/\./g, '\\.')}`));
    } finally {
      await db.query(definition);
    }
  });
});
