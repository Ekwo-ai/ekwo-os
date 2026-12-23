/**
 * The examples of `EkwoClient` the READMEs publish, run as they are written.
 *
 * Each snippet is read from the README itself — `README.md` and
 * `packages/core/README.md` — and run against the test database, the socle
 * in its own schema `ekwo`, through `@supabase/supabase-js` and a stand-in for
 * PostgREST that serves a schema by its profile header and answers 404 for a
 * function the schema does not hold, as PostgREST does. A client that looked
 * in `public` would find nothing there. Only the imports are left out of the
 * snippet, and the values it names — the URL, the key, the person, the ids —
 * are handed to it; nothing of its body is rewritten, so a published example
 * that stops working fails here first.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fecFileName } from '../packages/formats/ledger-formats/fec/src/index.js';
import { EkwoClient } from '../packages/core/src/index.js';
import { readTools } from '../packages/mcp/src/index.js';
import { ANON_KEY, FAKE_URL, fakeSupabase, type FakeSupabase } from './cli/fake-supabase.js';
import { freshDatabase, one, repoRoot, socleSchemaOf } from './helpers/db.js';
import { newCompany, newContact, newDocument, newUser, type Fixture } from './helpers/factory.js';
import { plainSale } from './helpers/integrity.js';
import { roleOf, somePack } from './helpers/packs.js';

const EMAIL = 'owner@example.test';
const PASSWORD = 'a long passphrase';

let db: PGlite;
let fx: Fixture;
let instance: FakeSupabase;
let contact: string;

/** The `ts` block of a README that builds an `EkwoClient`. */
async function snippetOf(file: string): Promise<string> {
  const text = await readFile(join(repoRoot, file), 'utf8');
  const block = [...text.matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1] as string).find((code) => code.includes('new EkwoClient('));
  if (block === undefined) throw new Error(`${file} shows no EkwoClient`);
  return block;
}

/**
 * Runs a snippet with `values` in scope, its imports left out, and returns
 * every constant it declared. The snippet's own `createClient` is
 * `@supabase/supabase-js`'s, pointed at the stand-in.
 */
async function run(snippet: string, values: Record<string, unknown>): Promise<Record<string, unknown>> {
  const body = snippet.replace(/^import .*;$/gm, '');
  const declared = [...body.matchAll(/^const (\w+)/gm)].map((m) => m[1] as string);
  const scope = {
    EkwoClient,
    createClient: (url: string, key: string) =>
      createClient(url, key, { global: { fetch: instance.fetchImpl }, auth: { persistSession: false, autoRefreshToken: false } }),
    url: FAKE_URL,
    publishableKey: ANON_KEY,
    email: EMAIL,
    password: PASSWORD,
    ...values,
  };
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...args: string[]) => (...values: unknown[]) => Promise<Record<string, unknown>>;
  const fn = new AsyncFunction(...Object.keys(scope), `${body}\nreturn { ${declared.join(', ')} };`);
  return fn(...Object.values(scope));
}

/** A draft sale of the company, ready for `postDocument`. */
async function draftSale(): Promise<string> {
  const sale = await plainSale(db, fx.companyId);
  return newDocument(db, fx.companyId, {
    docType: 'sale_invoice',
    contactId: contact,
    date: '2026-08-10',
    lines: [{ unitPrice: 1000, taxCode: sale.taxCode, accountCode: sale.accountCode }],
  });
}

beforeAll(async () => {
  db = await freshDatabase();
  const owner = await newUser(db, EMAIL);
  fx = await newCompany(db, { country: somePack.manifest.country, name: 'Readme Company', ownerId: owner });
  contact = await newContact(db, fx.companyId, { name: 'Readme Customer', country: somePack.manifest.country });
  instance = fakeSupabase(db);
  instance.addUser(owner, EMAIL, PASSWORD);
});

afterAll(async () => {
  await db?.close();
});

describe('the EkwoClient of the READMEs, run as written', () => {
  it('runs against the socle in its own schema', async () => {
    expect(await socleSchemaOf(db)).toBe('ekwo');
  });

  it('README.md: posts a document, reads the trial balance and the tax return', async () => {
    const documentId = await draftSale();
    const out = await run(await snippetOf('README.md'), { documentId, companyId: fx.companyId });

    const ekwo = out['ekwo'] as EkwoClient;
    expect(await (ekwo.backend as unknown as { socleSchema(): Promise<string> }).socleSchema()).toBe('ekwo');
    const state = await one<{ state: string }>(db, `select state::text from documents where id = $1`, [documentId]);
    expect(state.state).toBe('posted');

    const balance = out['balance'] as Awaited<ReturnType<EkwoClient['trialBalance']>>;
    expect(balance.length).toBeGreaterThan(0);
    expect(balance.period).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(balance.totals.debit).toBe(balance.totals.credit);
    expect(typeof balance[0]!.debit).toBe('string');

    const boxes = out['boxes'] as Awaited<ReturnType<EkwoClient['taxReturn']>>;
    expect(boxes.length).toBeGreaterThan(0);
    expect(boxes.period).toEqual({ from: '2026-07-01', to: '2026-09-30' });
    expect(boxes.some((box) => Number(box.amount) !== 0)).toBe(true);
  });

  it('packages/core/README.md: posts, matches, ages and writes the FEC', async () => {
    const documentId = await draftSale();
    // What the customer pays, keyed by hand on the receivable account: the
    // line the snippet matches against the invoice's.
    const posted = await draftSale();
    await db.query(`select post_document($1)`, [posted]);
    const receivable = await one<{ id: string; account_id: string; debit: string }>(
      db,
      `select l.id, l.account_id, l.debit::text from entry_lines l join documents d on d.entry_id = l.entry_id
        where d.id = $1 and l.contact_id is not null and l.debit > 0`,
      [posted],
    );
    const payment = await one<{ id: string }>(
      db,
      `insert into entries (company_id, journal_id, entry_date, description, state, currency_code)
       select c.id, c.miscellaneous_journal_id, '2026-09-01', 'Payment', 'draft', c.currency_code
         from companies c where c.id = $1 returning id`,
      [fx.companyId],
    );
    const bank = await one<{ id: string }>(
      db,
      `insert into entry_lines (entry_id, company_id, account_id, sequence, name, debit, credit, contact_id)
       values ($1, $2, $3, 10, 'Payment', 0, $4, $5) returning id`,
      [payment.id, fx.companyId, receivable.account_id, receivable.debit, contact],
    );
    await db.query(
      `insert into entry_lines (entry_id, company_id, account_id, sequence, name, debit, credit)
       values ($1, $2, account_id_by_code($2, $3), 20, 'Payment', $4, 0)`,
      [payment.id, fx.companyId, roleOf(somePack, 'bank'), receivable.debit],
    );
    await db.query(`select post_entry($1)`, [payment.id]);

    const written: Array<[string, string]> = [];
    const out = await run(await snippetOf('packages/core/README.md'), {
      documentId,
      companyId: fx.companyId,
      receivableLineId: receivable.id,
      bankLineId: bank.id,
      fecFileName,
      writeFile: async (name: string, content: string) => void written.push([name, content]),
    });

    expect((out['entry'] as { id: string }).id).toBeTruthy();
    const matched = await one<{ n: number }>(db, `select count(*)::int as n from reconciliations where debit_line_id = $1`, [receivable.id]);
    expect(matched.n).toBe(1);
    const aged = out['aged'] as Awaited<ReturnType<EkwoClient['agedBalance']>>;
    expect(aged.at).toBe('2026-09-30');
    expect(aged.some((row) => row.contact_id === contact)).toBe(true);
    expect(written).toHaveLength(1);
    expect(written[0]![1].split('\n').length).toBeGreaterThan(2);
  });

  it('answers the analysis and the FEC as the MCP server does', async () => {
    const supabase = createClient(FAKE_URL, ANON_KEY, { global: { fetch: instance.fetchImpl }, auth: { persistSession: false, autoRefreshToken: false } });
    await supabase.auth.signInWithPassword({ email: EMAIL, password: PASSWORD });
    const ekwo = new EkwoClient(supabase);
    const range = { companyId: fx.companyId, from: '2026-01-01', to: '2026-12-31' };
    const args = { company_id: fx.companyId, from: range.from, to: range.to };

    const analysis = await ekwo.financialAnalysis(range);
    const tool = (await readTools.financialAnalysis(ekwo.backend, args)) as { aggregates: unknown[] };
    expect([...analysis]).toEqual(tool.aggregates);
    expect(analysis.period).toEqual({ from: range.from, to: range.to });

    const fec = await ekwo.fec(range);
    expect(fec).toEqual(await readTools.generateFec(ekwo.backend, args));
    expect(fec.violations).toEqual([]);
    expect(await ekwo.generateFec(range)).toBe(fec.file);
  });

  it('accepts a supabase-js client as its type says', () => {
    // Compiled by the repository's typecheck: the README's call, typed.
    const client: EkwoClient = new EkwoClient(createClient(FAKE_URL, ANON_KEY));
    expect(client.backend.mode).toBe('postgrest');
  });
});
