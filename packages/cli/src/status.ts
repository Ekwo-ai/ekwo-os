/**
 * `ekwo status` — what is installed, against what this CLI carries.
 *
 * Two versions matter and they are not the same thing. `instance.schema_version`
 * is what the installation believes it runs; `ekwo_schema_version()` is what
 * the migrations actually define. They diverge when a migration bumped the
 * function but nothing wrote it back onto the row, which is precisely the case
 * `ekwo migrate` closes.
 */

import { nameOnSchema } from '@ekwo-ai/core';
import type { Migration } from './migrations.js';
import { migrationGap } from './migrations.js';
import { readInstance, type InstanceRow } from './registry.js';
import { socleSchemaOf } from './socle.js';
import type { SqlClient } from './sql.js';
import { scalar } from './sql.js';

export interface CompanySummary {
  name: string;
  country: string;
  accounts: number;
  entries: number;
  fiscalYears: number;
  /** How many of them are closed. `ekwo status` prints the open ones. */
  closedFiscalYears: number;
  /** Version of the country pack this company copied, from `company_packs`. */
  packVersion: string | null;
  /** Chart of accounts this company keeps its books on. */
  chartCode: string | null;
  /**
   * How often the company files its periodic return, or null when it has not
   * been recorded. Printed as "filing cadence not recorded" rather than filled
   * in with a plausible one: this is the answer a reminder and a client that
   * offers "file the current period" read.
   */
  returnPeriod: string | null;
  /** @deprecated The former name of `returnPeriod`, the same value; removed in 0.38.0. */
  vatPeriod: string | null;
  /**
   * How often this company files each declaration it is subject to, by the
   * code of the form, with the name the pack gives it.
   *
   * `returnPeriod` above is one entry of this — the periodic return — kept because
   * it is published. A company files its return and its recapitulative
   * statement on cadences of their own, and printing only the first is how a
   * lawful monthly statement from a quarterly filer looks like a mistake.
   */
  filingPeriods: { reportCode: string; reportName: string | null; period: string }[];
  /**
   * The VAT scheme the company has recorded for today, or null when it has
   * recorded none — which is not an error, and is printed as "not recorded"
   * rather than guessed. The scheme is what decides which forms it files.
   */
  taxScheme: { code: string; name: string; since: string } | null;
  /** @deprecated The former name of `taxScheme`, the same value; removed in 0.38.0. */
  vatScheme: { code: string; name: string; since: string } | null;
  /**
   * The payments on account its scheme asks for in the next three months,
   * by the form they are paid on account of. Empty without a scheme, or
   * without instalments.
   */
  instalments: { reportCode: string; month: string; dueDate: string | null; sequence: number }[];
  /**
   * Links onto this company's documents that still answer: not withdrawn, and
   * not past their expiry. It is here because it is the one thing about an
   * installation that is reachable without signing in, and an operator looking
   * at `ekwo status` should be able to see how many doors are open.
   */
  liveShares: number;
}

/** A country pack loaded in this installation. */
export interface PackStatus {
  country: string;
  name: string;
  version: string;
  /** Charts this pack offers, the default one marked. */
  charts: { code: string; name: string; isDefault: boolean }[];
  certificationStatus: string;
  certifiedBy: string | null;
  certifiedAt: string | null;
  /** The structured invoice this country expects, from its pack. Null if it says nothing. */
  einvoiceProfile: string | null;
}

export interface Status {
  schemaInstalled: boolean;
  /** Version recorded on the instance row. */
  installedVersion: string | null;
  /** Version the applied migrations define. */
  availableVersion: string | null;
  appliedCount: number;
  pending: Migration[];
  unknown: string[];
  /** Another product's rows in the same history — informative only. */
  foreign: string[];
  instance: InstanceRow | undefined;
  admins: number;
  companies: CompanySummary[];
  /** What `country_packs` holds: the version each pack is loaded at. */
  packs: PackStatus[];
}

export async function status(db: SqlClient, migrations: Migration[]): Promise<Status> {
  const socle = await socleSchemaOf(db);
  const schemaInstalled =
    (await scalar<boolean>(
      db,
      `select exists (
         select 1 from information_schema.tables
          where table_schema = $1 and table_name = 'instance'
       )`,
      [socle],
    )) === true;

  const gap = await migrationGap(db, migrations);

  if (!schemaInstalled) {
    return {
      schemaInstalled: false,
      installedVersion: null,
      availableVersion: null,
      appliedCount: gap.applied.length,
      pending: gap.pending,
      unknown: gap.unknown,
      foreign: gap.foreign,
      instance: undefined,
      admins: 0,
      companies: [],
      packs: [],
    };
  }

  const instance = await readInstance(db);
  const availableVersion = (await scalar<string>(db, 'select ekwo_schema_version()')) ?? null;
  const admins = Number((await scalar<string>(db, 'select count(*)::text from instance_admins')) ?? '0');
  // The forms are read under the name the installation's schema gives them:
  // `tax_report_templates` below 0.37.0.
  const forms = nameOnSchema(availableVersion, 'tables', 'tax_return_forms');

  const companies = await db.query<{
    id: string;
    name: string;
    country: string;
    accounts: string;
    entries: string;
    fiscal_years: string;
    closed_fiscal_years: string;
    pack_version: string | null;
    chart_code: string | null;
    vat_period: string | null;
    filing_periods: { report_code: string; report_name: string | null; period: string }[] | null;
    live_shares: string;
  }>(
    `select c.id::text as id,
            c.name,
            c.country,
            filing_period(c.id, periodic_return_code(c.id))::text as vat_period,
            (select coalesce(jsonb_agg(jsonb_build_object(
                      'report_code', f.report_code,
                      'report_name', t.name,
                      'period', f.period)
                    order by t.is_periodic_return desc nulls last, f.report_code), '[]'::jsonb)
               from company_filing_periods f
               left join ${forms} t
                 on t.country = c.fiscal_country and t.code = f.report_code
              where f.company_id = c.id) as filing_periods,
            (select count(*) from accounts a where a.company_id = c.id)::text as accounts,
            (select count(*) from entries e where e.company_id = c.id)::text as entries,
            (select count(*) from fiscal_years f where f.company_id = c.id)::text as fiscal_years,
            (select count(*) from fiscal_years f where f.company_id = c.id and f.is_closed)::text as closed_fiscal_years,
            (select count(*) from document_shares s
              where s.company_id = c.id and s.revoked_at is null
                and (s.expires_at is null or s.expires_at > now()))::text as live_shares,
            (select p.version from company_packs p
              where p.company_id = c.id and p.country = c.country) as pack_version,
            (select p.chart_code from company_packs p
              where p.company_id = c.id and p.country = c.country) as chart_code
       from companies c
      order by c.name`,
  );

  // The scheme and the instalments, on an installation whose schema has them:
  // `ekwo status` also reads an installation that has not been upgraded yet.
  const schemes = new Map<string, { code: string; name: string; since: string }>();
  const instalments = new Map<string, { reportCode: string; month: string; dueDate: string | null; sequence: number }[]>();
  if ((await scalar<boolean>(db, `select to_regclass($1) is not null`, [`${socle}.company_vat_schemes`])) === true) {
    const recorded = await db.query<{ company_id: string; code: string; name: string; since: string }>(
      `select g.company_id::text, s.code, s.name, g.valid_from::text as since
         from company_vat_schemes g
         join vat_schemes s on s.country = g.country and s.code = g.scheme_code
        where g.valid_from = (select max(o.valid_from) from company_vat_schemes o
                               where o.company_id = g.company_id and o.valid_from <= current_date)`,
    );
    for (const row of recorded) schemes.set(row.company_id, { code: row.code, name: row.name, since: row.since });
    for (const companyId of schemes.keys()) {
      const due = await db.query<{ report_code: string; period_start: string; due_date: string | null; instalment: number }>(
        `select report_code, period_start::text, due_date::text, instalment
           from upcoming_filings($1, current_date, (current_date + interval '3 months')::date)
          where instalment is not null`,
        [companyId],
      );
      instalments.set(
        companyId,
        due.map((row) => ({ reportCode: row.report_code, month: row.period_start.slice(0, 7), dueDate: row.due_date, sequence: row.instalment })),
      );
    }
  }

  const packs = await db.query<{
    country: string;
    name: string;
    version: string;
    certification_status: string;
    certified_by: string | null;
    certified_at: string | null;
    einvoice_profile: string | null;
  }>(
    `select p.country, p.name, p.version, p.certification_status::text, p.certified_by,
            p.certified_at::text, d.einvoice_profile
       from country_packs p
       left join country_defaults d on d.country = p.country
      order by p.country`,
  );

  const charts = await db.query<{
    country: string;
    code: string;
    name: string;
    is_default: boolean;
  }>('select country, code, name, is_default from chart_templates order by country, is_default desc, code');

  return {
    schemaInstalled: true,
    installedVersion: instance?.schema_version ?? null,
    availableVersion,
    appliedCount: gap.applied.length,
    pending: gap.pending,
    unknown: gap.unknown,
    foreign: gap.foreign,
    instance,
    admins,
    companies: companies.map((c) => ({
      name: c.name,
      country: c.country,
      accounts: Number(c.accounts),
      entries: Number(c.entries),
      fiscalYears: Number(c.fiscal_years),
      closedFiscalYears: Number(c.closed_fiscal_years),
      packVersion: c.pack_version,
      chartCode: c.chart_code,
      returnPeriod: c.vat_period,
      vatPeriod: c.vat_period,
      filingPeriods: (c.filing_periods ?? []).map((row) => ({
        reportCode: row.report_code,
        reportName: row.report_name,
        period: row.period,
      })),
      taxScheme: schemes.get(c.id) ?? null,
      vatScheme: schemes.get(c.id) ?? null,
      instalments: instalments.get(c.id) ?? [],
      liveShares: Number(c.live_shares),
    })),
    packs: packs.map((p) => ({
      country: p.country,
      name: p.name,
      version: p.version,
      certificationStatus: p.certification_status,
      certifiedBy: p.certified_by,
      certifiedAt: p.certified_at,
      einvoiceProfile: p.einvoice_profile,
      charts: charts
        .filter((c) => c.country === p.country)
        .map((c) => ({ code: c.code, name: c.name, isDefault: c.is_default })),
    })),
  };
}

/**
 * Writes the version the migrations define back onto the instance row.
 *
 * Called at the end of `ekwo migrate`, so `status` stops disagreeing with
 * itself. It is the only place the CLI writes `schema_version`.
 */
export async function syncSchemaVersion(db: SqlClient): Promise<string | undefined> {
  const version = await scalar<string>(db, 'select ekwo_schema_version()');
  if (version === undefined) return undefined;
  await db.query('update instance set schema_version = $1 where id = 1', [version]);
  return version;
}
