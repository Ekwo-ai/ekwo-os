/**
 * The names renamed before 1.0 (`docs/releasing.md`, "Names that change
 * before 1.0"): they arrived in 0.37.0 beside the former ones, and 0.38.0
 * removed the former ones (`20261213140000_the_former_names_are_removed`),
 * with the legacy fields of the periodic return.
 *
 * What holds from here: every new name answers, no former name is left in
 * the schema to be called or read by mistake, and an archive written while a
 * former column existed is still taken in, under the names of today.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COMMANDS } from '../packages/cli/src/cli.js';
import * as core from '../packages/core/src/index.js';
import { freshDatabase, one, repoRoot, rows } from './helpers/db.js';
import { newCompany, newContact, newDocument, type Fixture } from './helpers/factory.js';
import { plainSale } from './helpers/integrity.js';
import { somePack } from './helpers/packs.js';

let db: PGlite;
let fx: Fixture;
let customer: string;

beforeAll(async () => {
  db = await freshDatabase();
  fx = await newCompany(db, { country: somePack.manifest.country });
  customer = await newContact(db, fx.companyId, { country: somePack.manifest.country, vat: 'RENAMED-1' });
  const sale = await plainSale(db, fx.companyId);
  const document = await newDocument(db, fx.companyId, {
    docType: 'sale_invoice',
    contactId: customer,
    lines: [{ unitPrice: 100, taxCode: sale.taxCode, accountCode: sale.accountCode }],
  });
  await db.query(`select post_document($1)`, [document]);
});

afterAll(async () => {
  await db.close();
});

describe('the names of today', () => {
  it('answer: the tax return, the statement of account, the forms and the renamed columns', async () => {
    expect((await rows(db, `select * from tax_return($1, '2026-01-01', '2026-12-31')`, [fx.companyId])).length).toBeGreaterThan(0);
    expect(
      (await rows(db, `select * from statement_of_account($1, $2, '2026-01-01', '2026-12-31')`, [fx.companyId, customer])).length,
    ).toBeGreaterThan(1);
    expect((await one<{ n: number }>(db, `select count(*)::int as n from tax_return_forms`)).n).toBeGreaterThan(0);
    expect((await one<{ n: number }>(db, `select count(*)::int as n from tax_return_form_boxes`)).n).toBeGreaterThan(0);
    expect(await one(db, `select tax_number from contacts where id = $1`, [customer])).toEqual({ tax_number: 'RENAMED-1' });
    const frozen = await one<{ n: number }>(
      db,
      `select count(*)::int as n from document_lines where company_id = $1 and tax_category is not null and tax_rate is not null`,
      [fx.companyId],
    );
    expect(frozen.n).toBeGreaterThan(0);
  });
});

describe('the former names', () => {
  it('are gone from the schema: functions, views, columns and what kept them in step', async () => {
    const functions = await rows<{ name: string }>(
      db,
      `select p.proname as name from pg_proc p
        where p.pronamespace = 'ekwo'::regnamespace
          and p.proname in ('vat_return', 'contact_statement', 'settle_from_statement', 'keep_former_names_in_step',
                            'companies_vat_period_is_a_filing_period', 'company_filing_periods_mirror')`,
    );
    expect(functions).toEqual([]);
    const relations = await rows<{ name: string }>(
      db,
      `select c.relname as name from pg_class c
        where c.relnamespace = 'ekwo'::regnamespace and c.relname in ('tax_report_templates', 'tax_report_box_templates')`,
    );
    expect(relations).toEqual([]);
    const columns = await rows<{ name: string }>(
      db,
      `select c.table_name || '.' || c.column_name as name
         from information_schema.columns c
         join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
        where c.table_schema = 'ekwo' and t.table_type = 'BASE TABLE'
          and (c.column_name in ('vat_number', 'vat_scheme', 'vat_period', 'vat_period_default')
               or (c.column_name in ('vat_category', 'vat_rate') and c.table_name in ('taxes', 'tax_templates', 'document_lines')))`,
    );
    expect(columns).toEqual([]);
    const triggers = await rows<{ name: string }>(
      db,
      `select tgname as name from pg_trigger where not tgisinternal and tgname ~ '(former_names_in_step|vat_period)'`,
    );
    expect(triggers).toEqual([]);
  });

  it('are no longer named by a function of the socle', async () => {
    const callers = await rows<{ fn: string }>(
      db,
      `select p.proname as fn from pg_proc p
        where p.pronamespace = 'ekwo'::regnamespace
          and regexp_replace(p.prosrc, '--[^\\n]*', '', 'g')
              ~ '\\m(vat_return|contact_statement|settle_from_statement)\\(|\\mtax_report_(box_)?templates\\M|\\.vat_period\\M'`,
    );
    expect(callers).toEqual([]);
  });
});

describe('an archive written while a former column existed', () => {
  it('is read under the column names of today, the former ones left out', async () => {
    const read = await one<{ tables: Record<string, Array<Record<string, unknown>>> }>(
      db,
      `select archive_columns_under_current_names($1::jsonb) as tables`,
      [
        JSON.stringify({
          // Before 0.37.0: the former names alone.
          'ekwo.contacts': [{ id: 'a', vat_number: 'OLD-1' }, { id: 'b', vat_number: null }],
          // 0.37.0: both names, in step.
          'ekwo.document_lines': [{ id: 'c', tax_category: 'S', tax_rate: 21, vat_category: 'S', vat_rate: 21 }],
          // The legacy cadence, which company_filing_periods of the same archive holds.
          'ekwo.companies': [{ id: 'd', tax_number: 'N-1', vat_number: 'N-1', vat_period: 'month' }],
          'ekwo.accounts': [{ id: 'e', code: '1' }],
        }),
      ],
    );
    expect(read.tables['ekwo.contacts']).toEqual([
      { id: 'a', tax_number: 'OLD-1' },
      { id: 'b', tax_number: null },
    ]);
    expect(read.tables['ekwo.document_lines']).toEqual([{ id: 'c', tax_category: 'S', tax_rate: 21 }]);
    expect(read.tables['ekwo.companies']).toEqual([{ id: 'd', tax_number: 'N-1' }]);
    expect(read.tables['ekwo.accounts']).toEqual([{ id: 'e', code: '1' }]);
  });
});

describe('a former name of the packages', () => {
  it('is gone from @ekwo-ai/core, settling from a bank statement', () => {
    expect(core.settleFromBankStatement).toBeTypeOf('function');
    expect(core).not.toHaveProperty('settleFromStatement');
  });

  it('is gone from the commands of the line and from the shapes of their answers', async () => {
    expect(COMMANDS).toEqual(expect.arrayContaining(['tax-return', 'financial-statement']));
    expect(COMMANDS).not.toEqual(expect.arrayContaining(['vat']));
    expect(COMMANDS).not.toEqual(expect.arrayContaining(['statement']));
    const schema = JSON.parse(await readFile(join(repoRoot, 'packages', 'cli', 'schema', 'output.1.json'), 'utf8')) as {
      $defs: { data: Record<string, unknown> };
    };
    expect(Object.keys(schema.$defs.data)).toEqual(expect.arrayContaining(['tax-return', 'financial-statement']));
    expect(Object.keys(schema.$defs.data)).not.toEqual(expect.arrayContaining(['vat']));
    expect(Object.keys(schema.$defs.data)).not.toEqual(expect.arrayContaining(['statement']));
  });
});
