/**
 * The output contract, held against every command this CLI has.
 *
 * Two proofs. The first runs each command with `--json` — the command itself,
 * flags in and exit code out, against a real Postgres — and validates the one
 * document it wrote against `packages/cli/schema/output.1.json`. The list of
 * commands is read from the CLI, so a command added without a case here fails
 * the last test of the block rather than going unchecked.
 *
 * The second asks the database for something it refuses — a document dated
 * inside a locked period — and checks what a caller with nothing but a shell
 * would see: exit code 3, the name of the refusal in a field of its own, and
 * the sentence the database wrote, word for word.
 */

import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  COMMANDS,
  EXIT_ERROR,
  EXIT_REFUSED,
  EXIT_USAGE,
  UsageError,
  classify,
  execute,
  listModules,
  parseArgs,
  run,
  setResult,
  validate,
  type OutputDocument,
  type SqlClient,
} from '../../packages/cli/src/index.js';
import { runStdio } from '../../packages/mcp/src/index.js';
import { SUENLACE_CURRENCY } from '@ekwo-ai/ledger-formats/suenlace';
import { ask, askSecret, confirm } from '../../packages/cli/src/prompt.js';
import { table } from '../../packages/cli/src/ui.js';
import { ECB_DAILY, ecb } from '../../packages/cli/src/fx-sources/ecb.js';
import { asUser, EVERY_FEATURE_SINCE, expectError, freshDatabase, repoRoot } from '../helpers/db.js';
import { amountValue, newCompany, newContact, newDocument, newUser } from '../helpers/factory.js';
import { roleOf, somePack } from '../helpers/packs.js';
import { ANON_KEY, FAKE_URL, fakeSupabase } from './fake-supabase.js';
import { adapt, emptyDatabase, fakeFetch, makeAuthUser, type Queryable } from './helpers.js';

// The installation these tests make is in some country, named once.
const HOME = somePack.manifest.country;

// Never dialled: the connector below answers instead of the network driver.
const DB_URL = 'postgresql://postgres:secret@localhost:5432/postgres';

// An escape code, or a carriage return: colour, or a line redrawn in place.
const TERMINAL_TRICKS = new RegExp(`${String.fromCharCode(27)}|${String.fromCharCode(13)}`);

interface Captured {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** Runs something that prints, and keeps the two streams apart. */
async function capture(fn: () => Promise<number>): Promise<Captured> {
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  let stdout = '';
  let stderr = '';
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    return { exitCode: await fn(), stdout, stderr };
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
}

let schema: Record<string, unknown>;

/** The whole standard output is one document, and the document is the schema's. */
function documentOf(captured: Captured): OutputDocument {
  const parsed = JSON.parse(captured.stdout) as OutputDocument;
  expect(validate(parsed, schema)).toEqual([]);
  expect(parsed.exitCode).toBe(captured.exitCode);
  expect(parsed.ok).toBe(captured.exitCode === 0);
  return parsed;
}

/** `data` has a shape per command, described under `$defs/data/<command>`. */
function expectData(document: OutputDocument): void {
  const shapes = (schema['$defs'] as Record<string, Record<string, unknown>>)['data'] ?? {};
  const shape = shapes[document.command] as Record<string, unknown> | undefined;
  expect(shape, `output.1.json describes no data for "${document.command}"`).toBeDefined();
  expect(document.data, `"${document.command}" answered no data`).toBeDefined();
  expect(validate(document.data, shape ?? {}, schema)).toEqual([]);
}

beforeAll(async () => {
  schema = JSON.parse(
    await readFile(join(repoRoot, 'packages', 'cli', 'schema', 'output.1.json'), 'utf8'),
  ) as Record<string, unknown>;
});

describe('every command answers --json with one document of the published shape', () => {
  let db: SqlClient;
  let root: PGlite;
  let adminUserId: string;
  let cwd: string;
  const seen = new Set<string>();

  /** A command closes its connection when it is done; the next one needs it open. */
  const connect = async (): Promise<SqlClient> => ({ ...db, close: async () => {} });

  async function json(argv: string[], deps: Parameters<typeof run>[1] = {}): Promise<OutputDocument> {
    const captured = await capture(() =>
      run([...argv, '--json', '--db-url', DB_URL], { connect, cwd, ...deps }),
    );
    const document = documentOf(captured);
    if (document.error === undefined) expectData(document);
    seen.add(document.command.split(' ')[0] as string);
    return document;
  }

  beforeAll(async () => {
    ({ db, pg: root } = await emptyDatabase());
    adminUserId = await makeAuthUser(db, 'first@example.test');
    cwd = await mkdtemp(join(tmpdir(), 'ekwo-output-'));
  });

  afterAll(async () => {
    await db.close().catch(() => {});
    await rm(cwd, { recursive: true, force: true });
  });

  it('init', async () => {
    // A cadence the periodic return is not filed on is refused before the
    // company is created, as `unknown_filing_period`; `--vat-period`, its
    // former spelling, is gone with 0.38.0.
    if ((somePack.report?.periods.length ?? 0) > 0) {
      const base = [
        'init', '--yes', '--country', HOME, '--org', 'Example Group', '--company', 'Example One',
        '--admin-user-id', adminUserId, '--fiscal-year', '2026', '--fiscal-year-start', '2026-01-01',
        '--language', somePack.languages[0] as string,
        '--chart', (somePack.charts.find((chart) => chart.is_default) ?? somePack.charts[0]!).code,
      ];
      const refused = await json([...base, '--return-period', 'never']);
      expect(refused.exitCode).toBe(EXIT_USAGE);
      expect(refused.error?.name).toBe('unknown_filing_period');
      expect((await json([...base, '--vat-period', 'month'])).exitCode).toBe(EXIT_USAGE);
    }

    const document = await json([
      'init',
      '--yes',
      '--country',
      HOME,
      '--org',
      'Example Group',
      '--company',
      'Example One',
      '--admin-user-id',
      adminUserId,
      '--fiscal-year',
      '2026',
      '--fiscal-year-start',
      '2026-01-01',
      '--language',
      somePack.languages[0] as string,
      '--chart',
      (somePack.charts.find((chart) => chart.is_default) ?? somePack.charts[0]!).code,
      ...(somePack.report?.periods[0] === undefined ? [] : ['--return-period', somePack.report.periods[0]]),
    ]);
    expect(document.error).toBeUndefined();
    expect(document.exitCode).toBe(0);
    expect((document.data as { company: { country: string } }).company.country).toBe(HOME);

    // Straight after `init`, and before `migrate` has had a chance to paper
    // over it: an installer that leaves the modules out leaves an installation
    // `ekwo status` calls behind, exit code 1 — what the first run against a
    // real Supabase project found on 19 September 2026.
    const after = await json(['status']);
    expect((after.data as { pending: unknown[] }).pending).toEqual([]);
    expect(after.exitCode).toBe(0);
  });

  it('migrate', async () => {
    const document = await json(['migrate', '--yes']);
    expect(document.exitCode).toBe(0);
    expect((document.data as { applied: string[] }).applied).toEqual([]);
  });

  it('status', async () => {
    const document = await json(['status']);
    expect(document.exitCode).toBe(0);
    const companies = (document.data as { companies: Record<string, unknown>[] }).companies;
    expect(companies).toHaveLength(1);
    // vatPeriod and vatScheme, the former names of returnPeriod and
    // taxScheme, are gone with 0.38.0.
    expect(companies[0]).toHaveProperty('returnPeriod');
    expect(companies[0]).toHaveProperty('taxScheme');
    expect(companies[0]).not.toHaveProperty('vatPeriod');
    expect(companies[0]).not.toHaveProperty('vatScheme');
  });

  it('doctor', async () => {
    const document = await json(['doctor']);
    // A finding is not an error: the code says a check found something, the
    // data says what, and `error` stays for what went wrong.
    expect(document.error).toBeUndefined();
    expect([0, EXIT_ERROR]).toContain(document.exitCode);
  });

  it('module list, migrate, enable and disable', async () => {
    const modules = await listModules();
    const first = modules[0]?.manifest.code;
    expect(first).toBeDefined();
    expect((await json(['module', 'list'])).command).toBe('module list');
    expect((await json(['module', 'migrate'])).exitCode).toBe(0);
    const enabled = await json(['module', 'enable', first as string]);
    expect(enabled.data).toMatchObject({ module: first, enabled: true });
    const disabled = await json(['module', 'disable', first as string]);
    expect(disabled.data).toMatchObject({ module: first, enabled: false });
  });

  it('pack list, check, build, status and upgrade', async () => {
    expect((await json(['pack', 'list'])).exitCode).toBe(0);
    // The committed seeds are the output of their packs, so a build writes
    // nothing here and a check finds nothing.
    const check = await json(['pack', 'check', '--all']);
    expect(check.data).toMatchObject({ action: 'check', stale: 0 });
    const build = await json(['pack', 'build', '--all']);
    expect((build.data as { files: { state: string }[] }).files.every((f) => f.state === 'unchanged')).toBe(true);
    // And so are the lists of packs outside packs/: nothing to write either.
    expect((build.data as { lists: { state: string }[] }).lists.every((l) => l.state === 'unchanged')).toBe(true);
    expect((await json(['pack', 'status'])).command).toBe('pack status');
    const upgrade = await json(['pack', 'upgrade', 'Example One']);
    expect(upgrade.data).toMatchObject({ company: { name: 'Example One' } });
  });

  it('register and unregister', async () => {
    const registry = fakeFetch(() => ({ status: 200, body: {} }));
    const registered = await json(
      ['register', '--yes', '--email', 'ops@example.test', '--registry-url', 'https://registry.example.test'],
      { fetchImpl: registry.fetchImpl as typeof globalThis.fetch },
    );
    expect(registered.data).toMatchObject({ registered: true, announced: true });
    const undone = await json(['unregister', '--yes']);
    expect(undone.data).toEqual({ registered: false, changed: true });
  });

  it('rates fetch', async () => {
    // The ECB's daily file, as it is served, with one illustrative rate.
    const daily = `<gesmes:Envelope><Cube><Cube time='2026-03-03'><Cube currency='USD' rate='1.2500'/></Cube></Cube></gesmes:Envelope>`;
    const fetchImpl = (async (url: string | URL | Request) =>
      String(url) === ECB_DAILY ? new Response(daily) : new Response('', { status: 404 })) as typeof globalThis.fetch;
    const fetched = await json(['rates', 'fetch', '--reference-currency', ecb.base], { fetchImpl });
    expect(fetched.data).toMatchObject({ published: true, written: [{ currency_code: 'USD', rate: '1.25000000' }] });
  });

  it('demo', async () => {
    // A company is already here and nobody said --yes: under --json there is
    // nobody to ask, so the answer is "not applied" and never a question.
    const held = await json(['demo']);
    expect(held.data).toEqual({ applied: false, reason: 'not_confirmed' });
    const applied = await json(['demo', '--yes']);
    expect(applied.data).toEqual({ applied: true });
  });

  it('company export and import', async () => {
    const out = join(cwd, 'archive');
    const exported = await json(['company', 'export', 'Example One', '--out', out]);
    expect(exported.exitCode).toBe(0);
    expect(exported.data).toMatchObject({
      company: { name: 'Example One' },
      actingAs: adminUserId,
      files: { transported: false },
    });
    // The company is still here, so taking it in is the books saying no — in
    // the same document, with the name of the refusal in a field of its own.
    const again = await json(['company', 'import', out]);
    expect(again.exitCode).toBe(EXIT_REFUSED);
    expect(again.error).toMatchObject({ kind: 'refusal', name: 'company_already_here', sqlstate: '23505' });
  });

  it('login, whoami, use and logout', async () => {
    // The commands that act as a person take no connection string: they sign
    // in to the instance, which here is the database above behind the two
    // HTTP surfaces the CLI speaks.
    const instance = fakeSupabase(root);
    instance.addUser(adminUserId, 'first@example.test', 'a password');
    const env = { EKWO_CONFIG_DIR: join(cwd, 'user-config') };
    const asPerson = async (argv: string[]): Promise<OutputDocument> => {
      const captured = await capture(() => run([...argv, '--json'], { fetchImpl: instance.fetchImpl, env, cwd }));
      const document = documentOf(captured);
      if (document.error === undefined) expectData(document);
      seen.add(document.command.split(' ')[0] as string);
      return document;
    };

    const login = await asPerson([
      'login', '--supabase-url', FAKE_URL, '--anon-key', ANON_KEY, '--email', 'first@example.test', '--password', 'a password',
    ]);
    expect(login.exitCode).toBe(0);
    const used = await asPerson(['use', 'Example One']);
    // The company an answer was rendered for is in the answer, where a caller
    // that keeps two sets of books looks before it believes the rest.
    expect(used.context).toMatchObject({ profile: 'default', instance: FAKE_URL, company: { name: 'Example One' } });
    const who = await asPerson(['whoami']);
    expect(who.context).toEqual(used.context);
    expect((who.data as { capabilities: string[] }).capabilities.length).toBeGreaterThan(0);
    // The company in use, as the MCP tool get_company reads it: the financial
    // years, the lock dates and the journals an agent needs before booking.
    const settings = await asPerson(['company', 'show']);
    expect(settings.context).toEqual(used.context);
    expect((settings.data as { fiscal_years: unknown[] }).fiscal_years.length).toBeGreaterThan(0);
    expect((settings.data as { journals: unknown[] }).journals.length).toBeGreaterThan(0);
    // A machine key, issued in autopilot by the owner, and the list that shows its mode.
    const issued = await asPerson(['key', 'create', 'Nightly import', '--capability', 'documents.read', '--autopilot']);
    expect(issued.data).toMatchObject({ api_key: { posting_mode: 'autopilot' } });
    expect((await asPerson(['key', 'list'])).data).toMatchObject({
      api_keys: [{ name: 'Nightly import', posting_mode: 'autopilot', state: 'live' }],
    });
    // The verbs that keep books, each once, on the company `init` made. What
    // they do is `books.test.ts`; here it is the shape of what they answer.
    const sales = roleOf(somePack, 'sales');
    const contact = await asPerson(['contact', 'add', 'Client Example', '--ref', 'c-1']);
    expect(contact.exitCode).toBe(0);
    expect((await asPerson(['contact', 'list'])).exitCode).toBe(0);
    // One party created twice, merged: the second is retired into the first.
    expect((await asPerson(['contact', 'add', 'Example Client', '--ref', 'c-2'])).exitCode).toBe(0);
    // The two spellings are proposed as one party before they are merged.
    const duplicates = await asPerson(['contact', 'duplicates']);
    expect(duplicates.data).toMatchObject({ count: 1, pairs: [{ evidence: ['name'] }] });
    const merged = await asPerson(['contact', 'merge', 'Client Example', 'Example Client']);
    expect(merged.data).toMatchObject({ kept: { name: 'Client Example' }, absorbed: { name: 'Example Client', active: false } });
    const draft = await asPerson(['doc', 'new', '--contact', 'Client Example', '--date', '2026-06-15', '--ref', 'd-1', '--line', `name=Work,price=100.00,account=${sales}`]);
    expect(draft.exitCode).toBe(0);
    expect((await asPerson(['doc', 'line', 'add', 'd-1', '--name', 'More', '--price', '20.00', '--account', sales])).command).toBe('doc line add');
    // The old name of the same verb answers with the same shape, under the words that were typed.
    const underAlias = await asPerson(['invoice', 'new', '--contact', 'Client Example', '--date', '2026-06-15', '--ref', 'd-alias', '--line', `name=Work,price=100.00,account=${sales}`]);
    expect(underAlias.command).toBe('invoice new');
    expect(underAlias.exitCode).toBe(0);
    expect((await asPerson(['post', 'd-1', '--dry-run'])).data).toMatchObject({ dry_run: true });
    expect((await asPerson(['post', 'd-1'])).exitCode).toBe(0);
    expect((await asPerson(['doc', 'list', '--unpaid'])).data).toMatchObject({ count: 1 });
    const shown = await asPerson(['doc', 'show', 'd-1']);
    const total = (shown.data as { document: { amount_total: string } }).document.amount_total;
    // An amount is a decimal string, never a JSON number: the rule of the
    // contract finally has a command that could break it.
    expect(total).toMatch(/^\d+\.\d+$/);
    // The PDF of the same invoice, under the whole word of the verb: the file is written, the document says where.
    const pdf = await asPerson(['document', 'pdf', 'd-1', '--out', join(cwd, 'd-1.pdf')]);
    expect(pdf.command).toBe('document pdf');
    expect(pdf.exitCode).toBe(0);
    expect(pdf.data).toMatchObject({ media_type: 'application/pdf', page_count: 1, written_to: join(cwd, 'd-1.pdf') });
    // The copy that was sent, recorded as the piece of the invoice where it is stored, measured from the local copy: once.
    const sha = createHash('sha256').update(await readFile(join(cwd, 'd-1.pdf'))).digest('hex');
    const attached = await asPerson(['doc', 'attach', 'd-1', 'sent/d-1.pdf', '--file', join(cwd, 'd-1.pdf')]);
    expect(attached.data).toMatchObject({ attachment: { file_name: 'd-1.pdf', mime_type: 'application/pdf', storage_path: 'sent/d-1.pdf', checksum: sha } });
    expect((await asPerson(['doc', 'attach', 'd-1', 'moved/d-1.pdf', '--file', join(cwd, 'd-1.pdf')])).data).toMatchObject({ replayed: true });
    expect((await asPerson(['doc', 'files', 'd-1'])).data).toMatchObject({ count: 1, attachments: [{ storage_path: 'sent/d-1.pdf' }] });
    const bank = await root.query<{ id: string }>(
      `insert into bank_accounts (company_id, name, currency_code, account_id, journal_id)
       select c.id, 'Bank', c.currency_code,
              (select id from accounts where company_id = c.id and account_type = 'asset_cash' order by code limit 1),
              (select id from journals where company_id = c.id and journal_type = 'bank' order by code limit 1)
         from companies c where c.name = 'Example One'
       returning id`,
    );
    const bankAccount = bank.rows[0]?.id as string;
    const statementLine = await root.query<{ id: string }>(
      `insert into bank_transactions (company_id, bank_account_id, transaction_date, amount, currency_code)
       select c.id, $1, date '2026-06-20', 50, c.currency_code from companies c where c.name = 'Example One' returning id`,
      [bankAccount],
    );
    expect((await asPerson(['match', statementLine.rows[0]?.id as string, 'd-1'])).exitCode).toBe(0);
    const paid = await asPerson(['payment', 'record', '--doc', 'd-1', '--amount', '70.00', '--date', '2026-06-30', '--bank-account', bankAccount, '--ref', 'p-1']);
    expect(paid.exitCode).toBe(0);
    // The profile of the account's CSV statements, kept on the account: given
    // to a first import, read by the next, read and forgotten by `ekwo bank`.
    // This database says a version that keeps it, and holds a buyer's
    // certificates, for these commands only.
    const [versioned] = (
      await root.query<{ definition: string }>(
        `select pg_get_functiondef(p.oid) as definition from pg_proc p where p.proname = 'ekwo_schema_version'`,
      )
    ).rows;
    const schemaOfVersion = versioned?.definition.match(/FUNCTION ([a-z_]+)\.ekwo_schema_version/)?.[1] ?? 'public';
    await root.query(
      `create or replace function ${schemaOfVersion}.ekwo_schema_version() returns text language sql immutable as $$ select '${EVERY_FEATURE_SINCE}'::text $$`,
    );
    try {
      const csvProfile = { delimiter: ',', dateFormat: 'YYYY-MM-DD', decimalSeparator: '.', columns: { date: 'Date', amount: 'Amount', balance: 'Balance', reference: 'Id' } };
      const profilePath = join(cwd, 'bank-profile.json');
      const first = join(cwd, 'bank-1.csv');
      const second = join(cwd, 'bank-2.csv');
      await writeFile(profilePath, JSON.stringify(csvProfile));
      await writeFile(first, 'Date,Amount,Balance,Id\n2026-06-21,10.00,10.00,B-1\n');
      await writeFile(second, 'Date,Amount,Balance,Id\n2026-06-22,5.00,15.00,B-2\n');
      const accounts = await asPerson(['bank', 'list']);
      expect(accounts.data).toMatchObject({ count: 1, bank_accounts: [{ id: bankAccount, statement_profile: null }] });
      const imported = await asPerson(['import', 'csv', first, '--csv-profile', profilePath, '--bank-account', bankAccount]);
      expect(imported.exitCode).toBe(0);
      expect(imported.data).toMatchObject({ files: [{ csv_profile: { source: 'given', kept_on_account: true } }] });
      expect((await asPerson(['bank', 'profile', bankAccount])).data).toMatchObject({ statement_profile: csvProfile });
      const next = await asPerson(['import', 'csv', second, '--bank-account', bankAccount]);
      expect(next.data).toMatchObject({ files: [{ csv_profile: { source: 'account', kept_on_account: true } }] });
      const cleared = await asPerson(['bank', 'profile', bankAccount, '--clear']);
      expect(cleared.data).toMatchObject({ bank_account: { id: bankAccount, statement_profile: null } });
      const refused = await asPerson(['import', 'csv', second, '--bank-account', bankAccount]);
      expect(refused.exitCode).not.toBe(0);
      expect(refused.error).toMatchObject({ message: expect.stringContaining('--csv-profile') });
      // A certificate the buyer handed over, recorded once under its reference.
      const certificate = await asPerson(['contact', 'certificate', 'add', 'Client Example', 'EXAMPLE-0001', '--from', '2026-01-01', '--ref', 'cert-1']);
      expect(certificate.data).toMatchObject({ certificate: { reference: 'EXAMPLE-0001', territory_code: null, valid_to: null } });
      const again = await asPerson(['contact', 'certificate', 'add', 'Client Example', 'EXAMPLE-0001', '--from', '2026-01-01', '--ref', 'cert-1']);
      expect(again.data).toMatchObject({ replayed: true });
      const agreement = await asPerson(['contact', 'certificate', 'add', 'Client Example', 'EXAMPLE-0002', '--from', '2026-01-01', '--kind', 'self_billing_agreement']);
      expect(agreement.data).toMatchObject({ certificate: { kind: 'self_billing_agreement' } });
      const unknown = await asPerson(['contact', 'certificate', 'add', 'Client Example', 'EXAMPLE-0003', '--from', '2026-01-01', '--kind', 'other']);
      expect(unknown.error).toMatchObject({ message: expect.stringContaining('--kind is one of') });
      // Where a contact is below its country, taken back: the country is the answer.
      const territory = await asPerson(['contact', 'territory', 'Client Example', '--clear']);
      expect(territory.data).toMatchObject({ contact: { name: 'Client Example', territory_code: null } });
      const certificates = await asPerson(['contact', 'certificate', 'list', 'Client Example']);
      expect(certificates.data).toMatchObject({ count: 2, certificates: [{ contact_name: 'Client Example' }, { contact_name: 'Client Example' }] });
      const set = await asPerson(['bank', 'profile', bankAccount, profilePath]);
      expect(set.data).toMatchObject({ bank_account: { statement_profile: csvProfile } });
    } finally {
      await root.query(versioned?.definition as string);
    }
    for (const document of [contact, draft, shown, paid]) {
      expect(document.context).toEqual(used.context);
    }
    // The two verbs that undo: a posted invoice, and an entry keyed by hand.
    await asPerson(['doc', 'new', '--contact', 'Client Example', '--date', '2026-06-15', '--ref', 'd-2', '--line', `name=Mistake,price=30.00,account=${sales}`]);
    await asPerson(['post', 'd-2']);
    expect((await asPerson(['cancel', 'd-2'])).exitCode).toBe(0);
    const keyed = await root.query<{ id: string; company_id: string }>(
      `insert into entries (company_id, journal_id, entry_date, description)
       select c.id, c.miscellaneous_journal_id, date '2026-06-15', 'By hand' from companies c where c.name = 'Example One'
       returning id, company_id`,
    );
    const handId = keyed.rows[0]?.id as string;
    await root.query(
      `insert into entry_lines (entry_id, company_id, account_id, sequence, debit, credit)
       values ($1, $2, (select account_id from bank_accounts where id = $3), 10, 5, 0),
              ($1, $2, account_id_by_code($2, $4), 20, 0, 5)`,
      [handId, keyed.rows[0]?.company_id, bankAccount, sales],
    );
    const numbered = await root.query<{ number: string }>(`select number from post_entry($1)`, [handId]);
    expect((await asPerson(['reverse', numbered.rows[0]?.number as string])).exitCode).toBe(0);
    // A receivable line that names nobody, as an import brings it: suggested, then named.
    const anonymous = await root.query<{ id: string }>(
      `with e as (
         insert into entries (company_id, journal_id, entry_date, description)
         select c.id, c.miscellaneous_journal_id, date '2026-06-16', 'Imported' from companies c where c.name = 'Example One'
         returning id, company_id
       )
       insert into entry_lines (entry_id, company_id, account_id, sequence, name, debit, credit)
       select e.id, e.company_id,
              (select id from accounts where company_id = e.company_id and account_type = 'asset_receivable' order by code limit 1),
              10, 'Client Example, imported', 7, 0
         from e
       returning id, entry_id`,
    );
    const anonymousLine = anonymous.rows[0]?.id as string;
    await root.query(
      `insert into entry_lines (entry_id, company_id, account_id, sequence, debit, credit)
       select l.entry_id, l.company_id, account_id_by_code(l.company_id, $2), 20, 0, 7 from entry_lines l where l.id = $1`,
      [anonymousLine, sales],
    );
    await root.query(`select post_entry(entry_id) from entry_lines where id = $1`, [anonymousLine]);
    const suggested = await asPerson(['line', 'contacts', 'suggest', '--line', anonymousLine]);
    expect(suggested.data).toMatchObject({ count: 1, lines: [{ line_id: anonymousLine, side: 'debit' }] });
    expect(amountValue((suggested.data as { lines: Record<string, unknown>[] }).lines[0]?.['amount'])).toBe('7');
    expect((await asPerson(['line', 'contact', 'set', anonymousLine, 'Client Example'])).exitCode).toBe(0);
    // Left unnamed on purpose, then taken back (decision 0072).
    const unnamed = await root.query<{ id: string }>(
      `with e as (
         insert into entries (company_id, journal_id, entry_date, description)
         select c.id, c.miscellaneous_journal_id, date '2026-06-16', 'Imported' from companies c where c.name = 'Example One'
         returning id, company_id
       ), l as (
         insert into entry_lines (entry_id, company_id, account_id, sequence, name, debit, credit)
         select e.id, e.company_id,
                (select id from accounts where company_id = e.company_id and account_type = 'asset_receivable' order by code limit 1),
                10, 'Cash difference', 3, 0
           from e
         returning id, entry_id, company_id
       )
       insert into entry_lines (entry_id, company_id, account_id, sequence, debit, credit)
       select l.entry_id, l.company_id, account_id_by_code(l.company_id, $1), 20, 0, 3 from l
       returning (select id from l) as id`,
      [sales],
    );
    const unnamedLine = unnamed.rows[0]?.id as string;
    await root.query(`select post_entry(entry_id) from entry_lines where id = $1`, [unnamedLine]);
    expect((await asPerson(['line', 'unnamed', 'leave', unnamedLine, '--reason', 'A cash difference'])).exitCode).toBe(0);
    expect((await asPerson(['line', 'unnamed', 'undo', unnamedLine])).exitCode).toBe(0);
    // The named line against a credit of the same customer a little short: proposed, then matched with its difference (decision 0071).
    const short = await root.query<{ id: string }>(
      `with e as (
         insert into entries (company_id, journal_id, entry_date, description)
         select c.id, c.miscellaneous_journal_id, date '2026-06-17', 'Received' from companies c where c.name = 'Example One'
         returning id, company_id
       ), l as (
         insert into entry_lines (entry_id, company_id, account_id, sequence, name, debit, credit, contact_id)
         select e.id, e.company_id, (select account_id from entry_lines where id = $2), 10, 'Received', 0, 6.5,
                (select contact_id from entry_lines where id = $2)
           from e
         returning id, entry_id, company_id
       )
       insert into entry_lines (entry_id, company_id, account_id, sequence, debit, credit)
       select l.entry_id, l.company_id, account_id_by_code(l.company_id, $1), 20, 6.5, 0 from l
       returning (select id from l) as id`,
      [sales, anonymousLine],
    );
    const shortLine = short.rows[0]?.id as string;
    await root.query(`select post_entry(entry_id) from entry_lines where id = $1`, [shortLine]);
    const proposed = await asPerson(['line', 'combinations', 'suggest', '--contact', 'Client Example']);
    expect(proposed.data).toMatchObject({ proposals: [{ line_id: anonymousLine, line_ids: [shortLine] }] });
    expect(amountValue((proposed.data as { proposals: Record<string, unknown>[] }).proposals[0]?.['difference'])).toBe('0.5');
    expect((await asPerson(['line', 'differences', 'list'])).exitCode).toBe(0);
    const matched = await asPerson(['line', 'match', anonymousLine, shortLine, '--difference', 'rounding']);
    expect(matched.command).toBe('line match');
    expect(amountValue((matched.data as { matching: Record<string, unknown> }).matching['difference'])).toBe('0.5');

    // The analytic plan, and the result of each value of an axis.
    await root.query(`insert into analytic_axes (company_id, code, name) values ($1, 'PROJECT', 'Project')`, [keyed.rows[0]?.company_id]);
    expect((await asPerson(['analytic', 'axes'])).data).toMatchObject({ count: 1 });
    const byActivity = await asPerson(['analytic', 'report', '--axis', 'PROJECT', '--from', '2026-01-01', '--to', '2026-12-31']);
    expect(byActivity.exitCode).toBe(0);
    expect((byActivity.data as { values: unknown[] }).values).toEqual([]);

    // The books read back: the trial balance, a ledger, the journal book and
    // the aged balance, each the figures of the database, as text.
    const trial = await asPerson(['balance', '--from', '2026-01-01', '--to', '2026-12-31']);
    expect(trial.exitCode).toBe(0);
    const totals = (trial.data as { totals: { debit: string; credit: string } }).totals;
    expect(totals.debit).toMatch(/^\d+\.\d{2}$/);
    expect(totals.credit).toBe(totals.debit);
    const ledger = await asPerson(['ledger', sales, '--from', '2026-01-01', '--to', '2026-12-31']);
    expect((ledger.data as { count: number }).count).toBeGreaterThan(0);
    expect((ledger.data as { lines: { account_code: string }[] }).lines.every((l) => l.account_code === sales)).toBe(true);
    const missing = await asPerson(['ledger', 'no-such-account', '--from', '2026-01-01']);
    expect(missing.error).toMatchObject({ message: expect.stringContaining('not_found: no account no-such-account') });
    const book = await asPerson(['journal', '--from', '2026-01-01', '--to', '2026-12-31']);
    expect((book.data as { count: number }).count).toBeGreaterThan(0);
    const receivable = await asPerson(['aged', '--at', '2026-12-31']);
    expect(receivable.data).toMatchObject({ at: '2026-12-31', group: 'receivable' });
    expect((await asPerson(['aged', '--payable', '--at', '2026-12-31'])).data).toMatchObject({ group: 'payable' });
    expect((await asPerson(['aged', '--payable', '--receivable'])).error).toMatchObject({ kind: 'usage' });

    // The declarations of a period the company files on: the tax return in
    // the order its form is printed, and the statement of supplies to other
    // Member States. Both days are asked for.
    const declared = await root.query<{ from: string; to: string }>(
      `select to_char(s, 'YYYY-MM-DD') as from,
              to_char(s + make_interval(months => declaration_period_months(p)) - interval '1 day', 'YYYY-MM-DD') as to
         from companies c,
              lateral (select coalesce(filing_period(c.id, periodic_return_code(c.id)), 'month'::declaration_period) as p) v,
              lateral (select declaration_period_start(v.p, date '2026-06-01') as s) d
        where c.id = $1`,
      [keyed.rows[0]?.company_id],
    );
    const vatPeriod = declared.rows[0] as { from: string; to: string };
    const vat = await asPerson(['tax-return', '--from', vatPeriod.from, '--to', vatPeriod.to]);
    expect(vat.exitCode).toBe(0);
    expect(vat.data).toMatchObject({ period: vatPeriod, boxes: expect.any(Array) });
    expect((vat.data as { boxes: { amount: string }[] }).boxes.every((b) => /^-?\d+\.\d{2}$/.test(b.amount))).toBe(true);
    expect((await asPerson(['tax-return', '--from', vatPeriod.from])).error).toMatchObject({ kind: 'usage' });
    // `ekwo vat`, the former name of the command, is gone with 0.38.0. Run
    // outside asPerson, which would count it among the commands seen.
    const formerName = documentOf(
      await capture(() => run(['vat', '--from', vatPeriod.from, '--to', vatPeriod.to, '--json'], { fetchImpl: instance.fetchImpl, env, cwd })),
    );
    expect(formerName.error).toMatchObject({ kind: 'usage' });
    const ecsl = await asPerson(['ecsl', '--from', vatPeriod.from, '--to', vatPeriod.to]);
    expect(ecsl.exitCode).toBe(0);
    expect(ecsl.data).toMatchObject({ period: vatPeriod, lines: expect.any(Array), undeclarable_lines: expect.any(Number) });

    // The entries of the year written to a file another program reads. The
    // file is on disk, never in the document; a broken rule ends on 1.
    const books = { from: '2026-01-01', to: '2026-12-31' };
    const fecOut = join(cwd, 'entries.fec.txt');
    const fec = await asPerson(['export', 'fec', '--from', books.from, '--to', books.to, '--out', fecOut]);
    expect(fec.data).toMatchObject({ period: books, written_to: fecOut });
    expect(fec.exitCode).toBe((fec.data as { violations: unknown[] }).violations.length === 0 ? 0 : 1);
    expect((fec.data as { lines: number }).lines).toBeGreaterThan(0);
    expect(await readFile(fecOut, 'utf8')).not.toBe('');
    expect((await asPerson(['export', 'fec', '--from', books.from])).error).toMatchObject({ kind: 'usage' });
    expect((await asPerson(['export', 'sie', '--from', books.from, '--to', books.to])).error).toMatchObject({ kind: 'usage' });

    const kept = await root.query<{ currency_code: string }>(`select currency_code from companies where id = $1`, [keyed.rows[0]?.company_id]);
    const suenlaceOut = join(cwd, 'SUENLACE.DAT');
    const suenlaceArgs = ['export', 'suenlace', '--from', books.from, '--to', books.to, '--account-digits', '8', '--out', suenlaceOut];
    // The company there is the user's to name: never guessed.
    expect((await asPerson(suenlaceArgs)).error).toMatchObject({ kind: 'usage', message: expect.stringContaining('--company-code') });
    const suenlace = await asPerson([...suenlaceArgs, '--company-code', '1']);
    if (kept.rows[0]?.currency_code === SUENLACE_CURRENCY) {
      expect(suenlace.exitCode).toBe(0);
      expect(suenlace.data).toMatchObject({
        period: books,
        invoices: expect.any(Number),
        invoices_as_entries: expect.any(Array),
        violations: [],
        filename: 'SUENLACE.DAT',
        written_to: suenlaceOut,
      });
      const records = (await readFile(suenlaceOut, 'latin1')).split('\r\n').slice(0, -1);
      // A record per line of an entry, and per head and line of an invoice.
      expect(records.length).toBeGreaterThan(0);
      expect(records.every((r) => r.length === 254)).toBe(true);
    } else {
      expect(suenlace.error).toMatchObject({ kind: 'usage', message: expect.stringContaining('suenlace_currency') });
    }

    const asientosOut = join(cwd, 'asientos.txt');
    const asientos = await asPerson(['export', 'asientos', '--from', books.from, '--to', books.to, '--account-digits', '8', '--out', asientosOut]);
    expect(asientos.exitCode).toBe(0);
    expect(asientos.data).toMatchObject({
      period: books,
      currency: kept.rows[0]?.currency_code,
      invoices: expect.any(Number),
      invoices_as_entries: expect.any(Array),
      violations: [],
      written_to: asientosOut,
    });
    const asientosLines = (await readFile(asientosOut, 'latin1')).split('\r\n').slice(0, -1);
    expect(asientosLines.length).toBeGreaterThan(0);
    expect(asientosLines.every((l) => l.split('|').length === 17)).toBe(true);

    // The financial statements: the schemes the company can be presented
    // on, then one of them for the year, every line in the order it prints.
    const schemes = await asPerson(['financial-statement']);
    expect(schemes.exitCode).toBe(0);
    const statements = (schemes.data as { statements: { code: string; is_default: boolean }[] }).statements;
    expect(statements.length).toBeGreaterThan(0);
    const scheme = (statements.find((s) => s.is_default) ?? statements[0])?.code as string;
    const fiscal = { from: '2026-01-01', to: '2026-12-31' };
    const statement = await asPerson(['financial-statement', scheme, '--from', fiscal.from, '--to', fiscal.to]);
    expect(statement.exitCode).toBe(0);
    expect(statement.data).toMatchObject({ period: fiscal, statement_code: scheme, lines: expect.any(Array), unmapped_accounts: expect.any(Array) });
    expect((statement.data as { lines: { amount: string }[] }).lines.every((l) => /^-?\d+\.\d{2}$/.test(l.amount))).toBe(true);
    // Printed for a person: the heading, then every line under its code.
    const printed = await capture(() =>
      run(['financial-statement', scheme, '--from', fiscal.from, '--to', fiscal.to], { fetchImpl: instance.fetchImpl, env, cwd }),
    );
    expect(printed.exitCode).toBe(0);
    expect(printed.stdout).toContain(`${scheme} of Example One, ${fiscal.from} to ${fiscal.to}`);
    const first = (statement.data as { lines: { line_code: string }[] }).lines[0];
    if (first !== undefined) expect(printed.stdout).toContain(first.line_code);
    // Without --from, the first day of the year that holds --to: the same period.
    expect((await asPerson(['financial-statement', scheme, '--to', fiscal.to])).data).toMatchObject({ period: fiscal });
    expect((await asPerson(['financial-statement', scheme, 'extra', '--from', fiscal.from, '--to', fiscal.to])).error).toMatchObject({ kind: 'usage' });

    // Books from elsewhere: a balance on two accounts of the chart, rehearsed.
    const cash = await root.query<{ code: string }>(`select a.code from bank_accounts b join accounts a on a.id = b.account_id where b.id = $1`, [bankAccount]);
    const balance = join(cwd, 'balance.csv');
    await writeFile(balance, `account,debit,credit\n${cash.rows[0]?.code},10.00,\n${sales},,10.00\n`);
    const rehearsed = await asPerson(['import', 'trial-balance', balance, '--opening-date', '2026-01-01', '--allow-result-accounts', '--dry-run']);
    expect(rehearsed.exitCode).toBe(0);
    expect((rehearsed.data as { dry_run: boolean }).dry_run).toBe(true);

    // A proof: the hash of a file goes to a calendar, which here answers the
    // way a calendar does before it has a block — pending.
    const pendingAnswer = Uint8Array.from([
      0x00, 0x83, 0xdf, 0xe3, 0x0d, 0x2e, 0xf9, 0x0c, 0x8e, 0x16, 0x15,
      ...new TextEncoder().encode('https://calendar.test'),
    ]);
    const calendar = async (url: string): Promise<Response> =>
      url.endsWith('/digest') ? new Response(pendingAnswer, { status: 200 }) : new Response('', { status: 404 });
    const asProver = async (argv: string[]): Promise<OutputDocument> => {
      const captured = await capture(() =>
        run([...argv, '--json'], { fetchImpl: instance.fetchImpl, env, cwd, proofFetch: calendar }),
      );
      const document = documentOf(captured);
      if (document.error === undefined) expectData(document);
      seen.add(document.command.split(' ')[0] as string);
      return document;
    };
    const filed = join(cwd, 'annual-accounts.xml');
    await writeFile(filed, '<accounts>as deposited</accounts>');
    const year = await root.query<{ id: string }>(
      `select y.id from fiscal_years y join companies c on c.id = y.company_id where c.name = 'Example One' order by y.start_date limit 1`,
    );
    const stamped = await asProver(['proof', 'stamp', filed, '--year', year.rows[0]?.id as string, '--calendar', 'https://pool.test']);
    expect(stamped.data).toMatchObject({ already_proved: false, proof: { status: 'pending' } });
    const upgraded = await asProver(['proof', 'upgrade', '--upgrade-calendar', 'https://calendar.test']);
    expect(upgraded.data).toMatchObject({ checked: 1, completed: [] });
    const verified = await asProver(['proof', 'verify', filed, '--offline', '--out', join(cwd, 'annual-accounts.xml.ots')]);
    expect(verified.data).toMatchObject({ proved: false, check: { matches_file: true, pending: ['https://calendar.test'] } });
    // The electronic invoices sent: none, on a company that never turned the
    // module on — row level security answers with nothing, not with an error.
    expect((await asPerson(['einvoice', 'list'])).data).toMatchObject({ count: 0 });
    // The cards of the relationships: none either, on a company without the crm module.
    expect((await asPerson(['crm', 'search'])).data).toMatchObject({ count: 0 });
    // The deadlines of the contracts: none, on a company without the contracts module.
    expect((await asPerson(['contracts', 'deadlines'])).data).toMatchObject({ count: 0 });
    // A received Peppol file, read with no installation at all.
    const received = join(repoRoot, 'packages', 'formats', 'invoice-formats', 'peppol-ubl', 'test', 'fixtures', 'invoice-standard.xml');
    expect((await asProver(['peppol', 'validate', received])).data).toMatchObject({ valid: true });

    // A month closed and opened again: the lock date moved by an owner, once
    // --yes says the person keeping the books agreed — under --json there is
    // nobody to ask.
    expect((await asPerson(['close', 'month', '2026-01'])).error).toMatchObject({ kind: 'usage', name: 'confirmation_required' });
    const closedMonth = await asPerson(['close', 'month', '2026-01', '--yes']);
    expect(closedMonth.data).toMatchObject({ company: { lock_date: '2026-01-31' } });
    const reopenedMonth = await asPerson(['reopen', 'month', '2026-01', '--yes']);
    expect(reopenedMonth.data).toMatchObject({ company: { lock_date: '2025-12-31' }, previous_lock_date: '2026-01-31' });

    expect((await asPerson(['logout'])).data).toMatchObject({ signedOut: true });
    // The commands that install act as nobody, and carry no such field.
    expect((await json(['status'])).context).toBeUndefined();
  });

  it('help and version', async () => {
    const help = documentOf(await capture(() => run(['--help', '--json'])));
    expectData(help);
    expect((help.data as { commands: string[] }).commands).toEqual([...COMMANDS]);
    // The whole text, readable by a program: no escape code, every flag there.
    const usage = (help.data as { usage: string }).usage;
    expect(usage).not.toMatch(/\u001b/);
    expect(usage).toContain('--country <cc>');
    const version = documentOf(await capture(() => run(['--version', '--json'])));
    expect(version.command).toBe('version');
    expectData(version);
    expect((version.data as { version: string }).version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('writes nothing of its own on the standard output for ekwo mcp, which belongs to the protocol', async () => {
    let said = '';
    const captured = await capture(() =>
      run(['mcp', '--help'], { runMcp: (argv) => runStdio(argv, { log: (text) => void (said += text) }) }),
    );
    expect(captured.exitCode).toBe(0);
    expect(captured.stdout).toBe('');
    expect(said).toContain('--autopilot');
    seen.add('mcp');
  });

  it('left no command out', () => {
    expect([...seen].sort()).toEqual([...COMMANDS].sort());
  });

  it('keeps the prose off the standard output, and writes it all the same', async () => {
    const captured = await capture(() => run(['status', '--json', '--db-url', DB_URL], { connect }));
    expect(() => JSON.parse(captured.stdout) as unknown).not.toThrow();
    expect(captured.stderr).toContain('Schema');
    // Not a terminal: no colour, nothing redrawn in place.
    expect(captured.stdout + captured.stderr).not.toMatch(TERMINAL_TRICKS);
  });

  it('prints for a person by default, and no JSON', async () => {
    const captured = await capture(() => run(['module', 'list', '--db-url', DB_URL], { connect }));
    expect(captured.exitCode).toBe(0);
    expect(captured.stdout).toMatch(/code\s+name\s+version\s+schema\s+migrations\s+state/);
    expect(captured.stdout).not.toContain('"ok"');
  });

  it('answers a wrong call with code 2, in the same document', async () => {
    const unknownFlag = await capture(() => run(['status', '--json', '--colour', '--db-url', DB_URL], { connect }));
    expect(unknownFlag.exitCode).toBe(EXIT_USAGE);
    expect(documentOf(unknownFlag).error).toMatchObject({ kind: 'usage' });

    const unknownCommand = await capture(() => run(['eject', '--json']));
    expect(unknownCommand.exitCode).toBe(EXIT_USAGE);
    expect(documentOf(unknownCommand).error?.message).toContain('unknown command: eject');

    // Refused before any flag is read, so `--json` is taken as it was typed.
    const unknownShort = await capture(() => run(['status', '-x', '--json']));
    expect(unknownShort.exitCode).toBe(EXIT_USAGE);
    expect(documentOf(unknownShort).error).toMatchObject({ kind: 'usage', message: 'unknown option: -x' });

    // Nothing to connect with and nobody to ask: a wrong call, not a failure.
    const noConnection = await capture(() => run(['status', '--json'], { connect }));
    expect(noConnection.exitCode).toBe(EXIT_USAGE);
    expect(documentOf(noConnection).error).toMatchObject({ kind: 'usage', name: 'missing_input' });
  });

  it('answers a database that does not answer with code 1', async () => {
    const down = await capture(() =>
      run(['status', '--json', '--db-url', DB_URL], {
        connect: async () => {
          throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' });
        },
      }),
    );
    expect(down.exitCode).toBe(EXIT_ERROR);
    const document = documentOf(down);
    expect(document.error).toMatchObject({ kind: 'technical', message: 'connect ECONNREFUSED 127.0.0.1:5432' });
    expect(document.error?.sqlstate).toBeUndefined();
  });

  it('answers a refusal with code 3 from a command that ships today', async () => {
    // `enable_module()` refuses anybody who may not manage the company. The
    // CLI acts for whoever `--as-user` names, so naming a stranger is the
    // shortest way to have a shipped command refused by the schema itself.
    const stranger = await makeAuthUser(db, 'stranger@example.test');
    const first = (await listModules())[0]?.manifest.code as string;

    const refused = await capture(() =>
      run(['module', 'enable', first, '--company', 'Example One', '--as-user', stranger, '--json', '--db-url', DB_URL], {
        connect,
      }),
    );
    expect(refused.exitCode).toBe(EXIT_REFUSED);
    const document = documentOf(refused);
    expect(document.error?.kind).toBe('refusal');
    expect(document.error?.message).toBe('not_allowed: enabling a module on this company needs company.write');
    expect(document.error?.name).toBe('not_allowed');
    expect(document.error?.sqlstate).toBe('42501');
    expect(refused.stderr).toContain(document.error?.message as string);
  });
});

describe('a refusal of the database', () => {
  let pg: PGlite;
  let db: SqlClient;
  let companyId: string;
  let documentId: string;
  let said: string;

  beforeAll(async () => {
    pg = await freshDatabase();
    db = adapt(pg as unknown as Queryable, pg);
    const fx = await newCompany(pg, { country: HOME });
    companyId = fx.companyId;
    const customer = await newContact(pg, fx.companyId, { name: 'Client Example' });
    documentId = await newDocument(pg, fx.companyId, {
      docType: 'sale_invoice',
      number: 'INV-LOCKED',
      contactId: customer,
      date: '2026-03-15',
      lines: [{ unitPrice: 100, accountCode: roleOf(somePack, 'sales'), taxCode: null }],
    });
    await pg.query(`update companies set lock_date = date '2026-03-31' where id = $1`, [fx.companyId]);
    // What the database says, asked directly: the words the CLI has to repeat.
    said = await expectError(pg, 'select post_document($1)', [documentId]);
  });

  afterAll(async () => {
    await pg.close();
  });

  /**
   * No command that ships today can reach a locked period — the first verb
   * that books arrives with a later card of the epic. So the refusal is
   * provoked through `execute()`, the one function every command runs under,
   * by a handler that does what that verb will do: call `post_document()`.
   */
  const post = (argv: string[]): Promise<Captured> =>
    capture(() =>
      execute(parseArgs(argv), argv.includes('--json'), async () => {
        await db.query('select post_document($1)', [documentId]);
        setResult({ posted: documentId });
        return 0;
      }),
    );

  it('ends on code 3 and names the refusal, in a field of its own', async () => {
    const refused = await post(['post', '--json']);
    expect(refused.exitCode).toBe(EXIT_REFUSED);
    const document = documentOf(refused);
    expect(document.ok).toBe(false);
    expect(document.data).toBeUndefined();
    expect(document.error?.kind).toBe('refusal');
    expect(document.error?.name).toBe('period_locked');
    expect(document.error?.sqlstate).toMatch(/^[0-9A-Z]{5}$/);
  });

  it('repeats the database word for word, to a program and to a person', async () => {
    expect(said).toMatch(/^period_locked:/);
    const machine = await post(['post', '--json']);
    expect(documentOf(machine).error?.message).toBe(said);

    const person = await post(['post']);
    expect(person.exitCode).toBe(EXIT_REFUSED);
    expect(person.stdout).toBe('');
    expect(person.stderr).toContain(said);
  });

  it('moved no date and posted nothing to get there', async () => {
    const { rows } = await pg.query<{ date: string; entries: number }>(
      `select d.document_date::text as date,
              (select count(*)::int from entries e where e.document_id = d.id) as entries
         from documents d where d.id = $1`,
      [documentId],
    );
    expect(rows[0]).toEqual({ date: '2026-03-15', entries: 0 });
  });

  it('reads a policy that says no as a refusal too', async () => {
    const stranger = await newUser(pg, 'stranger@example.test');
    const refused = await capture(() =>
      execute(parseArgs(['post', '--json']), true, async () => {
        await asUser(pg, stranger, () =>
          db.query(`insert into contacts (company_id, name) values ($1, 'Nobody')`, [companyId]),
        );
        return 0;
      }),
    );
    expect(refused.exitCode).toBe(EXIT_REFUSED);
    expect(documentOf(refused).error).toMatchObject({ kind: 'refusal', sqlstate: '42501' });
  });
});

describe('telling the three apart', () => {
  it('reads the exit code off the error, never off its wording', () => {
    expect(classify(new UsageError('unknown option: --x')).exitCode).toBe(EXIT_USAGE);
    expect(classify(Object.assign(new Error('period_locked: closed'), { code: '55006' })).exitCode).toBe(EXIT_REFUSED);
    expect(classify(Object.assign(new Error('violates check constraint'), { code: '23514' })).exitCode).toBe(EXIT_REFUSED);
    // A sentence that starts like a refusal and did not come from the
    // database is not one: the name is kept, the code is not promoted.
    const local = classify(new Error('module_not_migrated: run `ekwo module migrate` first'));
    expect(local.exitCode).toBe(EXIT_ERROR);
    expect(local.error).toMatchObject({ kind: 'technical', name: 'module_not_migrated' });
    // The software failing is not the books refusing.
    expect(classify(Object.assign(new Error('relation "x" does not exist'), { code: '42P01' })).exitCode).toBe(EXIT_ERROR);
    expect(classify(Object.assign(new Error('terminating connection'), { code: '08006' })).exitCode).toBe(EXIT_ERROR);
  });
});

describe('questions', () => {
  it('never wait on a pipe: a prompt reached with nobody to answer is a wrong call', async () => {
    // Vitest's stdin is not a terminal, which is exactly an agent's shell.
    expect(process.stdin.isTTY).not.toBe(true);
    await expect(ask('Anything?')).rejects.toThrow(/missing_input/);
    await expect(askSecret('A secret?')).rejects.toThrow(/missing_input/);
    await expect(confirm('Sure?')).rejects.toThrow(/missing_input/);
    const asked = await capture(() =>
      execute(parseArgs(['demo']), false, async () => ((await confirm('Sure?')) ? 0 : 1)),
    );
    expect(asked.exitCode).toBe(EXIT_USAGE);
  });
});

describe('a table', () => {
  it('pads every column to its widest cell and aligns numbers on the right', async () => {
    const printed = await capture(async () => {
      table(
        [{ title: 'account' }, { title: 'balance', align: 'right' }],
        [
          ['400000', '1210.00'],
          ['70', '-1000.00'],
        ],
      );
      return 0;
    });
    expect(printed.stdout.split('\n').slice(0, 3)).toEqual([
      '  account   balance',
      '  400000    1210.00',
      '  70       -1000.00',
    ]);
  });
});
