/**
 * This release reads a project at the schema floor.
 *
 * `SCHEMA_MIN` is the oldest schema the packages read, and since 26 October
 * 2026 it is not the number of the release: it moves only when a migration is
 * breaking (`docs/releasing.md`, step 3). A number nobody checks is a number
 * written on faith, so this file builds the database a project at the floor
 * really has — the migrations, the modules and the seeds of the tag
 * `v<SCHEMA_MIN>`, taken from git, not reconstructed — and runs the packages
 * of this checkout against it:
 *
 * - every object `SCHEMA_FEATURES` names is missing there and present here,
 *   so the list says exactly what a project at the floor lacks;
 * - every function the core, the CLI and the MCP server call by name exists
 *   there, unless a feature names it, under the name that schema gives it:
 *   a feature that renamed objects says what they were called before
 *   (`formerly`), and those names are the ones there;
 * - a first session over the MCP server — a contact, a draft, its lines
 *   replaced, the draft posted — works there, and every read-only tool
 *   answers without a column, a function or a table the schema lacks;
 * - the names of this release's surface — `tax_number`, `tax_return`,
 *   `statement_of_account` — answer there, read and written under the
 *   former names that schema has;
 * - what a feature brings is refused by name there, never by Postgres.
 *
 * The first session and the names are proven again on the database of the
 * last release before the renames, `v0.36.0`, when the clone has its tag.
 *
 * And below the floor, on the database of the last tag before it, the MCP
 * server of this checkout still opens the books, for reading: the reads a
 * project is opened with answer, a read that reaches for what that schema
 * lacks is refused by name, and every write is refused by name with the
 * command that upgrades the database, before it reaches it.
 *
 * A change that breaks one of those fails here. The fix is to name what it
 * reads in `SCHEMA_FEATURES`, or to raise the floor on purpose, to the version
 * of the migration that made it necessary.
 *
 * The tag has to be in the clone: the CI job `schema-floor` checks out the
 * full history. A shallow clone without it skips this file, unless
 * `EKWO_SCHEMA_FLOOR_REQUIRED` is set, in which case a missing tag fails it.
 */

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SCHEMA_MIN,
  approveDocument,
  columns,
  compareSchemaVersions,
  createApiKey,
  featureEntries,
  getCompany,
  importStatementFile,
  listBankAccounts,
  nameOnSchema,
  setAgentPosting,
  setBankAccountStatementProfile,
  supports,
} from '../packages/core/src/index.js';
import { buildServer, readSchemaStatus } from '../packages/mcp/src/index.js';
import { listMigrations, status } from '../packages/cli/src/index.js';
import { adapt, migrationsPath } from './cli/helpers.js';
import { SOCLE_SCHEMA } from '../packages/core/src/books/socle-names.js';
import { freshDatabase, one, repoRoot, rows } from './helpers/db.js';
import { DEMO_OWNER, demoCompanyId } from './helpers/factory.js';
import { backendFor } from './mcp/helpers.js';

const TAG = `v${SCHEMA_MIN}`;

/** The last release before the renames of 0.37.0, which a project may still be at. */
const BEFORE_THE_RENAMES = 'v0.36.0';

/** Whether this clone has `tag`, the floor's by default. */
function hasTag(tag = TAG): boolean {
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `${tag}^{commit}`], { cwd: repoRoot, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** The last release tag before the floor, when the clone has one. */
function tagBelowTheFloor(): string | undefined {
  const tags = execFileSync('git', ['tag', '--list', 'v*'], { cwd: repoRoot, encoding: 'utf8' })
    .split('\n')
    .map((tag) => tag.trim())
    .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag) && compareSchemaVersions(tag.slice(1), SCHEMA_MIN) < 0)
    .sort((a, b) => compareSchemaVersions(a.slice(1), b.slice(1)));
  return tags.at(-1);
}

const READY = hasTag();
if (!READY && process.env['EKWO_SCHEMA_FLOOR_REQUIRED'] !== undefined) {
  throw new Error(`schema_floor_tag_missing: ${TAG} is not in this clone. Fetch the tags (git fetch --tags) to prove the floor.`);
}

/**
 * The files of the tag a database is built from, extracted once per commit
 * and kept beside the schema images of the run.
 */
async function checkoutOf(tag: string): Promise<string> {
  const commit = execFileSync('git', ['rev-parse', `${tag}^{commit}`], { cwd: repoRoot, encoding: 'utf8' }).trim();
  const base = process.env['EKWO_TEST_SCHEMA_DIR'] ?? join(tmpdir(), 'ekwo-test-schema');
  const dir = join(base, `checkout-${tag}-${commit.slice(0, 12)}`);
  if (await stat(dir).catch(() => undefined)) return dir;
  const partial = `${dir}.${process.pid}.${randomUUID()}`;
  await mkdir(partial, { recursive: true });
  const archive = execFileSync(
    'git',
    ['archive', '--format=tar', commit, 'supabase/migrations', 'supabase/seed', 'modules', 'tests/helpers/supabase-shim.sql'],
    { cwd: repoRoot, maxBuffer: 1 << 30 },
  );
  execFileSync('tar', ['-x', '-C', partial], { input: archive });
  // Two workers extracting at once both finish; the first rename wins and the
  // other copy is identical.
  await rename(partial, dir).catch(async () => rm(partial, { recursive: true, force: true }));
  return dir;
}

/** The name of every function the packages call by name, with the file it is called in. */
async function functionsCalled(): Promise<Map<string, string>> {
  const called = new Map<string, string>();
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name.endsWith('.ts')) {
        const source = await readFile(path, 'utf8');
        for (const match of source.matchAll(/\brpc(?:Void)?(?:<[^>()]*>)?\(\s*'([a-z_][a-z0-9_]*)'/g)) {
          if (!called.has(match[1] as string)) called.set(match[1] as string, path.slice(repoRoot.length + 1));
        }
      }
    }
  };
  for (const pkg of ['core', 'cli', 'mcp']) await walk(join(repoRoot, 'packages', pkg, 'src'));
  return called;
}

/** Whether `table.column`, named as this release names it, is in `db`, at `version`, under the names it has there. */
async function columnExists(db: PGlite, qualified: string, version?: string): Promise<boolean> {
  const [own, ownColumn] = qualified.split('.') as [string, string];
  const table = version === undefined ? own : nameOnSchema(version, 'tables', own);
  const column = version === undefined ? ownColumn : nameOnSchema(version, 'columns', qualified);
  const found = await one<{ found: boolean }>(
    db,
    `select exists (select 1 from information_schema.columns
                     where table_schema in ('public', 'ekwo') and table_name = $1 and column_name = $2) as found`,
    [table, column],
  );
  return found.found;
}

async function functionExists(db: PGlite, name: string): Promise<boolean> {
  return (await one<{ found: boolean }>(db, `select exists (select 1 from pg_proc where proname = $1) as found`, [name])).found;
}

/** What Postgres says when a client asked for something this schema does not have. */
const MISSING_OBJECT = /\b(column|function|relation|table) [^\s]+ does not exist|\b(42703|42883|42P01|PGRST20[02])\b/;

const FEATURES = featureEntries();

/** The answer of a tool, parsed, and whether it was a refusal. */
async function callTool(client: Client, name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string; value: unknown }> {
  const answer = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: Array<{ type: string; text?: string }>;
  };
  const text = answer.content.map((c) => c.text ?? '').join('\n');
  let value: unknown = text;
  try {
    value = JSON.parse(text);
  } catch {
    // Prose, not JSON: kept as it is.
  }
  return { isError: answer.isError === true, text, value };
}

/**
 * A project at `tag`, opened by this release over the MCP server as the owner
 * of its demo company: a first invoice booked, every read-only tool answered,
 * and the names of this release's surface read and written there.
 */
function describeFirstSession(tag: string): void {
  describe(`over the MCP server, as the owner of a company (${tag})`, () => {
    let db: PGlite;
    let client: Client;
    let companyId: string;
    let contactId: string;
    let documentId: string;

    beforeAll(async () => {
      db = await freshDatabase({ root: await checkoutOf(tag) });
      companyId = await demoCompanyId(db);
      const server = buildServer(backendFor(db, DEMO_OWNER));
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      client = new Client({ name: 'schema-floor', version: '0.0.0' });
      await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    }, 600_000);

    afterAll(async () => {
      await client?.close();
      await db?.close();
    });

    const call = (name: string, args: Record<string, unknown>) => callTool(client, name, args);

    it('books a first invoice the way a first session does', async () => {
      const company = await call('get_company', { company_id: companyId });
      expect(company.isError, company.text).toBe(false);

      const accounts = await call('list_accounts', { company_id: companyId, include_all: true });
      expect(accounts.isError, accounts.text).toBe(false);

      const contact = await call('create_contact', { company_id: companyId, name: 'Floor Customer', contact_type: 'customer' });
      expect(contact.isError, contact.text).toBe(false);
      contactId = String((contact.value as { contact?: { id?: string }; id?: string }).contact?.id ?? (contact.value as { id?: string }).id);

      const product = await rows<{ code: string }>(db, `select code from products where company_id = $1 and code is not null order by code limit 1`, [companyId]);
      const line = { product_code: product[0]?.code, quantity: 1 };

      // Below 0.21.0 there is no `create_document()`: the header and its lines
      // go in two statements, as they did at the floor.
      const draft = await call('create_document', {
        company_id: companyId,
        doc_type: 'sale_invoice',
        contact_id: contactId,
        document_date: '2026-03-15',
        lines: [line],
      });
      expect(draft.isError, draft.text).toBe(false);
      documentId = String((draft.value as { id?: string; document?: { id?: string } }).document?.id ?? (draft.value as { id?: string }).id);
      expect((await rows(db, `select 1 from document_lines where document_id = $1`, [documentId])).length).toBe(1);

      // And no `replace_document_lines()` either.
      const replaced = await call('update_document_lines', { document_id: documentId, lines: [line, { ...line, quantity: 2 }] });
      expect(replaced.isError, replaced.text).toBe(false);
      expect((await rows(db, `select 1 from document_lines where document_id = $1`, [documentId])).length).toBe(2);

      const posted = await call('post_document', { document_id: documentId });
      expect(posted.isError, posted.text).toBe(false);
      const state = await one<{ state: string }>(db, `select state from documents where id = $1`, [documentId]);
      expect(state.state).toBe('posted');
    });

    it('answers every read-only tool without reaching for what the schema lacks', async () => {
      const entry = await rows<{ id: string; number: string | null }>(
        db,
        `select id, entry_number::text as number from entries where company_id = $1 order by created_at limit 1`,
        [companyId],
      ).catch(() => rows<{ id: string; number: string | null }>(db, `select id, null as number from entries where company_id = $1 limit 1`, [companyId]));
      const year = await rows<{ id: string; start_date: string; end_date: string }>(
        db,
        `select id, start_date::text, end_date::text from fiscal_years where company_id = $1 order by start_date limit 1`,
        [companyId],
      );
      const known: Record<string, unknown> = {
        company_id: companyId,
        document_id: documentId,
        contact_id: contactId,
        entry_id: entry[0]?.id,
        fiscal_year_id: year[0]?.id,
        date_from: year[0]?.start_date,
        date_to: year[0]?.end_date,
        from: year[0]?.start_date,
        to: year[0]?.end_date,
        period_start: year[0]?.start_date,
        period_end: year[0]?.end_date,
      };

      const { tools } = await client.listTools();
      const reads = tools.filter((tool) => tool.annotations?.readOnlyHint === true);
      expect(reads.length).toBeGreaterThan(10);

      const answered: string[] = [];
      const reachedForMissing: string[] = [];
      for (const tool of reads) {
        const properties = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
        const args = Object.fromEntries(
          Object.keys(properties).filter((key) => known[key] !== undefined).map((key) => [key, known[key]]),
        );
        const answer = await call(tool.name, args);
        if (MISSING_OBJECT.test(answer.text)) reachedForMissing.push(`${tool.name}: ${answer.text.slice(0, 300)}`);
        else if (!answer.isError) answered.push(tool.name);
      }
      expect(reachedForMissing, 'read-only tools that asked the floor for something it does not have').toEqual([]);
      // The reads a project is opened with answer, not merely fail politely.
      expect(answered).toEqual(expect.arrayContaining(['list_companies', 'get_company', 'list_accounts', 'search_contacts', 'get_document']));
    });

    it('is read by ekwo status, its forms under the name that schema gives them', async () => {
      // The cadence of the company's periodic return, which status names by its form.
      const forms = nameOnSchema(tag.slice(1), 'tables', 'tax_return_forms');
      await db.query(
        `insert into company_filing_periods (company_id, report_code, period)
         select c.id, t.code, t.periods[1]
           from companies c join ${forms} t on t.country = c.fiscal_country and t.is_periodic_return
          where c.id = $1
          order by t.valid_from desc
          limit 1
         on conflict do nothing`,
        [companyId],
      );
      const report = await status(adapt(db, db), await listMigrations(migrationsPath));
      expect(report.availableVersion).toBe(tag.slice(1));
      const [company] = report.companies;
      expect(company?.filingPeriods.length, JSON.stringify(report.companies)).toBeGreaterThan(0);
      expect(company?.filingPeriods.every((f) => f.reportName !== null)).toBe(true);
      expect(company?.returnPeriod).not.toBeNull();
    });

    it('reads and writes under the names of this release, whatever the schema calls them', async () => {
      // The name of every tool, field and answer is this release's; what the
      // schema at `tag` calls them is the core's business (`nameOnSchema()`).
      const company = await call('get_company', { company_id: companyId });
      expect(company.isError, company.text).toBe(false);
      const profile = (company.value as { company: Record<string, unknown> }).company;
      expect(profile['tax_number']).toMatch(/^BE\d{10}$/);
      expect(profile).not.toHaveProperty('vat_number');

      const listed = await call('list_companies', {});
      expect(listed.isError, listed.text).toBe(false);
      expect(listed.text).toContain(String(profile['tax_number']));
      expect(listed.text).not.toContain('vat_number');

      const created = await call('create_contact', {
        company_id: companyId,
        name: 'Numbered Customer',
        contact_type: 'customer',
        tax_number: 'BE0417497106',
      });
      expect(created.isError, created.text).toBe(false);
      const [row] = await rows<{ number: string }>(db, `select to_jsonb(c) ->> $2 as number from contacts c where company_id = $1 and name = 'Numbered Customer'`, [
        companyId,
        nameOnSchema(tag.slice(1), 'columns', 'contacts.tax_number'),
      ]);
      expect(row?.number).toBe('BE0417497106');

      const found = await call('search_contacts', { company_id: companyId, tax_number: 'BE0417497106' });
      expect(found.isError, found.text).toBe(false);
      const contacts = (found.value as { contacts: Array<Record<string, unknown>> }).contacts;
      expect(contacts.map((c) => c['name'])).toEqual(['Numbered Customer']);
      expect(contacts[0]).toMatchObject({ tax_number: 'BE0417497106' });
      expect(contacts[0]).not.toHaveProperty('vat_number');

      const year = await one<{ start_date: string; end_date: string }>(
        db,
        `select start_date::text, end_date::text from fiscal_years where company_id = $1 order by start_date limit 1`,
        [companyId],
      );
      // `contact_statement()` until 0.37.0, and nothing before 0.25.0: refused by name there.
      const statement = await call('statement_of_account', { company_id: companyId, contact_id: contactId, from: year.start_date, to: year.end_date });
      if (supports(tag.slice(1), 'contact_statement')) expect(statement.isError, statement.text).toBe(false);
      else expect(statement.text).toMatch(/^schema_too_old_for: statement_of_account\(\) needs schema 0\.25\.0/);

      // The return of the first quarter, or of its first month for a company
      // that files monthly: refused by the schema for its period, if at all.
      const quarterEnd = `${year.start_date.slice(0, 4)}-03-31`;
      const monthEnd = `${year.start_date.slice(0, 4)}-01-31`;
      let declared = await call('tax_return', { company_id: companyId, from: year.start_date, to: quarterEnd });
      if (declared.isError) declared = await call('tax_return', { company_id: companyId, from: year.start_date, to: monthEnd });
      expect(MISSING_OBJECT.test(declared.text), declared.text).toBe(false);
      expect(declared.isError, declared.text).toBe(false);
    });
  });
}

describe.runIf(READY)(`a project at the schema floor (${TAG})`, () => {
  let floor: PGlite;
  let current: PGlite;
  let companyId: string;

  beforeAll(async () => {
    floor = await freshDatabase({ root: await checkoutOf(TAG) });
    current = await freshDatabase();
    companyId = await demoCompanyId(floor);
  }, 600_000);

  afterAll(async () => {
    await floor?.close();
    await current?.close();
  });

  it('is the version the floor names', async () => {
    const at = await one<{ version: string }>(floor, `select ekwo_schema_version() as version`);
    expect(at.version).toBe(SCHEMA_MIN);
  });

  describe('SCHEMA_FEATURES', () => {
    it('names only what is newer than the floor', () => {
      for (const [feature, { since }] of FEATURES) {
        expect(compareSchemaVersions(since, SCHEMA_MIN), `${feature} since ${since}`).toBe(1);
        expect(supports(SCHEMA_MIN, feature)).toBe(false);
      }
    });

    it.each(FEATURES)('%s is missing at the floor and present in this release', async (_feature, objects) => {
      for (const column of objects.columns) {
        // Under the names the floor has, but a renamed column, whose former
        // name the floor does have: the next test reads that one.
        const renamed = objects.formerly?.columns?.[column] !== undefined;
        expect(await columnExists(floor, column, renamed ? undefined : SCHEMA_MIN), `${column} at the floor`).toBe(false);
        expect(await columnExists(current, column), `${column} in this release`).toBe(true);
      }
      for (const fn of objects.functions) {
        expect(await functionExists(floor, fn), `${fn}() at the floor`).toBe(false);
        expect(await functionExists(current, fn), `${fn}() in this release`).toBe(true);
      }
    });

    it('names under formerly what the floor has, and what this release has under its new name only', async () => {
      const tableExists = async (db: PGlite, name: string): Promise<boolean> =>
        (
          await one<{ found: boolean }>(
            db,
            `select exists (select 1 from information_schema.tables where table_schema in ('public', 'ekwo') and table_name = $1) as found`,
            [name],
          )
        ).found;
      let named = 0;
      for (const [, { formerly }] of FEATURES) {
        for (const [table, former] of Object.entries(formerly?.tables ?? {})) {
          expect(await tableExists(floor, former), `${former} at the floor`).toBe(true);
          expect(await tableExists(floor, table), `${table} at the floor`).toBe(false);
          expect(await tableExists(current, table), `${table} in this release`).toBe(true);
          expect(await tableExists(current, former), `${former} in this release`).toBe(false);
          named += 1;
        }
        for (const [qualified, former] of Object.entries(formerly?.columns ?? {})) {
          const table = qualified.split('.')[0] as string;
          expect(await columnExists(floor, `${table}.${former}`), `${table}.${former} at the floor`).toBe(true);
          expect(await columnExists(current, qualified), `${qualified} in this release`).toBe(true);
          expect(await columnExists(current, `${table}.${former}`), `${table}.${former} in this release`).toBe(false);
          named += 1;
        }
        for (const [fn, former] of Object.entries(formerly?.functions ?? {})) {
          // A function newer than the floor too, under either name, is absent there.
          const newer = FEATURES.some(([, objects]) => objects.functions.includes(fn));
          expect(await functionExists(floor, former), `${former}() at the floor`).toBe(!newer);
          expect(await functionExists(floor, fn), `${fn}() at the floor`).toBe(false);
          expect(await functionExists(current, fn), `${fn}() in this release`).toBe(true);
          expect(await functionExists(current, former), `${former}() in this release`).toBe(false);
          named += 1;
        }
      }
      expect(named).toBeGreaterThan(0);
    });
  });

  it('has every function the packages call by name, but those of a feature, under the name the floor gives it', async () => {
    const ofAFeature = new Set<string>(FEATURES.flatMap(([, objects]) => [...objects.functions]));
    const missing: string[] = [];
    for (const [fn, file] of await functionsCalled()) {
      if (ofAFeature.has(fn)) continue;
      const there = nameOnSchema(SCHEMA_MIN, 'functions', fn);
      if (!(await functionExists(floor, there))) missing.push(`${there === fn ? fn : `${fn} (${there})`}() — ${file}`);
    }
    expect(missing, 'called by this release, absent at the floor and named by no feature').toEqual([]);
  });

  it('has every column the core reads by name, but those of a feature', async () => {
    // The lists of `columns.ts` are what the reads of the core ask for. Each
    // name has to be a column of some table or view at the floor; a name only
    // a newer schema has belongs to a feature, which `onSocle()` leaves out.
    const ofAFeature = new Set<string>(FEATURES.flatMap(([, objects]) => objects.columns.map((c) => c.split('.')[1] as string)));
    const atTheFloor = new Set(
      (await rows<{ name: string }>(floor, `select distinct column_name as name from information_schema.columns where table_schema in ('public', 'ekwo')`)).map(
        (r) => r.name,
      ),
    );
    const missing: string[] = [];
    for (const [list, names] of Object.entries(columns) as Array<[string, readonly string[]]>) {
      if (!Array.isArray(names)) continue;
      for (const entry of names) {
        const name = entry.split('::')[0] as string;
        if (!ofAFeature.has(name) && !atTheFloor.has(name)) missing.push(`${list}: ${name}`);
      }
    }
    expect(missing, 'read by this release, absent at the floor and named by no feature').toEqual([]);
  });

  describeFirstSession(TAG);

  describe('what a newer schema brought', () => {
    it('refuses what a newer schema brought by name, saying which version it needs', async () => {
      const backend = backendFor(floor, DEMO_OWNER);
      await expect(approveDocument(backend, { document_id: randomUUID() })).rejects.toThrow(
        /^schema_too_old_for: approve_document\(\) needs schema 0\.21\.0 \(agent_posting\), and this database is at /,
      );
      await expect(setAgentPosting(backend, { company_id: companyId, agent_posting: 'review_only' })).rejects.toThrow(
        /^schema_too_old_for: writing companies\.agent_posting needs schema 0\.21\.0/,
      );
      await expect(
        createApiKey(backend, { company_id: companyId, name: 'floor', capabilities: ['books.read'], posting_mode: 'autopilot' }),
      ).rejects.toThrow(/^schema_too_old_for: a key in autopilot needs schema 0\.21\.0/);
    });

    it('reads a company without the setting the floor does not have', async () => {
      const company = (await getCompany(backendFor(floor, DEMO_OWNER), { company_id: companyId })) as { company: Record<string, unknown> };
      expect(company.company['id']).toBe(companyId);
      expect('agent_posting' in company.company).toBe(false);
    });

    it('imports a CSV with the profile given, and keeps none where the floor has nowhere to keep it', async () => {
      const backend = backendFor(floor, DEMO_OWNER);
      const [account] = await rows<{ id: string; currency_code: string }>(
        floor,
        `insert into bank_accounts (company_id, name, currency_code, account_id, journal_id)
         select c.id, 'Floor CSV', c.currency_code,
                (select id from accounts where company_id = c.id and account_type = 'asset_cash' order by code limit 1),
                (select id from journals where company_id = c.id and journal_type = 'bank' order by code limit 1)
           from companies c where c.id = $1
         returning id, currency_code`,
        [companyId],
      );
      const listed = await listBankAccounts(backend, { company_id: companyId });
      expect(listed.find((row) => row['id'] === account!.id)).toBeDefined();
      expect(listed.every((row) => !('statement_profile' in row))).toBe(true);

      const profile = { delimiter: ',', dateFormat: 'YYYY-MM-DD', decimalSeparator: '.' as const, columns: { date: 'Date', amount: 'Amount', balance: 'Balance', reference: 'Id' } };
      const content = ['Date,Amount,Balance,Id', '2026-05-04,100.00,100.00,F-1', '2026-05-05,-40.00,60.00,F-2'].join('\n');
      const result = await importStatementFile(backend, {
        company_id: companyId,
        format: 'csv',
        content,
        csv_profile: profile,
        bank_account_id: account!.id,
      });
      expect(result['csv_profile']).toEqual({ source: 'given', kept_on_account: false });

      await expect(
        setBankAccountStatementProfile(backend, { company_id: companyId, bank_account_id: account!.id, statement_profile: profile }),
      ).rejects.toThrow(/^schema_too_old_for: writing bank_accounts\.statement_profile needs schema 0\.26\.0 \(statement_profile\)/);
      await expect(
        importStatementFile(backend, { company_id: companyId, format: 'csv', content, bank_account_id: account!.id }),
      ).rejects.toMatchObject({ code: 'csv_profile_required' });
    });
  });
});

/**
 * What 0.38.0 removed from a schema at 0.36.0 without giving it a new name:
 * the legacy fields of the periodic return, which `company_filing_periods`
 * replaced (`20261213140000_the_former_names_are_removed`). Anything else
 * the catalogue of 0.36.0 has and this release lacks is a rename, and has to
 * be under `formerly`.
 */
const REMOVED_WITHOUT_A_NEW_NAME = {
  columns: ['companies.vat_period', 'country_defaults.vat_period_default'],
  functions: ['companies_vat_period_is_a_filing_period', 'company_filing_periods_mirror'],
};

/** The tables and views, their columns and the functions of every schema but the system's, each `schema.name`. */
async function catalogue(db: PGlite): Promise<{ tables: Set<string>; columns: Set<string>; functions: Set<string> }> {
  const user = `n.nspname not in ('information_schema') and n.nspname not like 'pg\\_%'`;
  const relations = await rows<{ name: string; columns: string[] }>(
    db,
    `select n.nspname || '.' || c.relname as name,
            array(select a.attname::text from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as columns
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p', 'v', 'm') and ${user}`,
  );
  const functions = await rows<{ name: string }>(
    db,
    `select distinct n.nspname || '.' || p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace where ${user}`,
  );
  return {
    tables: new Set(relations.map((r) => r.name)),
    columns: new Set(relations.flatMap((r) => r.columns.map((column) => `${r.name}.${column}`))),
    functions: new Set(functions.map((f) => f.name)),
  };
}

describe.runIf(READY && hasTag(BEFORE_THE_RENAMES))(`a project before the renames (${BEFORE_THE_RENAMES})`, () => {
  describeFirstSession(BEFORE_THE_RENAMES);

  it('names under formerly every table, column and function this release renamed, read from both catalogues', async () => {
    const version = BEFORE_THE_RENAMES.slice(1);
    const before = await freshDatabase({ root: await checkoutOf(BEFORE_THE_RENAMES) });
    const current = await freshDatabase();
    try {
      const then = await catalogue(before);
      const now = await catalogue(current);
      // Every object of this release, named as the schema at 0.36.0 names it:
      // the socle's through `nameOnSchema()`, a module's as it is.
      const socle = `${SOCLE_SCHEMA}.`;
      const tableThen = (qualified: string): string =>
        qualified.startsWith(socle) ? socle + nameOnSchema(version, 'tables', qualified.slice(socle.length)) : qualified;
      const columnThen = (qualified: string): string => {
        const cut = qualified.lastIndexOf('.');
        const table = qualified.slice(0, cut);
        const column = qualified.slice(cut + 1);
        const own = qualified.startsWith(socle) ? nameOnSchema(version, 'columns', `${table.slice(socle.length)}.${column}`) : column;
        return `${tableThen(table)}.${own}`;
      };
      const functionThen = (qualified: string): string =>
        qualified.startsWith(socle) ? socle + nameOnSchema(version, 'functions', qualified.slice(socle.length)) : qualified;
      const named = {
        tables: new Set([...now.tables].map(tableThen)),
        columns: new Set([...now.columns].map(columnThen)),
        functions: new Set([...now.functions].map(functionThen)),
      };
      const gone = (kind: 'tables' | 'columns' | 'functions'): string[] => [...then[kind]].filter((name) => !named[kind].has(name)).sort();
      const removed = (list: string[]): string[] => list.map((name) => socle + name).sort();

      // What 0.36.0 has and this release does not have under any name.
      expect(gone('tables')).toEqual([]);
      expect(gone('columns')).toEqual(removed(REMOVED_WITHOUT_A_NEW_NAME.columns));
      expect(gone('functions')).toEqual(removed(REMOVED_WITHOUT_A_NEW_NAME.functions));

      // And every name under formerly is the one 0.36.0 really has.
      for (const [, { formerly }] of FEATURES) {
        for (const table of Object.keys(formerly?.tables ?? {})) {
          expect(then.tables.has(tableThen(socle + table)), `${table} at ${version}`).toBe(true);
        }
        for (const qualified of Object.keys(formerly?.columns ?? {})) {
          expect(now.columns.has(socle + qualified), `${qualified} in this release`).toBe(true);
          expect(then.columns.has(columnThen(socle + qualified)), `${qualified} at ${version}`).toBe(true);
        }
        for (const fn of Object.keys(formerly?.functions ?? {})) {
          expect(then.functions.has(functionThen(socle + fn)), `${fn}() at ${version}`).toBe(true);
        }
      }
    } finally {
      await before.close();
      await current.close();
    }
  }, 600_000);
});

const BELOW = READY ? tagBelowTheFloor() : undefined;

describe.runIf(BELOW !== undefined)(`a project below the schema floor (${BELOW ?? 'no tag'})`, () => {
  let below: PGlite;
  let client: Client;
  let companyId: string;
  let installed: string;

  beforeAll(async () => {
    below = await freshDatabase({ root: await checkoutOf(BELOW as string) });
    companyId = await demoCompanyId(below);
    const backend = backendFor(below, DEMO_OWNER);
    const schema = await readSchemaStatus(backend);
    expect(schema.belowFloor).toBe(true);
    installed = schema.installed;
    const server = buildServer(backend, { belowFloor: installed });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'schema-below-floor', version: '0.0.0' });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  }, 600_000);

  afterAll(async () => {
    await client?.close();
    await below?.close();
  });

  async function call(name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
    const answer = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: Array<{ type: string; text?: string }>;
    };
    return { isError: answer.isError === true, text: answer.content.map((c) => c.text ?? '').join('\n') };
  }

  it('tells the client at the handshake that the books are open for reading', () => {
    const instructions = client.getInstructions() ?? '';
    expect(instructions).toContain(`schema is at ${installed}, older than ${SCHEMA_MIN}`);
    expect(instructions).toContain('npx -y ekwo-os@latest migrate');
  });

  it('answers the reads a project is opened with, and refuses the others by name', async () => {
    const known: Record<string, unknown> = { company_id: companyId };
    const { tools } = await client.listTools();
    const reads = tools.filter((tool) => tool.annotations?.readOnlyHint === true);
    const answered: string[] = [];
    const saidByPostgres: string[] = [];
    for (const tool of reads) {
      const properties = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
      const args = Object.fromEntries(Object.keys(properties).filter((key) => known[key] !== undefined).map((key) => [key, known[key]]));
      const answer = await call(tool.name, args);
      if (MISSING_OBJECT.test(answer.text)) saidByPostgres.push(`${tool.name}: ${answer.text.slice(0, 300)}`);
      else if (!answer.isError) answered.push(tool.name);
      else if (answer.text.startsWith('schema_too_old:')) {
        expect(answer.text).toContain(`${tool.name} reads what schema ${SCHEMA_MIN} or newer has`);
      }
    }
    expect(saidByPostgres, 'reads refused with the words of Postgres rather than by name').toEqual([]);
    expect(answered).toEqual(expect.arrayContaining(['list_companies', 'get_company', 'list_accounts', 'search_contacts']));
  });

  it('refuses every write by name before it reaches the database', async () => {
    const before = await one<{ n: number }>(below, `select count(*)::int as n from contacts where company_id = $1`, [companyId]);
    const { tools } = await client.listTools();
    const writes = tools.filter((tool) => tool.annotations?.readOnlyHint !== true);
    expect(writes.map((tool) => tool.name)).toEqual(expect.arrayContaining(['create_contact', 'create_document', 'post_document']));
    const refused: string[] = [];
    for (const tool of writes) {
      // The arguments of a first contact: a tool that needs others is stopped
      // by its own input schema, which never reaches the database either.
      const answer = await call(tool.name, { company_id: companyId, name: 'Below Floor Customer', contact_type: 'customer' });
      expect(answer.isError, tool.name).toBe(true);
      if (/Input validation error/i.test(answer.text)) continue;
      refused.push(tool.name);
      expect(answer.text, tool.name).toMatch(
        new RegExp(`^schema_too_old: ${tool.name} writes, and this database is at ${installed.replace(/\./g, '\\.')}, below `),
      );
      expect(answer.text, tool.name).toContain('npx -y ekwo-os@latest migrate');
    }
    expect(refused).toContain('create_contact');
    const after = await one<{ n: number }>(below, `select count(*)::int as n from contacts where company_id = $1`, [companyId]);
    expect(after.n).toBe(before.n);
  });
});
