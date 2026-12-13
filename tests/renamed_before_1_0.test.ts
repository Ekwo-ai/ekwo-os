/**
 * The names renamed before 1.0, and the former names kept for one minor
 * release (`docs/releasing.md`, "Names that change before 1.0").
 *
 * What a client of an earlier release relies on is that every former name
 * still answers what it did: a function under its former name is a wrapper
 * over the new one and answers the same rows; a table under its former name
 * is a view of the same rows, written through; a column under its former name
 * holds the value of its successor whichever of the two was written. And an
 * archive written before the rename is read under the names of today. A
 * function, a command or a field of the packages under its former name is the
 * same thing as under the new one.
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
let sale: { taxCode: string; taxId: string; accountCode: string };

beforeAll(async () => {
  db = await freshDatabase();
  fx = await newCompany(db, { country: somePack.manifest.country });
  customer = await newContact(db, fx.companyId, { country: somePack.manifest.country, vat: 'RENAMED-1' });
  sale = await plainSale(db, fx.companyId);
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

describe('a function under its former name', () => {
  it('answers the rows of the new one, the periodic tax return', async () => {
    const now = await rows(db, `select to_jsonb(r)::text as r from tax_return($1, '2026-01-01', '2026-12-31') r`, [fx.companyId]);
    const before = await rows(db, `select to_jsonb(r)::text as r from vat_return($1, '2026-01-01', '2026-12-31') r`, [fx.companyId]);
    expect(now.length).toBeGreaterThan(0);
    expect(before).toEqual(now);
  });

  it('answers the rows of the new one, the statement of account', async () => {
    const now = await rows(
      db,
      `select to_jsonb(r)::text as r from statement_of_account($1, $2, '2026-01-01', '2026-12-31') r`,
      [fx.companyId, customer],
    );
    const before = await rows(
      db,
      `select to_jsonb(r)::text as r from contact_statement($1, $2, '2026-01-01', '2026-12-31') r`,
      [fx.companyId, customer],
    );
    expect(now.length).toBeGreaterThan(1);
    expect(before).toEqual(now);
  });

  it('is a wrapper over the new one, with the same arguments, and says it is deprecated', async () => {
    const pairs = [
      ['vat_return', 'tax_return'],
      ['contact_statement', 'statement_of_account'],
      ['settle_from_statement', 'settle_from_bank_statement'],
    ];
    for (const [former, current] of pairs) {
      const found = await one<{ former_args: string; current_args: string; body: string; said: string }>(
        db,
        `select pg_get_function_arguments(f.oid) as former_args,
                pg_get_function_arguments(c.oid) as current_args,
                f.prosrc as body, obj_description(f.oid, 'pg_proc') as said
           from pg_proc f, pg_proc c
          where f.proname = $1 and c.proname = $2
            and f.pronamespace = 'ekwo'::regnamespace and c.pronamespace = 'ekwo'::regnamespace`,
        [former, current],
      );
      expect(found.former_args).toBe(found.current_args);
      expect(found.body).toContain(`${current}(`);
      expect(found.said).toMatch(/^Deprecated: the former name of /);
    }
  });

  it('is no longer called by the socle under its former name', async () => {
    const callers = await rows<{ fn: string }>(
      db,
      `select p.proname as fn from pg_proc p
        where p.pronamespace = 'ekwo'::regnamespace
          and p.proname not in ('vat_return', 'contact_statement', 'settle_from_statement')
          and regexp_replace(p.prosrc, '--[^\\n]*', '', 'g') ~ '\\m(vat_return|contact_statement|settle_from_statement)\\('`,
    );
    expect(callers).toEqual([]);
  });
});

describe('a table under its former name', () => {
  it('is a view of the same rows, read under the policies of the reader', async () => {
    for (const [former, current] of [
      ['tax_report_templates', 'tax_return_forms'],
      ['tax_report_box_templates', 'tax_return_form_boxes'],
    ]) {
      const kinds = await one<{ former: string; current: string; invoker: boolean }>(
        db,
        `select f.relkind::text as former, c.relkind::text as current,
                coalesce('security_invoker=true' = any (f.reloptions), false) as invoker
           from pg_class f, pg_class c
          where f.oid = ('ekwo.' || $1)::regclass and c.oid = ('ekwo.' || $2)::regclass`,
        [former, current],
      );
      expect(kinds).toEqual({ former: 'v', current: 'r', invoker: true });
      const counts = await one<{ former: number; current: number }>(
        db,
        `select (select count(*)::int from ekwo.${former}) as former, (select count(*)::int from ekwo.${current}) as current`,
      );
      expect(counts.former).toBe(counts.current);
      expect(counts.current).toBeGreaterThan(0);
    }
  });

  it('is written through, as a seed of an earlier release writes it', async () => {
    const form = await one<{ country: string; code: string }>(db, `select country, code from tax_return_forms limit 1`);
    await db.query(`update tax_report_templates set name = name || ' (renamed)' where country = $1 and code = $2`, [
      form.country,
      form.code,
    ]);
    const after = await one<{ name: string }>(db, `select name from tax_return_forms where country = $1 and code = $2`, [
      form.country,
      form.code,
    ]);
    expect(after.name).toMatch(/ \(renamed\)$/);
  });
});

describe('a column under its former name', () => {
  it('holds the value written under either name, on insert and on update', async () => {
    const written = await one<{ tax_number: string; vat_number: string }>(
      db,
      `select tax_number, vat_number from contacts where id = $1`,
      [customer],
    );
    expect(written).toEqual({ tax_number: 'RENAMED-1', vat_number: 'RENAMED-1' });

    await db.query(`update contacts set tax_number = 'RENAMED-2' where id = $1`, [customer]);
    expect(await one(db, `select tax_number, vat_number from contacts where id = $1`, [customer])).toEqual({
      tax_number: 'RENAMED-2',
      vat_number: 'RENAMED-2',
    });

    await db.query(`update contacts set vat_number = 'RENAMED-3' where id = $1`, [customer]);
    expect(await one(db, `select tax_number, vat_number from contacts where id = $1`, [customer])).toEqual({
      tax_number: 'RENAMED-3',
      vat_number: 'RENAMED-3',
    });

    await db.query(`update contacts set vat_number = null where id = $1`, [customer]);
    expect(await one(db, `select tax_number, vat_number from contacts where id = $1`, [customer])).toEqual({
      tax_number: null,
      vat_number: null,
    });
  });

  it('is equal to its successor on every row of every renamed column', async () => {
    const drift = await one<{ n: number }>(
      db,
      `select ((select count(*) from companies where tax_number is distinct from vat_number)
             + (select count(*) from contacts where tax_number is distinct from vat_number)
             + (select count(*) from country_defaults where tax_number_scheme is distinct from vat_scheme)
             + (select count(*) from taxes where tax_category is distinct from vat_category)
             + (select count(*) from tax_templates where tax_category is distinct from vat_category)
             + (select count(*) from document_lines
                 where tax_category is distinct from vat_category or tax_rate is distinct from vat_rate))::int as n`,
    );
    expect(drift.n).toBe(0);
    const frozen = await one<{ n: number }>(
      db,
      `select count(*)::int as n from document_lines where company_id = $1 and tax_rate is not null`,
      [fx.companyId],
    );
    expect(frozen.n).toBeGreaterThan(0);
  });

  it('carries a category written under the former name of a tax to its draft lines', async () => {
    const draft = await newDocument(db, fx.companyId, {
      docType: 'sale_invoice',
      contactId: customer,
      lines: [{ unitPrice: 10, taxCode: sale.taxCode, accountCode: sale.accountCode }],
    });
    const was = await one<{ tax_category: string | null }>(db, `select tax_category from taxes where id = $1`, [sale.taxId]);
    const other = was.tax_category === 'Z' ? 'S' : 'Z';
    await db.query(`update taxes set vat_category = $2 where id = $1`, [sale.taxId, other]);
    expect(await one(db, `select tax_category, vat_category from document_lines where document_id = $1`, [draft])).toEqual({
      tax_category: other,
      vat_category: other,
    });
    await db.query(`update taxes set tax_category = $2 where id = $1`, [sale.taxId, was.tax_category]);
  });
});

describe('an archive written before the rename', () => {
  it('is read under the column names of today, the former one kept beside it while the installation has it', async () => {
    const read = await one<{ tables: Record<string, Array<Record<string, unknown>>> }>(
      db,
      `select archive_columns_under_current_names($1::jsonb) as tables`,
      [
        JSON.stringify({
          'ekwo.contacts': [{ id: 'a', vat_number: 'OLD-1' }, { id: 'b', vat_number: null }],
          'ekwo.document_lines': [{ id: 'c', tax_category: 'S', tax_rate: 21, vat_category: 'S', vat_rate: 21 }],
          'ekwo.accounts': [{ id: 'd', code: '1' }],
        }),
      ],
    );
    expect(read.tables['ekwo.contacts']).toEqual([
      { id: 'a', vat_number: 'OLD-1', tax_number: 'OLD-1' },
      { id: 'b', vat_number: null, tax_number: null },
    ]);
    expect(read.tables['ekwo.document_lines']).toEqual([
      { id: 'c', tax_category: 'S', tax_rate: 21, vat_category: 'S', vat_rate: 21 },
    ]);
    expect(read.tables['ekwo.accounts']).toEqual([{ id: 'd', code: '1' }]);
  });

  it('is renamed by import_company() after the checksums and before the first row is written', async () => {
    const body = await one<{ src: string }>(db, `select prosrc as src from pg_proc where oid = 'ekwo.import_company(jsonb, uuid)'::regprocedure`);
    const renamed = body.src.indexOf('archive_columns_under_current_names(v_tables)');
    expect(renamed).toBeGreaterThan(body.src.indexOf('values_sha256'));
    expect(renamed).toBeLessThan(body.src.indexOf('First pass: the rows'));
  });
});

describe('a name of the packages under its former name', () => {
  it('is the same function of @ekwo-ai/core, settling from a bank statement', () => {
    expect(core.settleFromStatement).toBe(core.settleFromBankStatement);
  });

  it('is a command of the line, answered with the document of the new one', async () => {
    expect(COMMANDS).toEqual(expect.arrayContaining(['tax-return', 'vat', 'financial-statement', 'statement']));
    const schema = JSON.parse(await readFile(join(repoRoot, 'packages', 'cli', 'schema', 'output.1.json'), 'utf8')) as {
      $defs: { data: Record<string, { $ref?: string; $comment?: string }> };
    };
    for (const [former, current] of [
      ['vat', 'tax-return'],
      ['statement', 'financial-statement'],
    ] as const) {
      expect(schema.$defs.data[current]).toBeDefined();
      expect(schema.$defs.data[former]?.$ref).toBe(`#/$defs/data/${current}`);
      expect(schema.$defs.data[former]?.$comment).toMatch(/^Deprecated: the former name of /);
    }
  });
});
