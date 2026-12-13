/**
 * `ekwo status` and `ekwo doctor`, against a real installed schema.
 *
 * The doctor's job is to notice what the database cannot refuse on its own.
 * Each test breaks exactly one of those things and checks it is named.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyMigrations,
  applySeeds,
  bootstrap,
  doctor,
  KEYS_BEYOND_ISSUER,
  KEYS_BEYOND_ISSUER_BEFORE_MIGRATION,
  applyMigration,
  allModuleMigrations,
  listMigrations,
  listModules,
  status,
  syncSchemaVersion,
  type Migration,
  type SqlClient,
} from '../../packages/cli/src/index.js';
import { emptyDatabase, makeAuthUser, migrationsPath, seedPath } from './helpers.js';
import { somePack } from '../helpers/packs.js';

// The installation these tests bootstrap is in some country, named once.
const HOME = somePack.manifest.country;

let db: SqlClient;
let migrations: Migration[];
let userId: string;
let companyId: string;

beforeEach(async () => {
  ({ db } = await emptyDatabase());
  migrations = await listMigrations(migrationsPath);
  await applyMigrations(db, migrations);
  await applySeeds(db, seedPath);
  userId = await makeAuthUser(db, 'first@example.test');
  const result = await bootstrap(db, {
    organization: 'Example Group',
    country: HOME,
    company: 'Example One',
    fiscalYear: 2026,
    adminUserId: userId,
    bankAccount: { identifier: 'BE71 0961 2345 6769', scheme: 'iban', bic: 'GKCCBEBB', bankName: 'Banque Exemple' },
  });
  companyId = result.companyId;
});

afterEach(async () => {
  await db.close().catch(() => {});
});

describe('status', () => {
  it('reports the versions, the instance and the companies', async () => {
    await syncSchemaVersion(db);
    const report = await status(db, migrations);

    expect(report.schemaInstalled).toBe(true);
    expect(report.pending).toHaveLength(0);
    expect(report.unknown).toHaveLength(0);
    expect(report.appliedCount).toBe(migrations.length);
    expect(report.installedVersion).toBe(report.availableVersion);
    expect(report.admins).toBe(1);
    expect(report.instance?.organization_name).toBe('Example Group');
    expect(report.instance?.registered_at).toBeNull();

    expect(report.companies).toHaveLength(1);
    expect(report.companies[0]?.name).toBe('Example One');
    expect(report.companies[0]?.country).toBe(HOME);
    expect(report.companies[0]?.accounts).toBe(
      (somePack.charts.find((chart) => chart.is_default) ?? somePack.charts[0]!).accounts.length,
    );
    expect(report.companies[0]?.fiscalYears).toBe(1);
    // A fresh installation has nothing closed; `close_fiscal_year` is the
    // only thing that changes this number.
    expect(report.companies[0]?.closedFiscalYears).toBe(0);
  });

  it('says how often each company files each declaration', async () => {
    // What a reminder and any client offering "file the current period" read.
    // A company that has recorded nothing is printed as an absence rather than
    // filled in with a cadence nobody chose.
    const installed = await status(db, migrations);
    const first = installed.companies[0];
    expect(first?.returnPeriod).toBe(somePack.report?.period_default ?? null);
    // The former names of returnPeriod and taxScheme, until 0.38.0: the same values.
    expect(first?.vatPeriod).toBe(first?.returnPeriod);
    expect(first?.vatScheme).toEqual(first?.taxScheme);
    expect(first?.filingPeriods.map((f) => f.reportCode)).toEqual(
      somePack.report?.period_default === undefined ||
        somePack.report?.period_default === null
        ? []
        : [somePack.report.code],
    );

    // A cadence chosen against the country's own form, read back beside the
    // form it is about and not only as a column named after one of them.
    const filed = somePack.report!.periods.find((p) => p !== somePack.report!.period_default)!;
    const second = await bootstrap(db, {
      organization: 'Example Group',
      country: HOME,
      company: 'Example Two',
      fiscalYear: 2026,
      adminUserId: userId,
      returnPeriod: filed,
    });
    expect(second.returnPeriod).toBe(filed);
    expect(second.vatPeriod).toBe(filed);
    const report = await status(db, migrations);
    const company = report.companies.find((c) => c.name === 'Example Two');
    expect(company?.returnPeriod).toBe(filed);
    expect(company?.vatPeriod).toBe(filed);
    expect(company?.filingPeriods).toEqual([
      { reportCode: somePack.report!.code, reportName: somePack.report!.name, period: filed },
    ]);
  });

  it('shows the gap when a migration has not been applied', async () => {
    await db.query(
      'delete from supabase_migrations.schema_migrations where version = $1',
      [migrations[migrations.length - 1]?.version],
    );
    const report = await status(db, migrations);
    expect(report.pending).toHaveLength(1);
  });

  it('counts the modules, so an installation kept up to date is not "ahead"', async () => {
    // `ekwo migrate` applies the socle's migrations and the modules' into one
    // history. A gap computed against the socle alone reads the module
    // versions as history this release has no file for, and tells the operator
    // to upgrade a CLI that is already current — which is what `ekwo doctor`
    // did on a real project on 14 September 2026, one command after `ekwo
    // migrate` had put them there.
    const modules = allModuleMigrations(await listModules());
    expect(modules.length).toBeGreaterThan(0);
    for (const migration of modules) {
      await applyMigration(db, migration);
    }

    expect((await status(db, migrations)).unknown).toHaveLength(modules.length);
    const everything = [...migrations, ...modules];
    expect((await status(db, everything)).unknown).toHaveLength(0);
    expect((await status(db, everything)).pending).toHaveLength(0);

    const report = await doctor(db, everything);
    const gap = report.checks.find((c) => c.name === 'migrations');
    expect(gap?.severity).toBe('ok');
  });

  it('says so when nothing is installed at all', async () => {
    const { db: fresh } = await emptyDatabase();
    try {
      const report = await status(fresh, migrations);
      expect(report.schemaInstalled).toBe(false);
      expect(report.pending).toHaveLength(migrations.length);
    } finally {
      await fresh.close();
    }
  });
});

describe('doctor', () => {
  it('finds nothing wrong with a fresh installation', async () => {
    const report = await doctor(db, migrations);
    expect(report.problems, JSON.stringify(report.checks, null, 2)).toBe(0);
    expect(report.warnings, JSON.stringify(report.checks, null, 2)).toBe(0);
    expect(report.checks.map((c) => c.name)).toEqual([
      'migrations',
      'catalogue',
      'socle_schema',
      'ekwo_exposed',
      'row level security',
      'policies',
      'grants',
      'api keys over the API',
      'keys beyond their issuer',
      'company members',
      'instance administrators',
      'bank accounts',
      'bank statements',
      'posted entries',
      'audit trail',
    ]);
  });

  it('warns when PostgREST was never told to call the pre-request', async () => {
    // The migration sets `pgrst.db_pre_request` where it is allowed to, and a
    // managed project may refuse it. A key in `X-Ekwo-Api-Key` is then simply
    // never read, which is the kind of quiet nothing somebody discovers a
    // month later, so the doctor says it and gives the two statements.
    await db.query(`alter role authenticator reset pgrst.db_pre_request`);
    try {
      const report = await doctor(db, migrations);
      const check = report.checks.find((c) => c.name === 'api keys over the API');
      expect(check?.severity).toBe('warning');
      expect(check?.details?.[0]).toContain('pgrst.db_pre_request');
      expect(check?.details?.[0]).toContain('ekwo_pre_request');
      expect(report.problems).toBe(0);
    } finally {
      await db.query(
        `alter role authenticator set pgrst.db_pre_request = 'ekwo.ekwo_pre_request'`,
      );
    }
  });

  it('says where the socle lives, and whether the Data API serves ekwo where it can tell', async () => {
    // The socle is in `ekwo` (decision 0090), and the exposed schemas are a
    // setting of the project this connection cannot read: nothing to report
    // but the line to check, which judges nothing.
    const before = await doctor(db, migrations);
    expect(before.checks.find((c) => c.name === 'socle_schema')?.data).toEqual({ schema: 'ekwo' });
    const unknown = before.checks.find((c) => c.name === 'ekwo_exposed');
    expect(unknown?.severity).toBe('ok');
    expect(unknown?.details?.[0]).toContain('Exposed schemas');

    // A stack that carries the setting on `authenticator` is read.
    await db.query(`alter role authenticator set pgrst.db_schemas = 'public, graphql_public'`);
    try {
      const missing = (await doctor(db, migrations)).checks.find((c) => c.name === 'ekwo_exposed');
      expect(missing?.severity).toBe('problem');
      expect(missing?.data).toEqual({ exposed: false, schemas: ['public', 'graphql_public'] });
      expect(missing?.details?.[0]).toContain('"ekwo"');

      await db.query(`alter role authenticator set pgrst.db_schemas = 'public, ekwo'`);
      const served = (await doctor(db, migrations)).checks.find((c) => c.name === 'ekwo_exposed');
      expect(served?.severity).toBe('ok');
      expect(served?.data).toEqual({ exposed: true, schemas: ['public', 'ekwo'] });
    } finally {
      await db.query(`alter role authenticator reset pgrst.db_schemas`);
    }
  });

  it('warns about a company with no bank account, and never fails on it', async () => {
    await db.query('delete from bank_accounts where company_id = $1', [companyId]);
    const report = await doctor(db, migrations);
    const check = report.checks.find((c) => c.name === 'bank accounts');
    expect(check?.severity).toBe('warning');
    expect(check?.details).toContain('Example One');
    // A company without a bank account is incomplete, not broken: `ekwo doctor`
    // exits 1 on a problem and 0 on warnings, and this must stay on the 0 side.
    expect(report.problems).toBe(0);
    expect(report.warnings).toBeGreaterThan(0);
  });

  it('names a trigger of the audit trail that the owner switched off', async () => {
    // Nothing in the schema can stop the owner of `audit_log` from disabling
    // its triggers. The doctor can refuse to call the trail sound while one is.
    await db.exec(`alter table audit_log disable trigger audit_log_append_only`);
    try {
      const report = await doctor(db, migrations);
      const check = report.checks.find((c) => c.name === 'audit trail');
      expect(check?.severity).toBe('problem');
      expect(check?.details).toEqual([
        'trigger audit_log_append_only on audit_log is disabled: turn it back on with `alter table audit_log enable trigger audit_log_append_only`',
      ]);
    } finally {
      await db.exec(`alter table audit_log enable trigger audit_log_append_only`);
    }
  });

  it('names a table that was added without row level security', async () => {
    await db.exec('create table forgotten (id uuid primary key, company_id uuid);');
    const report = await doctor(db, migrations);
    const check = report.checks.find((c) => c.name === 'row level security');
    expect(check?.severity).toBe('problem');
    expect(check?.details).toContain('forgotten');
    expect(report.problems).toBeGreaterThan(0);
  });

  it('names a table protected by row level security and no policy', async () => {
    await db.exec(`
      create table locked_out (id uuid primary key);
      alter table locked_out enable row level security;
    `);
    const report = await doctor(db, migrations);
    const check = report.checks.find((c) => c.name === 'policies');
    expect(check?.severity).toBe('problem');
    expect(check?.details).toContain('locked_out');
  });

  it('names a membership whose user has been deleted', async () => {
    // company_members has no foreign key to auth.users on purpose: inviting
    // someone before they have an account is a normal thing to want. This is
    // where that choice is paid for, and it is a warning, not a failure.
    const ghost = await makeAuthUser(db, 'ghost@example.test');
    await db.query('insert into company_members (company_id, user_id, role) values ($1, $2, $3)', [
      companyId,
      ghost,
      'accountant',
    ]);
    await db.query('delete from auth.users where id = $1', [ghost]);

    const report = await doctor(db, migrations);
    const check = report.checks.find((c) => c.name === 'company members');
    expect(check?.severity).toBe('warning');
    expect(check?.summary).toContain('1 membership row');
    expect(check?.details?.[0]).toContain(ghost);
    expect(report.problems).toBe(0);
  });

  it('names a key whose list goes beyond what its issuer holds today', async () => {
    // A key holds a capability only while the person who issued it still does
    // (`key_holds()`, `20260930103815`). Four keys: one within its issuer's
    // preset, one beyond it, one whose issuer left, one the installation
    // issued — and a withdrawn one, which reaches nothing and is not news.
    const viewer = await makeAuthUser(db, 'viewer@example.test');
    const gone = await makeAuthUser(db, 'gone@example.test');
    await db.query(`insert into company_members (company_id, user_id, role) values ($1, $2, 'viewer')`, [
      companyId,
      viewer,
    ]);
    const key = async (name: string, capabilities: string[], createdBy: string | null, revoked = false) =>
      db.query(
        `insert into api_keys (company_id, name, prefix, key_hash, capabilities, created_by, revoked_at)
         values ($1, $2, $3, md5($2), $4::text[], $5, case when $6 then now() end)`,
        [companyId, name, name.slice(0, 6), capabilities, createdBy, revoked],
      );
    await key('within', ['documents.read'], viewer);
    await key('beyond', ['documents.read', 'documents.write', 'entries.post'], viewer);
    await key('orphan', ['documents.read'], gone);
    await key('installation', ['company.write'], null);
    await key('withdrawn', ['company.write'], viewer, true);

    const report = await doctor(db, migrations);
    const check = report.checks.find((c) => c.name === 'keys beyond their issuer');
    expect(check?.severity).toBe('warning');
    expect(check?.summary).toContain('2 live key(s)');
    expect(check?.details?.[0]).toContain('Example One: beyond (beyond…)');
    expect(check?.details?.[0]).toContain(`issued by ${viewer} — beyond: documents.write, entries.post`);
    expect(check?.details?.[1]).toContain('orphan');
    expect(check?.details?.[1]).toContain('who is no longer a member — beyond: documents.read');
    expect(report.problems).toBe(0);

    // The query that runs on a database without the migration gives the same
    // answer as the view, on the same rows: one rule, two spellings, held
    // together here.
    const fromView = await db.query(KEYS_BEYOND_ISSUER);
    const fromTables = await db.query(KEYS_BEYOND_ISSUER_BEFORE_MIGRATION);
    expect(fromTables).toEqual(fromView);
    expect(fromView).toHaveLength(2);
  });

  it('names a migration that has not been applied', async () => {
    await db.query('delete from supabase_migrations.schema_migrations where version = $1', [
      migrations[0]?.version,
    ]);
    const report = await doctor(db, migrations);
    const check = report.checks.find((c) => c.name === 'migrations');
    expect(check?.severity).toBe('problem');
    expect(check?.details?.[0]).toBe(migrations[0]?.file);
  });

  it('names a bank statement that does not tie to its lines', async () => {
    const account = await db.query<{ id: string }>(
      `insert into bank_accounts (company_id, name, iban, currency_code)
       values ($1, 'Current', 'BE68539007547034', 'EUR') returning id`,
      [companyId],
    );
    await db.query(
      `insert into bank_statements (company_id, bank_account_id, statement_date,
                                    balance_start, balance_end_declared, balance_end_computed)
       values ($1, $2, date '2026-03-31', 0, 1000, 900)`,
      [companyId, account[0]?.id],
    );

    const report = await doctor(db, migrations);
    const check = report.checks.find((c) => c.name === 'bank statements');
    expect(check?.severity).toBe('warning');
    expect(check?.details?.[0]).toContain('declared 1000.00');
  });

  it('says when an installation has no administrator left', async () => {
    await db.query('delete from instance_admins');
    const report = await doctor(db, migrations);
    const check = report.checks.find((c) => c.name === 'instance administrators');
    expect(check?.severity).toBe('warning');
    expect(check?.summary).toContain('nobody can create a company');
  });
});

/**
 * The privileges, which are the half of access control that row level security
 * does not cover and that nothing else in this file would notice.
 *
 * These four break a live database in the four ways an installation drifts: a
 * grant the schema declared and the database lost, a table opened to the
 * anonymous role, a verb given to a signed-in user that no policy will ever
 * accept, and a default privilege put back by hand.
 */
describe('doctor: the privileges the schema declares', () => {
  it('is content with an installation the migrations built', async () => {
    const report = await doctor(db, migrations);
    const check = report.checks.find((c) => c.name === 'grants');
    expect(check?.severity, JSON.stringify(check, null, 2)).toBe('ok');
    expect(check?.summary).toContain('ekwo');
  });

  it('fails on a grant that is missing, and names the table and the role', async () => {
    await db.exec('revoke insert on table documents from authenticated;');
    const report = await doctor(db, migrations);
    const check = report.checks.find((c) => c.name === 'grants');
    expect(check?.severity).toBe('problem');
    expect(check?.details?.join('\n')).toContain('ekwo.table documents: authenticated is missing insert');
    expect(report.problems).toBeGreaterThan(0);
  });

  it('fails on a table opened to the anonymous role', async () => {
    await db.exec('grant select on table entries to anon;');
    const report = await doctor(db, migrations);
    const check = report.checks.find((c) => c.name === 'grants');
    expect(check?.severity).toBe('problem');
    expect(check?.details?.join('\n')).toContain('ekwo.table entries: anon holds an extra select');
  });

  it('warns about a signed-in user who gained a verb no policy accepts', async () => {
    await db.exec('grant delete on table currencies to authenticated;');
    const report = await doctor(db, migrations);
    const check = report.checks.find((c) => c.name === 'grants');
    expect(check?.severity).toBe('warning');
    expect(check?.details?.join('\n')).toContain('ekwo.table currencies: authenticated holds an extra delete');
    expect(report.problems).toBe(0);
  });

  it('warns about a default privilege somebody put back', async () => {
    await db.exec('alter default privileges in schema ekwo grant select on tables to anon;');
    const report = await doctor(db, migrations);
    const check = report.checks.find((c) => c.name === 'grants');
    expect(check?.severity).toBe('warning');
    expect(check?.details?.join('\n')).toContain('a default privilege still stands');
  });
});
