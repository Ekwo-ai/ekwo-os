/**
 * The compiler: a pack in, one seed file out.
 *
 * The SQL is a build artefact, like `docs/schema.md`. The source is the pack,
 * the output is committed so that `supabase db push` and `psql -f` install a
 * country without this CLI ever running, and `ekwo pack check` refuses an
 * output that is no longer what its pack says. The order of every row is
 * fixed here, so the same pack always compiles to the same bytes.
 *
 * Every insert **upserts on the template tables and on nothing else**. The
 * seeds used to say `on conflict do nothing`, which meant an instance
 * installed last month never received a single pack change — not even for a
 * company created afterwards, since a company copies the templates at
 * install. A template is reference data and a seed is allowed to re-state it;
 * a row that belongs to a company is never touched here, and moving a company
 * from one pack version to the next is `ekwo pack upgrade`, still to come, which
 * shows the diff first.
 *
 * What an upsert cannot do is remove: a template dropped from a pack stays in
 * the database. That is the rule anyway — nothing is ever deleted from a
 * pack, an account is deprecated and a tax gets a `valid_to`.
 */

import { describeCertification } from './certification.js';
import { finalCloseOf, otherComprehensiveIncomeOf, sourcesOf, taxPayeeOf, type FrameworkPack, type Pack, type PackEvidence, type PackLabels, type PackReport, type PackSource, type PackStatement, type PackTax } from './read.js';
import { compileCorporateTaxSection } from './corporate-tax.js';
import { compileTurnoverTaxSection } from './turnover-tax.js';
import { compileVatSchemesSection } from './vat-schemes.js';
import { compileAnalysis, compileFrameworkAnalysis } from './analysis.js';

/**
 * Which number each pack's compiled seed carries, by slug.
 *
 * **The number is the pack's own, and a number that has shipped never moves.**
 * The seeds are applied in file-name order and are listed by name in
 * `supabase/config.toml`, so a release that renamed one would rename a file an
 * installation already holds — harmless, because the seeds upsert, and
 * inexplicable to whoever reads the list a year later.
 *
 * It used to be the pack's rank in the alphabetical list of slugs, which is
 * stable exactly until a country is added in the middle of it: inserting `ee`
 * between `be` and `fr` moved France and Luxembourg one place each. So a pack
 * **declares** its number, in `seed_sequence`, and nothing here sorts anything.
 */
export function seedFileNames(
  allSlugs: readonly string[],
  sequences: ReadonlyMap<string, number>,
): Map<string, string> {
  const names = new Map<string, string>();
  const taken = new Map<number, string>();

  for (const slug of allSlugs) {
    const own = sequences.get(slug);
    if (own === undefined) {
      throw new Error(`seed_sequence_missing: packs/${slug} declares no seed_sequence`);
    }
    const other = taken.get(own);
    if (other !== undefined) {
      throw new Error(
        `seed_sequence_conflict: packs/${other} and packs/${slug} both declare ${own}`,
      );
    }
    taken.set(own, slug);
    names.set(slug, `${own}_pack_${slug}.sql`);
  }

  return names;
}

/** `packs/be` → `10_pack_be.sql`, `packs/ee` → `13_pack_ee.sql`. */
export function seedFileName(
  slug: string,
  allSlugs: readonly string[],
  sequences: ReadonlyMap<string, number>,
): string {
  const file = seedFileNames(allSlugs, sequences).get(slug);
  if (file === undefined) throw new Error(`unknown_pack: ${slug}`);
  return file;
}

export function compilePack(pack: Pack): string {
  const { manifest } = pack;
  const country = manifest.country;
  const out: string[] = [];

  out.push(...header(pack));
  out.push(...reference(pack));
  out.push(...manifestRow(pack, country));
  out.push(...charts(pack, country));
  out.push(...accounts(pack, country));
  out.push(...journals(pack, country));
  out.push(...taxes(pack, country));
  out.push(...postings(pack, country));
  out.push(...classifications(pack, country));
  for (const report of pack.reports) out.push(...taxReport(pack, report, country));
  if (pack.turnoverTax !== null) out.push(...compileTurnoverTaxSection(pack.turnoverTax, country));
  if (pack.vatSchemes !== null) out.push(...compileVatSchemesSection(pack.vatSchemes, country));
  out.push(...statements(pack.statements, pack.labels, country));
  out.push(...compileAnalysis(pack.analysis, country));
  out.push(...defaults(pack, country));
  out.push(...documentRules(pack, country));
  out.push(...finalClose(pack, country));
  out.push(...otherComprehensiveIncome(pack, country));
  out.push(...fxUnrealised(pack, country));
  out.push(...territoryRequired(pack, country));
  out.push(...numberShape(pack, country));
  out.push(...taxPayee(pack, country));

  return `${out.join('\n')}\n`;
}

/**
 * The country data of one module, for one pack:
 * `supabase/seed/modules/fixed_assets/10_pack_be.sql`.
 *
 * It is a seed of its own, under the module's own folder, and deliberately not
 * part of the pack seed. The pack seed is applied by every installation;
 * `fixed_assets.category_templates` does not exist on one that does not carry
 * the module, and a seed that half fails is a seed nobody can re-run. So the
 * module migration runner applies these, and only for the modules it installed.
 *
 * The numbering is the pack's own — `10_pack_be`, `13_pack_ee` — so the file
 * of a country is recognisable wherever it sits.
 */
export function moduleSeedFileName(
  slug: string,
  allSlugs: readonly string[],
  sequences: ReadonlyMap<string, number>,
): string {
  return seedFileName(slug, allSlugs, sequences);
}

/**
 * `packs/<cc>/fixed_assets.json` → the two reference tables of the fixed
 * assets module.
 *
 * Returns `undefined` when the pack says nothing about fixed assets, which is
 * not a gap to fill: `fixed_assets.generate_schedule` refuses by name where it needs
 * a prorata convention nobody has declared, rather than taking another
 * country's.
 */
export function compileFixedAssetsSeed(pack: Pack): string | undefined {
  const fixedAssets = pack.fixedAssets;
  if (fixedAssets === null) return undefined;
  const country = pack.manifest.country;

  const out: string[] = [
    `-- Ekwo OS — ${pack.manifest.name}: how this country depreciates and derecognises a fixed asset.`,
    '--',
    `-- Generated from packs/${pack.slug}/fixed_assets.json at version ${pack.manifest.version}, do not edit.`,
    `-- Change the pack and run \`ekwo pack build ${pack.slug}\`; \`ekwo pack check --all\``,
    '-- refuses a seed that is not the exact output of its pack, and the CI runs it.',
    '--',
    '-- Applied by the module migration runner — `ekwo migrate`, or `ekwo module',
    '-- migrate` — and never by the socle seed step: these tables exist only on an',
    '-- installation that carries the fixed assets module.',
    '--',
    '-- The accounts a disposal lands on are not here. They are roles of the chart,',
    '-- in `country_defaults`, written by the pack seed beside every other role.',
    '',
    'insert into fixed_assets.country_rules',
    '  (country, prorata_straight_line, prorata_declining, day_count,',
    '   declining_cap_percent, declining_switch_to_linear, disposal_style, legal_reference)',
    'values',
    `  (${text(country)}, ${text(fixedAssets.prorata_straight_line)}, ${text(fixedAssets.prorata_declining)}, ` +
      `${text(fixedAssets.day_count)}, ${orNull(fixedAssets.declining_cap_percent, number)}, ` +
      `${bool(fixedAssets.declining_switch_to_linear)}, ${text(fixedAssets.disposal_style)}, ` +
      `${text(fixedAssets.legal_reference)})`,
    'on conflict (country) do update set',
    '  prorata_straight_line      = excluded.prorata_straight_line,',
    '  prorata_declining          = excluded.prorata_declining,',
    '  day_count                  = excluded.day_count,',
    '  declining_cap_percent      = excluded.declining_cap_percent,',
    '  declining_switch_to_linear = excluded.declining_switch_to_linear,',
    '  disposal_style             = excluded.disposal_style,',
    '  legal_reference            = excluded.legal_reference;',
    '',
  ];

  if (fixedAssets.categories.length === 0) return `${out.join('\n')}\n`;

  const values = [...fixedAssets.categories]
    .sort((a, b) => a.sequence - b.sequence || (a.code < b.code ? -1 : 1))
    .map(
      (c) =>
        `    (${text(country)}, ${text(c.code)}, ${text(c.name)}, ${json(c.name_i18n)}, ` +
        `${text(c.method)}, ${number(c.duration_months)}, ${orNull(c.coefficient, number)}, ` +
        `${text(c.prorata)}, ${text(c.account_type)}, ${number(c.sequence)}, ` +
        `${text(c.legal_reference)})`,
    );

  out.push(
    'insert into fixed_assets.category_templates',
    '  (country, code, name, name_i18n, method, duration_months, coefficient,',
    '   prorata, account_type, sequence, legal_reference)',
    'select v.country::char(2), v.code, v.name, v.name_i18n::jsonb,',
    '       v.method::fixed_assets.depreciation_method, v.duration_months::integer,',
    '       v.coefficient::numeric, v.prorata::fixed_assets.prorata_rule,',
    '       v.account_type::account_type, v.sequence::integer, v.legal_reference',
    '  from (values',
    values.join(',\n'),
    '  ) as v (country, code, name, name_i18n, method, duration_months, coefficient,',
    '          prorata, account_type, sequence, legal_reference)',
    'on conflict (country, code) do update set',
    '  name            = excluded.name,',
    '  name_i18n       = excluded.name_i18n,',
    '  method          = excluded.method,',
    '  duration_months = excluded.duration_months,',
    '  coefficient     = excluded.coefficient,',
    '  prorata         = excluded.prorata,',
    '  account_type    = excluded.account_type,',
    '  sequence        = excluded.sequence,',
    '  legal_reference = excluded.legal_reference;',
    '',
  );
  return `${out.join('\n')}\n`;
}

/**
 * Every module seed a pack compiles to, by pack section: the section is the
 * name of the file under `packs/<cc>/` and of the folder under
 * `supabase/seed/modules/`.
 */
export function compileModuleSeeds(pack: Pack): Map<string, string> {
  const seeds = new Map<string, string>();
  const fixedAssets = compileFixedAssetsSeed(pack);
  if (fixedAssets !== undefined) seeds.set('fixed_assets', fixedAssets);
  const corporateTax = compileCorporateTaxSeed(pack);
  if (corporateTax !== undefined) seeds.set('corporate_tax', corporateTax);
  return seeds;
}

/**
 * `packs/<cc>/corporate_tax.json` → the reference tables of the corporate
 * income tax module.
 *
 * Returns `undefined` when the pack says nothing about the tax on a company's
 * profit, which is not a gap to fill: `tax.estimate()` refuses by name,
 * `no_corporate_tax_rules`, rather than taking another country's rates.
 */
export function compileCorporateTaxSeed(pack: Pack): string | undefined {
  if (pack.corporateTax === null) return undefined;
  return compileCorporateTaxSection(pack.corporateTax, {
    slug: pack.slug,
    name: pack.manifest.name,
    version: pack.manifest.version,
    country: pack.manifest.country,
  });
}

/** `packs/generic` → `05_framework_generic.sql`. It sorts before every pack. */
export function frameworkSeedFileName(slug: string): string {
  return `05_framework_${slug}.sql`;
}

/**
 * The framework pack: statements with no country, and nothing else. They are
 * seeded before the country packs because a chart may name one, and because a
 * company whose country has no pack at all still gets a balance sheet.
 */
export function compileFrameworkPack(pack: FrameworkPack): string {
  const { manifest } = pack;
  const out: string[] = [
    `-- Ekwo OS — ${manifest.name}: financial statements${pack.analysis === null ? '' : ' and an analysis'} by account type, for any chart of any country.`,
    '--',
    `-- Generated from packs/${pack.slug} at version ${manifest.version}, do not edit.`,
    `-- Change the pack and run \`ekwo pack build ${pack.slug}\`; \`ekwo pack check --all\``,
    '-- refuses a seed that is not the exact output of its pack, and the CI runs it.',
    '--',
  ];
  if (manifest.certification !== undefined) {
    out.push(`-- ${capitalise(describeCertification(manifest.certification))}.`);
    out.push('-- Written from:');
    for (const source of manifest.certification.sources ?? []) out.push(...citation(source));
    out.push('--');
  }
  out.push(
    '-- Reference data with no country and no chart: `financial_statement()` reads it',
    '-- directly, and nothing here is copied into a company.',
    '',
  );
  out.push(...statements(pack.statements, { statement_lines: {}, result_in_progress: {} }, null));
  if (pack.analysis !== null) {
    out.push(
      '-- The analysis by account type, read by `financial_analysis()` for a company',
      '-- whose country pack defines none for its chart.',
      '',
      ...compileFrameworkAnalysis(pack.analysis, manifest.code),
    );
  }
  return `${out.join('\n')}\n`;
}

function header(pack: Pack): string[] {
  const { manifest } = pack;
  const lines = [
    `-- Ekwo OS — ${manifest.name}: chart of accounts, journals, taxes and defaults.`,
    '--',
    `-- Generated from packs/${pack.slug} at version ${manifest.version}, do not edit.`,
    `-- Change the pack and run \`ekwo pack build ${pack.slug}\`; \`ekwo pack check --all\``,
    '-- refuses a seed that is not the exact output of its pack, and the CI runs it.',
    '--',
  ];
  const certification = manifest.certification;
  if (certification !== undefined) {
    lines.push(`-- ${capitalise(describeCertification(certification))}.`);
    lines.push('-- Written from:');
    for (const source of certification.sources ?? []) lines.push(...citation(source));
    lines.push('--');
    if ((certification.evidence ?? []).length > 0) {
      lines.push('-- Evidence, per scope, against what that company filed:');
      for (const entry of certification.evidence ?? []) {
        lines.push(`--   ${entry.scope} ${entry.fiscal_year}, ${entry.filing}: ${entry.result.replace('_', ' ')} (${entry.checked_on})`);
      }
      lines.push('--');
    }
  }
  if (pack.deferred.length > 0) {
    lines.push('-- In the pack, not compiled by this release:');
    for (const section of pack.deferred) lines.push(`--   ${section}`);
    lines.push('--');
  }
  lines.push(
    '-- Reference data: `install_country_template()` copies it into a company,',
    '-- nothing here belongs to a company.',
    '',
  );
  return lines;
}

/**
 * The charts this country offers. They come before the accounts: a template
 * account points at its chart, so the chart has to exist first.
 */
function charts(pack: Pack, country: string): string[] {
  const values = pack.charts.map(
    (c) =>
      `  (${text(country)}, ${text(c.code)}, ${text(c.name)}, ${json(c.name_i18n)}, ` +
      `${c.is_default ? 'true' : 'false'}, ${text(c.audience)}, ${array([...c.statements].sort())}, ` +
      `${text(c.certification?.status ?? null)}, ${text(c.legal_reference)}, ${text(c.source)})`,
  );
  return [
    'insert into chart_templates',
    '  (country, code, name, name_i18n, is_default, audience, statements,',
    '   certification_status, legal_reference, source_key)',
    'values',
    values.join(',\n'),
    'on conflict (country, code) do update set',
    '  name                 = excluded.name,',
    '  name_i18n            = excluded.name_i18n,',
    '  is_default           = excluded.is_default,',
    '  audience             = excluded.audience,',
    '  statements           = excluded.statements,',
    '  certification_status = excluded.certification_status,',
    '  legal_reference      = excluded.legal_reference,',
    '  source_key           = excluded.source_key;',
    '',
  ];
}

function accounts(pack: Pack, country: string): string[] {
  const values: string[] = [];
  for (const chart of pack.charts) {
    for (const a of [...chart.accounts].sort(byCode)) {
      values.push(
        `  (${text(country)}, ${text(chart.code)}, ${text(a.code)}, ${text(a.name)}, ` +
          `${json(pack.labels.accounts[a.code])}, ${text(a.type)}, ` +
          `${a.reconcilable ? 'true' : 'false'}, ${text(a.parent)}, ${a.sequence})`,
      );
    }
  }
  return [
    'insert into account_templates',
    '  (country, chart_code, code, name, name_i18n, account_type, reconcilable,',
    '   parent_code, sequence)',
    'values',
    values.join(',\n'),
    'on conflict (country, chart_code, code) do update set',
    '  name         = excluded.name,',
    '  name_i18n    = excluded.name_i18n,',
    '  account_type = excluded.account_type,',
    '  reconcilable = excluded.reconcilable,',
    '  parent_code  = excluded.parent_code,',
    '  sequence     = excluded.sequence;',
    '',
  ];
}

/**
 * The statements and their lines and rules. The order is the order the scheme
 * declares, because that is the order `financial_statement()` evaluates the
 * totals in.
 */
function statements(
  list: PackStatement[],
  labels: Pick<PackLabels, 'statement_lines' | 'result_in_progress'>,
  country: string | null,
): string[] {
  if (list.length === 0) return [];
  const out: string[] = [];

  out.push(
    'insert into statement_templates',
    '  (code, country, chart_code, name, kind, framework, valid_from, valid_to, legal_reference,',
    '   source_key, result_in_progress, result_in_progress_name, result_in_progress_name_i18n)',
    'values',
    [...list]
      .sort(byCode)
      .map(
        (s) =>
          `  (${text(s.code)}, ${text(country)}, ${text(s.chart_code)}, ${text(s.name)}, ` +
          `${text(s.kind)}, ${text(s.framework)}, ${date(s.valid_from)}, ${date(s.valid_to)}, ` +
          `${text(s.legal_reference)}, ${text(s.source)}, ${text(s.result_in_progress)}, ` +
          `${text(s.result_in_progress_name)}, ${json(labels.result_in_progress[s.code])})`,
      )
      .join(',\n'),
    'on conflict (code) do update set',
    '  country         = excluded.country,',
    '  chart_code      = excluded.chart_code,',
    '  name            = excluded.name,',
    '  kind            = excluded.kind,',
    '  framework       = excluded.framework,',
    '  valid_from      = excluded.valid_from,',
    '  valid_to        = excluded.valid_to,',
    '  legal_reference = excluded.legal_reference,',
    '  source_key      = excluded.source_key,',
    '  result_in_progress           = excluded.result_in_progress,',
    '  result_in_progress_name      = excluded.result_in_progress_name,',
    '  result_in_progress_name_i18n = excluded.result_in_progress_name_i18n;',
    '',
  );

  const lines: string[] = [];
  const rules: string[] = [];
  for (const statement of [...list].sort(byCode)) {
    for (const line of [...statement.lines].sort((a, b) => a.sequence - b.sequence || (a.code < b.code ? -1 : 1))) {
      lines.push(
        `  (${text(statement.code)}, ${text(line.code)}, ${text(line.parent)}, ${text(line.name)}, ` +
          `${json(labels.statement_lines[`${statement.code}:${line.code}`])}, ${line.sequence}, ${line.sign}, ` +
          `${line.is_total ? 'true' : 'false'}, ${array(line.plus)}, ${array(line.minus)}, ` +
          `${text(line.xbrl)}, ${text(line.legal_reference)}, ${text(line.source)})`,
      );
      for (const rule of [...line.rules].sort((a, b) => a.sequence - b.sequence)) {
        rules.push(
          `  (${text(statement.code)}, ${text(line.code)}, ${rule.sequence}, ${text(rule.kind)}, ` +
            `${text(rule.code_from)}, ${text(rule.code_to)}, ${text(rule.account_type)}, ${text(rule.side)})`,
        );
      }
    }
  }

  out.push(
    'insert into statement_line_templates',
    '  (statement_code, code, parent_code, name, name_i18n, sequence, sign, is_total,',
    '   plus_lines, minus_lines, xbrl_element, legal_reference, source_key)',
    'values',
    lines.join(',\n'),
    'on conflict (statement_code, code) do update set',
    '  parent_code     = excluded.parent_code,',
    '  name            = excluded.name,',
    '  name_i18n       = excluded.name_i18n,',
    '  sequence        = excluded.sequence,',
    '  sign            = excluded.sign,',
    '  is_total        = excluded.is_total,',
    '  plus_lines      = excluded.plus_lines,',
    '  minus_lines     = excluded.minus_lines,',
    '  xbrl_element    = excluded.xbrl_element,',
    '  legal_reference = excluded.legal_reference,',
    '  source_key      = excluded.source_key;',
    '',
  );

  // The seeds are re-applied by every `ekwo migrate`, so the rules of a statement
  // are the pack's and nothing else: a rule a release dropped — a line that
  // became a total, a range narrowed — would otherwise stay in an installation
  // that upgraded, and an account it catches would leave the statement.
  const keys = [...list]
    .sort(byCode)
    .flatMap((statement) =>
      statement.lines.flatMap((line) =>
        line.rules.map((rule) => `(${text(statement.code)}, ${text(line.code)}, ${rule.sequence})`),
      ),
    );
  out.push(
    'delete from statement_line_rules r',
    ` where r.statement_code in (${[...list].sort(byCode).map((s) => text(s.code)).join(', ')})`,
    ...(keys.length > 0
      ? ['   and (r.statement_code, r.line_code, r.sequence) not in (', `     values ${keys.join(',\n            ')}`, '   );']
      : ['   ;']),
    '',
  );

  if (rules.length > 0) {
    out.push(
      'insert into statement_line_rules',
      '  (statement_code, line_code, sequence, rule_kind, code_from, code_to,',
      '   account_type, balance_side)',
      'select v.statement_code, v.line_code, v.sequence, v.rule_kind, v.code_from,',
      '       v.code_to, v.account_type::account_type, v.balance_side',
      '  from (values',
      rules.map((row) => `  ${row}`).join(',\n'),
      '  ) as v (statement_code, line_code, sequence, rule_kind, code_from, code_to,',
      '          account_type, balance_side)',
      'on conflict (statement_code, line_code, sequence) do update set',
      '  rule_kind    = excluded.rule_kind,',
      '  code_from    = excluded.code_from,',
      '  code_to      = excluded.code_to,',
      '  account_type = excluded.account_type,',
      '  balance_side = excluded.balance_side;',
      '',
    );
  }
  return out;
}

function journals(pack: Pack, country: string): string[] {
  const rows = [...pack.manifest.journals].sort((a, b) => a.code.localeCompare(b.code));
  const values = rows.map(
    (j, index) =>
      `  (${text(country)}, ${text(j.code)}, ${text(j.name)}, ${json(pack.labels.journals[j.code])}, ` +
      `${text(j.type)}, ${j.sequence ?? (index + 1) * 10})`,
  );
  return [
    'insert into journal_templates (country, code, name, name_i18n, journal_type, sequence) values',
    values.join(',\n'),
    'on conflict (country, code) do update set',
    '  name         = excluded.name,',
    '  name_i18n    = excluded.name_i18n,',
    '  journal_type = excluded.journal_type,',
    '  sequence     = excluded.sequence;',
    '',
  ];
}

function taxes(pack: Pack, country: string): string[] {
  const rows = [...pack.taxes].sort(byCode);
  const values = rows.map(
    (t) =>
      `  (${text(country)}, ${text(t.code)}, ${text(t.name)}, ${json(pack.labels.taxes[t.code])}, ` +
      `${text(t.description)}, ` +
      `${text(t.amount_type)}, ${number(t.rate)}, ${text(t.scope)}, ${text(t.treatment)}, ` +
      `${date(t.valid_from)}, ${date(t.valid_to)}, ${text(t.legal_reference)}, ` +
      `${text(t.vat_category)}, ${text(t.exemption_code)}, ${t.sequence}, ` +
      `${text(t.kind)}, ${bool(t.recoverable)}, ${conditions(t.conditions)}, ` +
      `${text(t.jurisdiction)}, ` +
      `${bool(t.price_include)}, ${bool(t.cash_basis)}, ${text(t.cash_basis_transition_account)}, ` +
      `${text(t.source)}, ${text(t.applies_seller_territory)}, ${text(t.applies_buyer_territory)}, ` +
      `${text(t.applies_supply_territory)}, ${text(t.applies_supply_vs_seller)})`,
  );
  return [
    'insert into tax_templates',
    '  (country, code, name, name_i18n, description, amount_type, amount, applies_to, treatment,',
    '   valid_from, valid_to, legal_reference, vat_category, exemption_code, sequence,',
    '   tax_kind, recoverable, conditions, jurisdiction, price_include, cash_basis,',
    '   cash_basis_transition_account_code, source_key,',
    '   applies_seller_territory, applies_buyer_territory, applies_supply_territory,',
    '   applies_supply_vs_seller)',
    'values',
    values.join(',\n'),
    'on conflict (country, code) do update set',
    '  name            = excluded.name,',
    '  name_i18n       = excluded.name_i18n,',
    '  description     = excluded.description,',
    '  amount_type     = excluded.amount_type,',
    '  amount          = excluded.amount,',
    '  applies_to      = excluded.applies_to,',
    '  treatment       = excluded.treatment,',
    '  valid_from      = excluded.valid_from,',
    '  valid_to        = excluded.valid_to,',
    '  legal_reference = excluded.legal_reference,',
    '  vat_category    = excluded.vat_category,',
    '  exemption_code  = excluded.exemption_code,',
    '  sequence        = excluded.sequence,',
    '  tax_kind        = excluded.tax_kind,',
    '  recoverable     = excluded.recoverable,',
    '  conditions      = excluded.conditions,',
    '  jurisdiction    = excluded.jurisdiction,',
    '  price_include   = excluded.price_include,',
    '  cash_basis      = excluded.cash_basis,',
    '  cash_basis_transition_account_code = excluded.cash_basis_transition_account_code,',
    '  source_key      = excluded.source_key,',
    '  applies_seller_territory = excluded.applies_seller_territory,',
    '  applies_buyer_territory  = excluded.applies_buyer_territory,',
    '  applies_supply_territory = excluded.applies_supply_territory,',
    '  applies_supply_vs_seller = excluded.applies_supply_vs_seller;',
    '',
    ...insideBase(rows, country),
  ];
}

/**
 * The taxes computed inside their own base (decision 0077), said in a second
 * statement rather than as one more column of the upsert above, so that the
 * seed of a pack that never mentions the key is byte for byte what it was.
 * As soon as one tax of the pack mentions it — `true`, or `false` — the
 * statement is written for the whole country, every tax it does not name set
 * back to false. A pack that retires the key from its last tax therefore
 * writes `"base_includes_tax": false` on it for one version, and the
 * templates follow.
 */
function insideBase(rows: PackTax[], country: string): string[] {
  if (rows.every((t) => t.base_includes_tax === null)) return [];
  const inside = rows.filter((t) => t.base_includes_tax === true).map((t) => t.code);
  return [
    'update tax_templates',
    `   set base_includes_tax = code = any (${array(inside)})`,
    ` where country = ${text(country)};`,
    '',
  ];
}

/**
 * The classifications whose codes a line holds in its attributes, with their
 * patterns (decision 0078). Written only for a pack that declares the key, so
 * the seed of every other pack is what it was; a pack that declares it says
 * the whole list, and a classification it no longer declares is removed.
 */
function classifications(pack: Pack, country: string): string[] {
  if (pack.manifest.classifications === undefined) return [];
  const rows = pack.classifications;
  const out = [
    `delete from classification_schemes where country = ${text(country)}` +
      (rows.length === 0 ? ';' : ` and attribute <> all (${array(rows.map((r) => r.attribute))});`),
    '',
  ];
  if (rows.length === 0) return out;
  return [
    ...out,
    'insert into classification_schemes (country, attribute, name, pattern, legal_reference, source_key, sequence) values',
    rows
      .map(
        (r) =>
          `  (${text(country)}, ${text(r.attribute)}, ${text(r.name)}, ${text(r.pattern)}, ` +
          `${text(r.legal_reference)}, ${text(r.source)}, ${r.sequence})`,
      )
      .join(',\n'),
    'on conflict (country, attribute) do update set',
    '  name            = excluded.name,',
    '  pattern         = excluded.pattern,',
    '  legal_reference = excluded.legal_reference,',
    '  source_key      = excluded.source_key,',
    '  sequence        = excluded.sequence;',
    '',
  ];
}

function postings(pack: Pack, country: string): string[] {
  const values: string[] = [];
  for (const tax of [...pack.taxes].sort(byCode)) {
    for (const kind of ['invoice', 'credit_note'] as const) {
      const rows = [...tax.postings[kind]].sort((a, b) => a.sequence - b.sequence || a.type.localeCompare(b.type));
      for (const posting of rows) {
        values.push(
          `    (${text(tax.code)}, ${text(kind)}, ${text(posting.type)}, ` +
            `${number(posting.factor)}, ${text(posting.account)}, ${text(posting.box)}, ` +
            `${posting.boxes.length === 0 ? 'null' : array(posting.boxes)}, ` +
            `${number(posting.box_factor)}, ${text(posting.report)}, ${posting.sequence})`,
        );
      }
    }
  }
  if (values.length === 0) return [];
  return [
    'insert into tax_posting_templates',
    '  (tax_template_id, document_kind, posting_type, factor_percent, account_code,',
    '   declaration_box, declaration_boxes, box_factor_percent, report_code, sequence)',
    'select t.id,',
    '       v.document_kind::tax_document_kind,',
    '       v.posting_type::tax_posting_type,',
    '       v.factor_percent::numeric,',
    '       v.account_code::text,',
    '       v.declaration_box::text,',
    '       v.declaration_boxes::text[],',
    '       v.box_factor_percent::numeric,',
    '       v.report_code::text,',
    '       v.sequence::integer',
    '  from (values',
    values.join(',\n'),
    '  ) as v (tax_code, document_kind, posting_type, factor_percent, account_code,',
    '          declaration_box, declaration_boxes, box_factor_percent, report_code, sequence)',
    `  join tax_templates t on t.country = ${text(country)} and t.code = v.tax_code`,
    'on conflict (tax_template_id, document_kind, posting_type, sequence) do update set',
    '  factor_percent     = excluded.factor_percent,',
    '  account_code       = excluded.account_code,',
    '  declaration_box    = excluded.declaration_box,',
    '  declaration_boxes  = excluded.declaration_boxes,',
    '  box_factor_percent = excluded.box_factor_percent,',
    '  report_code        = excluded.report_code;',
    '',
  ];
}

/**
 * The declaration form and its boxes. Not copied into a company: a chart of
 * accounts is customisable and a form is not. The rows are written in the
 * order the pack declares them, which is the order `vat_return()` answers in;
 * `print_sequence` carries the order the administration prints, and the order
 * the totals are worked out in is their dependencies and neither of the two.
 */
function taxReport(pack: Pack, report: PackReport, country: string): string[] {
  // The periodic form is written exactly as the single form of a pack always
  // was. Another form adds the two columns that say what it is — its role and
  // the form whose postings it reads — and its boxes the two that say where
  // their figure comes from; the translations of `i18n/` are keyed by box and
  // kind and belong to the periodic form, whose numbers another form reuses
  // for other lines.
  const primary = report === pack.report;
  const formColumns = primary ? '' : ', role, reads_postings_of';
  const formValues = primary ? '' : `, ${text(report.role)}, ${text(report.reads_postings_of)}`;
  const formUpdate = primary
    ? []
    : ['  role                = excluded.role,', '  reads_postings_of   = excluded.reads_postings_of,'];
  const sourced = report.boxes.some((b) => b.from.length > 0 || b.reads !== null);

  // The unit of the form is written only when the pack names one. It arrived
  // with `20260921145412`, and a form filed at the decimals of its currency
  // keeps a seed that runs on a schema from before it — the three columns would
  // only ever have received a null.
  const rounding = report.rounding;
  const roundingColumns = rounding === null ? '' : ',\n   rounding_unit, rounding_reference, rounding_source_key';
  const roundingValues =
    rounding === null
      ? ''
      : `, ${number(rounding.unit)}, ${text(rounding.legal_reference)}, ${text(rounding.source)}`;
  const roundingUpdate =
    rounding === null
      ? []
      : [
          '  rounding_unit       = excluded.rounding_unit,',
          '  rounding_reference  = excluded.rounding_reference,',
          '  rounding_source_key = excluded.rounding_source_key,',
        ];

  // The short name is written the same way: only where the pack names one,
  // so that a pack which does not still loads on a schema from before
  // `20261115100000`.
  const shortName = report.short_name;
  const shortColumns = shortName === null ? '' : ', short_name';
  const shortValues = shortName === null ? '' : `, ${text(shortName)}`;
  const shortUpdate = shortName === null ? [] : ['  short_name          = excluded.short_name,'];

  // The territory the form is filed in, the same way again: only on a form
  // that names one, so that every other seed still loads on a schema from
  // before `20261129064500`.
  const territory = report.territory;
  const territoryColumns = territory === null ? '' : ', territory_code';
  const territoryValues = territory === null ? '' : `, ${text(territory)}`;
  const territoryUpdate = territory === null ? [] : ['  territory_code      = excluded.territory_code,'];

  // The month the form's periods start in, the same way: only on a form that
  // names one, so that every other seed still loads on a schema from before
  // `20261130073112`.
  //
  // An obligation always writes it: null there is the company's financial
  // year, which the column's default of January would otherwise overwrite.
  const anchor = report.period_anchor_month;
  const obligation = report.role === 'obligation';
  const anchorNamed = anchor !== null || obligation;
  const anchorColumns = anchorNamed ? ', period_anchor_month' : '';
  const anchorValues = anchorNamed ? `, ${number(anchor)}` : '';
  const anchorUpdate = anchorNamed ? ['  period_anchor_month = excluded.period_anchor_month,'] : [];

  // The months a deadline is read after, only where the pack names some.
  const months = report.deadline?.months ?? null;
  const monthsColumns = months === null ? '' : ', deadline_months';
  const monthsValues = months === null ? '' : `, ${number(months)}`;
  const monthsUpdate = months === null ? [] : ['  deadline_months     = excluded.deadline_months,'];

  // Who files an obligation, the same way; an obligation is always guarded.
  const filedBy = report.filed_by;
  const filedByColumns = filedBy === null ? '' : ', filed_by';
  const filedByValues = filedBy === null ? '' : `, ${text(filedBy)}`;
  const filedByUpdate = filedBy === null ? [] : ['  filed_by            = excluded.filed_by,'];

  // An obligation, and a deadline read months after the period, arrived with
  // `20261207160000`. Unlike the columns above, a pack that uses them keeps
  // its schema_min: the form and its boxes are written inside a guard that
  // runs only where `deadline_months` exists, so an installation on an older
  // schema loads the rest of the seed and its calendar stays the one it had.
  const guarded = obligation || months !== null;

  // The day the tax is paid, the same way: only where the pack names one apart
  // from the day the form is filed, so that every other seed still loads on a
  // schema from before `20261127070000`.
  const payment = report.deadline?.payment ?? null;
  const paymentColumns = payment === null ? '' : ',\n   payment_rule, payment_day, payment_plus_days';
  const paymentValues =
    payment === null
      ? ''
      : `, ${enumeration(payment.rule, 'filing_deadline_rule')}, ${number(payment.day)}, ${number(payment.plus_days)}`;
  const paymentUpdate =
    payment === null
      ? []
      : [
          '  payment_rule        = excluded.payment_rule,',
          '  payment_day         = excluded.payment_day,',
          '  payment_plus_days   = excluded.payment_plus_days,',
        ];

  const form = [
    'insert into tax_report_templates',
    '  (country, code, name, periods, period_default, valid_from, valid_to, legal_reference,',
    '   is_periodic_return, deadline_rule, deadline_day, deadline_plus_days,',
    `   deadline_reference, deadline_source_key, file_format${roundingColumns}${paymentColumns}${shortColumns}${territoryColumns}${anchorColumns}${monthsColumns}${filedByColumns}${formColumns})`,
    'values',
    `  (${text(country)}, ${text(report.code)}, ${text(report.name)}, ${periods(report.periods)}, ` +
      `${enumeration(report.period_default, 'declaration_period')}, ` +
      `${date(report.valid_from)}, ${date(report.valid_to)}, ${text(report.legal_reference)}, ` +
      `${report.role === 'periodic' ? 'true' : 'false'},` +
      `${enumeration(report.deadline?.rule ?? null, 'filing_deadline_rule')}, ` +
      `${number(report.deadline?.day ?? null)}, ${number(report.deadline?.plus_days ?? null)}, ` +
      `${text(report.deadline?.legal_reference ?? null)}, ${text(report.deadline?.source ?? null)}, ` +
      `${text(report.file_format)}${roundingValues}${paymentValues}${shortValues}${territoryValues}${anchorValues}${monthsValues}${filedByValues}${formValues})`,
    'on conflict (country, code) do update set',
    '  name                = excluded.name,',
    '  periods             = excluded.periods,',
    '  period_default      = excluded.period_default,',
    '  valid_from          = excluded.valid_from,',
    '  valid_to            = excluded.valid_to,',
    '  legal_reference     = excluded.legal_reference,',
    '  is_periodic_return  = excluded.is_periodic_return,',
    '  deadline_rule       = excluded.deadline_rule,',
    '  deadline_day        = excluded.deadline_day,',
    '  deadline_plus_days  = excluded.deadline_plus_days,',
    '  deadline_reference  = excluded.deadline_reference,',
    '  deadline_source_key = excluded.deadline_source_key,',
    ...roundingUpdate,
    ...paymentUpdate,
    ...shortUpdate,
    ...territoryUpdate,
    ...anchorUpdate,
    ...monthsUpdate,
    ...filedByUpdate,
    ...formUpdate,
    '  file_format         = excluded.file_format;',
    '',
  ];

  const boxes = [...report.boxes].sort((a, b) => a.sequence - b.sequence || (a.box < b.box ? -1 : 1));
  const values = boxes.map(
    (b) =>
      `  (${text(country)}, ${text(report.code)}, ${text(b.box)}, ${text(b.kind)}, ${text(b.name)}, ` +
      `${json(primary ? pack.labels.tax_report_boxes[`${b.box}|${b.kind}`] : undefined)}, ${b.sequence}, ` +
      `${b.print_sequence === null ? 'null' : number(b.print_sequence)}, ` +
      `${array(b.plus)}, ${array(b.minus)}, ` +
      `${b.rate === null ? 'null' : number(b.rate)}, ${text(b.rate_of)}, ` +
      `${b.floor_zero ? 'true' : 'false'}, ` +
      `${b.hidden ? 'true' : 'false'}, ${text(b.xml_element)}, ${text(b.legal_reference)}, ` +
      `${text(b.source)}${sourced ? `, ${array(b.from)}, ${text(b.reads)}` : ''})`,
  );

  const boxStatement = [
    'insert into tax_report_box_templates',
    '  (country, report_code, box, kind, name, name_i18n, sequence, print_sequence,',
    '   plus_boxes, minus_boxes, rate, rate_of_box, floor_zero, hidden, xml_element,',
    `   legal_reference, source_key${sourced ? ', from_boxes, reads' : ''})`,
    'values',
    values.join(',\n'),
    'on conflict (country, report_code, box, kind) do update set',
    ...(sourced ? ['  from_boxes      = excluded.from_boxes,', '  reads           = excluded.reads,'] : []),
    '  name            = excluded.name,',
    '  name_i18n       = excluded.name_i18n,',
    '  sequence        = excluded.sequence,',
    '  print_sequence  = excluded.print_sequence,',
    '  plus_boxes      = excluded.plus_boxes,',
    '  minus_boxes     = excluded.minus_boxes,',
    '  rate            = excluded.rate,',
    '  rate_of_box     = excluded.rate_of_box,',
    '  floor_zero      = excluded.floor_zero,',
    '  hidden          = excluded.hidden,',
    '  xml_element     = excluded.xml_element,',
    '  legal_reference = excluded.legal_reference,',
    '  source_key      = excluded.source_key;',
    '',
  ];
  // An obligation may have no boxes, and then writes none.
  const statements = values.length === 0 ? [form] : [form, boxStatement];
  return guarded ? guard(statements) : statements.flat();
}

/**
 * Statements that use what a pack's schema_min may not have — a column of
 * `20261207160000` and the role it allows — run only where the schema has
 * it: each is the same statement, given to `execute`, inside a block that
 * asks for `tax_report_templates.deadline_months` first. On an older schema
 * nothing is written and nothing is refused.
 */
function guard(statements: string[][]): string[] {
  const quote = '$ekwo_guarded$';
  const bodies = statements.map((lines) => lines.join('\n').trim().replace(/;$/, ''));
  if (bodies.some((body) => body.includes(quote))) throw new Error(`a guarded statement holds ${quote}`);
  return [
    'do $ekwo_guard$',
    'begin',
    '  if exists (select 1 from pg_attribute',
    "              where attrelid = 'tax_report_templates'::regclass",
    "                and attname = 'deadline_months' and not attisdropped) then",
    ...bodies.map((body) => `    execute ${quote}\n${body}\n${quote};`),
    '  end if;',
    'end',
    '$ekwo_guard$;',
    '',
  ];
}

function defaults(pack: Pack, country: string): string[] {
  const { roles, journal_roles: journalRoles = {} } = pack.manifest.defaults;
  const row = [
    text(country),
    text(pack.manifest.name),
    json(pack.labels.pack_name),
    // The pack's own language first: it is the one every label is written in,
    // and an installer that offered the translations before it would put the
    // country's own wording last on its own chart of accounts.
    array([
      ...(pack.manifest.defaults.language === undefined ? [] : [pack.manifest.defaults.language]),
      ...(pack.manifest.languages ?? []),
    ]),
    text(pack.manifest.defaults.currency),
    text(roles['receivable'] ?? null),
    text(roles['payable'] ?? null),
    text(roles['suspense'] ?? null),
    text(roles['rounding'] ?? null),
    text(roles['retained_earnings'] ?? null),
    text(roles['sales'] ?? null),
    text(roles['purchase'] ?? null),
    text(roles['bank'] ?? null),
    text(roles['cash'] ?? null),
    text(journalRoles['sales'] ?? 'SAL'),
    text(journalRoles['purchase'] ?? 'PUR'),
    text(journalRoles['miscellaneous'] ?? 'MISC'),
    text(pack.manifest.defaults.language ?? null),
    // No fallback: a pack that says nothing about closing writes null, and
    // close_fiscal_year refuses by name. A default here would be one
    // country's mechanism given to every country that has not spoken.
    text((pack.manifest.defaults['closing_style'] as string | undefined) ?? null),
    text(roles['current_year_result_profit'] ?? null),
    text(roles['current_year_result_loss'] ?? null),
    text(roles['retained_earnings_loss'] ?? null),
    text(journalRoles['opening'] ?? null),
    // The same rule for rounding, which has a column default where closing has
    // none: the pack's value, or `default` so the column decides. Writing one
    // here would make the CLI a second place where a country model lives.
    defaulted(pack.manifest.defaults['rounding_method'] as string | null | undefined, text),
    defaulted(pack.manifest.defaults['cash_rounding_unit'] as number | null | undefined, number),
    // Where a realised exchange difference lands. No fallback, for the reason
    // above: an account number is a fact about a chart.
    text(roles['fx_gain'] ?? null),
    text(roles['fx_loss'] ?? null),
    // Where the disposal of a fixed asset lands. Four, because two countries
    // present a disposal differently and neither is a variant of the other:
    // one gain-or-loss line, or the value sold and the proceeds in full. Which
    // of the two a country follows is in `fixed_assets.json`, with the rest of that
    // module's country model; these are the accounts, and an account that
    // plays a part is a role, so it is named where every other role is.
    text(roles['asset_disposal_gain'] ?? null),
    text(roles['asset_disposal_loss'] ?? null),
    text(roles['asset_disposal_proceeds'] ?? null),
    text(roles['asset_disposal_value'] ?? null),
    // Where a declared period lands once its tax accounts are cleared: what is
    // owed to the administration, and — where the chart keeps the two apart —
    // what it owes back. No fallback for the same reason as every other
    // account code, and the second one falls back to the first inside the
    // database, for a chart that keeps one control account for both signs.
    text(roles['tax_payable'] ?? null),
    text(roles['tax_receivable'] ?? null),
    // The wording the computed opening lines of an export carry, in the
    // language the administration of this country reads. No fallback here
    // either, but for the opposite reason to an account code: the schema keeps
    // a neutral one, because a format that fixes no wording has no wrong
    // answer to give, and a missing label is not a reason to refuse a file.
    text((pack.manifest.defaults['opening_entry_label'] as string | undefined) ?? null),
    // How often a company of this country files its periodic return, when the
    // law gives one answer for everybody. Deprecated by
    // `tax_report_templates.period_default` and written from it, so the two can
    // never disagree: the proposal is stated once, on the form, and this column
    // carries a copy for the readers that already have it. Null where the law
    // makes the cadence depend on a fact about the company — `ekwo init` asks
    // rather than this file choosing.
    enumeration(pack.report?.period_default ?? null, 'declaration_period'),
  ];
  return [
    'insert into country_defaults',
    '  (country, name, name_i18n, languages, currency_code, receivable_code, payable_code, suspense_code,',
    '   rounding_code, retained_earnings_code, sales_account_code, purchase_account_code,',
    '   bank_account_code, cash_account_code, sales_journal_code, purchase_journal_code,',
    '   misc_journal_code, language_default, closing_style, current_year_result_profit_code,',
    '   current_year_result_loss_code, retained_earnings_loss_code, opening_journal_code,',
    '   rounding_method, cash_rounding_unit, fx_gain_code, fx_loss_code,',
    '   asset_disposal_gain_code, asset_disposal_loss_code,',
    '   asset_disposal_proceeds_code, asset_disposal_value_code,',
    '   tax_payable_code, tax_receivable_code, opening_entry_label,',
    '   vat_period_default)',
    'values',
    `  (${row.join(', ')})`,
    'on conflict (country) do update set',
    '  name                   = excluded.name,',
    '  name_i18n              = excluded.name_i18n,',
    '  languages              = excluded.languages,',
    '  currency_code          = excluded.currency_code,',
    '  receivable_code        = excluded.receivable_code,',
    '  payable_code           = excluded.payable_code,',
    '  suspense_code          = excluded.suspense_code,',
    '  rounding_code          = excluded.rounding_code,',
    '  retained_earnings_code = excluded.retained_earnings_code,',
    '  sales_account_code     = excluded.sales_account_code,',
    '  purchase_account_code  = excluded.purchase_account_code,',
    '  bank_account_code      = excluded.bank_account_code,',
    '  cash_account_code      = excluded.cash_account_code,',
    '  sales_journal_code     = excluded.sales_journal_code,',
    '  purchase_journal_code  = excluded.purchase_journal_code,',
    '  misc_journal_code      = excluded.misc_journal_code,',
    '  language_default       = excluded.language_default,',
    '  closing_style          = excluded.closing_style,',
    '  current_year_result_profit_code = excluded.current_year_result_profit_code,',
    '  current_year_result_loss_code   = excluded.current_year_result_loss_code,',
    '  retained_earnings_loss_code     = excluded.retained_earnings_loss_code,',
    '  opening_journal_code            = excluded.opening_journal_code,',
    '  rounding_method        = excluded.rounding_method,',
    '  cash_rounding_unit     = excluded.cash_rounding_unit,',
    '  fx_gain_code           = excluded.fx_gain_code,',
    '  fx_loss_code           = excluded.fx_loss_code,',
    '  asset_disposal_gain_code        = excluded.asset_disposal_gain_code,',
    '  asset_disposal_loss_code        = excluded.asset_disposal_loss_code,',
    '  asset_disposal_proceeds_code    = excluded.asset_disposal_proceeds_code,',
    '  asset_disposal_value_code       = excluded.asset_disposal_value_code,',
    '  tax_payable_code                = excluded.tax_payable_code,',
    '  tax_receivable_code             = excluded.tax_receivable_code,',
    '  opening_entry_label             = excluded.opening_entry_label,',
    '  vat_period_default              = excluded.vat_period_default;',
  ];
}

/**
 * What a country requires on a document, how the document is exchanged, and
 * the formats its banks speak: twenty-four columns of `country_defaults` and
 * the sentences of `legal_mention_templates`.
 *
 * Ten of the twenty-four are citations — the article behind the numbering,
 * the payment term, the tax point, whether a posted document goes back to
 * draft and the e-invoicing profile, and the register key each of them is read
 * at. They ride in the same update as the rule they
 * belong to, because a rule and the text that imposes it going into the
 * database by two different routes is how one of them gets left behind.
 *
 * An `update` rather than a second `insert`. The row exists — `defaults()`
 * writes it immediately above — and an insert would have to restate the name,
 * the currency and the two account roles that its not-null columns need, which
 * is the same values twice in one generated file. The update touches only the
 * columns this section owns, so it stays independent of the row above, and a
 * pack that declares nothing writes null where null already was.
 *
 * None of these columns has a default, so `null` is written literally rather
 * than the `default` keyword the rounding columns use: there is nothing for
 * the schema to decide.
 *
 * `einvoice_obligation`, `bank_account_scheme` and `einvoice_fiscalisation`
 * are the columns written only when the pack says them. They arrived with
 * `20260921084143`, `20260929141500` and `20261018014537` (its shape check
 * widened by `20261018023930` for a regime that reports), and a pack that
 * declares none keeps a seed that runs on a schema from before them — the
 * column would only ever have received a null.
 */
/**
 * Whether the country requires a final close of every year, and by when, with
 * the article behind it — `defaults.final_close`, into the three
 * `country_defaults` columns that `20261018130000` added.
 *
 * Written only when the pack says it, like `einvoice_obligation`: a pack that
 * declares nothing keeps a seed that runs on a schema from before the columns,
 * which would only ever have received a null.
 */
function finalClose(pack: Pack, country: string): string[] {
  const rule = finalCloseOf(pack.manifest);
  if (rule === null) return [];
  return [
    '',
    'update country_defaults set',
    `  final_close_due             = ${text(rule.due)},`,
    `  final_close_legal_reference = ${text(rule.legal_reference)},`,
    `  final_close_source_key      = ${text(rule.source ?? null)}`,
    ` where country = ${text(country)};`,
  ];
}

/**
 * The accounts that are other comprehensive income and the account they close
 * to, with the article behind it — `defaults.other_comprehensive_income`, into
 * the four `country_defaults` columns that `20261121070000` added.
 *
 * Written only when the pack says it, like `final_close`: a pack that declares
 * nothing keeps a seed that runs on a schema from before the columns.
 */
function otherComprehensiveIncome(pack: Pack, country: string): string[] {
  const rule = otherComprehensiveIncomeOf(pack.manifest);
  if (rule === null) return [];
  return [
    '',
    'update country_defaults set',
    `  other_comprehensive_income_heads           = ${array(rule.accounts)},`,
    `  other_comprehensive_income_closes_to       = ${text(rule.closes_to)},`,
    `  other_comprehensive_income_legal_reference = ${text(rule.legal_reference)},`,
    `  other_comprehensive_income_source_key      = ${text(rule.source ?? null)}`,
    ` where country = ${text(country)};`,
  ];
}

/**
 * Where the revaluation of a receivable or payable still open in a foreign
 * currency lands at the close — `defaults.roles.fx_unrealised_gain` and
 * `fx_unrealised_loss`, into the two `country_defaults` columns that
 * `20261126143200` added.
 *
 * Written only when the pack names them, like `final_close`: a pack that names
 * neither keeps a seed that runs on a schema from before the columns, and a
 * close in its country refuses a difference by name rather than booking it on
 * an account the chart did not choose.
 */
function fxUnrealised(pack: Pack, country: string): string[] {
  const { roles } = pack.manifest.defaults;
  const gain = roles['fx_unrealised_gain'] ?? null;
  const loss = roles['fx_unrealised_loss'] ?? null;
  if (gain === null && loss === null) return [];
  return [
    '',
    'update country_defaults set',
    `  fx_unrealised_gain_code = ${text(gain)},`,
    `  fx_unrealised_loss_code = ${text(loss)}`,
    ` where country = ${text(country)};`,
  ];
}

/**
 * Whether a company of the country has to name the territory it is
 * established in — `defaults.territory_required`, into the column that
 * `20261121070100` added.
 *
 * Written only when the pack says it, like `final_close`: a pack that says
 * nothing keeps a seed that runs on a schema from before the column, which
 * would only ever have received its default.
 */
function territoryRequired(pack: Pack, country: string): string[] {
  if (pack.manifest.defaults['territory_required'] !== true) return [];
  return ['', `update country_defaults set territory_required = true where country = ${text(country)};`];
}

/**
 * The shape the law gives a document number — `documents.number_shape`, into
 * the column that `20261123070912` added.
 *
 * Written only when the pack says it, like `territory_required`: a pack that
 * says nothing keeps a seed that runs on a schema from before the column.
 */
function numberShape(pack: Pack, country: string): string[] {
  const shape = pack.documents.number_shape;
  if (shape === null) return [];
  // In one order whatever the order of the pack, so a seed changes only when
  // the shape does.
  const ordered = {
    ...(shape.max_length === undefined ? {} : { max_length: shape.max_length }),
    ...(shape.characters === undefined ? {} : { characters: shape.characters }),
    ...(shape.never_restarts === undefined ? {} : { never_restarts: shape.never_restarts }),
  };
  return [
    '',
    `update country_defaults set number_shape = ${text(JSON.stringify(ordered))}::jsonb where country = ${text(country)};`,
  ];
}

/**
 * The administration a declaration is paid to — `defaults.tax_payee`, into the
 * two `country_defaults` columns that `20261023124650` added.
 *
 * Written only when the pack says it, like `final_close`: a pack that names no
 * administration keeps a seed that runs on a schema from before the columns.
 */
function taxPayee(pack: Pack, country: string): string[] {
  const payee = taxPayeeOf(pack.manifest);
  if (payee === null) return [];
  // The name in each language that gives one, from `20261023160200`; written
  // only where a language does, so a seed without it still runs before that.
  const names = Object.fromEntries(
    Object.entries(pack.labels.tax_payee)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([language, translated]) => [language, translated.name]),
  );
  const translated = Object.keys(names).length === 0 ? [] : [`  tax_payee_name_i18n  = ${json(names)},`];
  return [
    '',
    'update country_defaults set',
    ...translated,
    `  tax_payee_name       = ${text(payee.name)},`,
    `  tax_payee_source_key = ${text(payee.source)}`,
    ` where country = ${text(country)};`,
  ];
}

/**
 * The words of an invoice the law names — `documents.invoice_labels` and their
 * translations — into `country_defaults.invoice_labels`, by language then by
 * key, the pack's own language among the others: the shape a renderer reads
 * for the language of one document.
 *
 * Written only when the pack names a word, like `taxPayee`: a pack that names
 * none keeps a seed that runs on a schema from before the column.
 */
function invoiceLabels(pack: Pack, country: string): string[] {
  const words = pack.documents.invoice_labels;
  // `ekwo pack check` refuses words in a pack that does not say its language.
  const own = pack.manifest.defaults.language;
  if (words.length === 0 || own === undefined) return [];
  const byLanguage: Record<string, Record<string, string>> = {};
  for (const word of words) {
    (byLanguage[own] ??= {})[word.key] = word.text;
    for (const [language, translated] of Object.entries(word.text_i18n)) (byLanguage[language] ??= {})[word.key] = translated;
  }
  const sorted = Object.fromEntries(
    Object.entries(byLanguage)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([language, set]) => [language, Object.fromEntries(Object.entries(set).sort(([a], [b]) => a.localeCompare(b)))]),
  );
  return [
    '',
    `update country_defaults set invoice_labels = ${text(JSON.stringify(sorted))}::jsonb where country = ${text(country)};`,
  ];
}

function documentRules(pack: Pack, country: string): string[] {
  const rules = pack.documents;
  const obligation =
    rules.einvoice_obligation === null
      ? []
      : [`  einvoice_obligation           = ${text(rules.einvoice_obligation)},`];
  const fiscalisation =
    rules.einvoice_fiscalisation === null
      ? []
      : [`  einvoice_fiscalisation        = ${text(JSON.stringify(rules.einvoice_fiscalisation))}::jsonb,`];
  const bankScheme =
    rules.bank_account_scheme === null
      ? []
      : [`  bank_account_scheme           = ${text(rules.bank_account_scheme)},`];
  const out = [
    '',
    'update country_defaults set',
    `  numbering_gapless             = ${orNull(rules.numbering_gapless, bool)},`,
    `  number_format                 = ${text(rules.number_format)},`,
    `  legal_payment_days            = ${orNull(rules.legal_payment_days, number)},`,
    `  late_payment_reference        = ${text(rules.late_payment_reference)},`,
    `  numbering_legal_reference     = ${text(rules.numbering_reference.legal_reference)},`,
    `  numbering_source_key          = ${text(rules.numbering_reference.source)},`,
    `  payment_terms_legal_reference = ${text(rules.payment_terms_reference.legal_reference)},`,
    `  payment_terms_source_key      = ${text(rules.payment_terms_reference.source)},`,
    `  tax_point_rule                = ${text(rules.tax_point_rule)},`,
    `  tax_point_legal_reference     = ${text(rules.tax_point_reference.legal_reference)},`,
    `  tax_point_source_key          = ${text(rules.tax_point_reference.source)},`,
    `  posted_edit_policy            = ${text(rules.posted_edit_policy)},`,
    `  posted_edit_policy_legal_reference = ${text(rules.posted_edit_policy_reference.legal_reference)},`,
    `  posted_edit_policy_source_key = ${text(rules.posted_edit_policy_reference.source)},`,
    `  einvoice_profile              = ${text(rules.einvoice_profile)},`,
    `  einvoice_mandatory_from       = ${date(rules.einvoice_mandatory_from)},`,
    ...obligation,
    `  einvoice_legal_reference      = ${text(rules.einvoice_reference.legal_reference)},`,
    `  einvoice_source_key           = ${text(rules.einvoice_reference.source)},`,
    ...fiscalisation,
    `  party_scheme                  = ${text(rules.party_scheme)},`,
    `  vat_scheme                    = ${text(rules.vat_scheme)},`,
    ...bankScheme,
    `  bank_statement_formats        = ${listOrNull(rules.bank_statement_formats)},`,
    `  payment_formats               = ${listOrNull(rules.payment_formats)},`,
    `  fiscal_year_default           = ${text(rules.fiscal_year_default)}`,
    ` where country = ${text(country)};`,
  ];

  out.push(...invoiceLabels(pack, country));

  if (rules.mentions.length === 0) return out;

  const mentions = [...rules.mentions].sort(
    (a, b) => a.sequence - b.sequence || (a.code < b.code ? -1 : 1),
  );
  const values = mentions.map(
    (m) =>
      `  (${text(country)}, ${text(m.code)}, ${text(m.applies_when)}, ${text(m.text)}, ` +
      `${json(m.text_i18n)}, ${m.sequence}, ${date(m.valid_from)}, ${date(m.valid_to)}, ` +
      `${text(m.legal_reference)})`,
  );

  out.push(
    '',
    'insert into legal_mention_templates',
    '  (country, code, applies_when, text, text_i18n, sequence, valid_from, valid_to, legal_reference)',
    'values',
    values.join(',\n'),
    'on conflict (country, code) do update set',
    '  applies_when    = excluded.applies_when,',
    '  text            = excluded.text,',
    '  text_i18n       = excluded.text_i18n,',
    '  sequence        = excluded.sequence,',
    '  valid_from      = excluded.valid_from,',
    '  valid_to        = excluded.valid_to,',
    '  legal_reference = excluded.legal_reference;',
  );
  return out;
}

/**
 * `country_packs`: which pack this installation holds, and how much anyone
 * has read it. `ekwo init` prints the certification status, `ekwo status`
 * compares this version to what each company copied.
 *
 * `evidence` is the column written only when the pack carries evidence. It
 * arrived with `20261012050145`, and a pack that carries none keeps a seed
 * that runs on a schema from before it — the column would only ever have
 * received its default, the empty list.
 */
function manifestRow(pack: Pack, country: string): string[] {
  const { manifest } = pack;
  const certification = manifest.certification;
  const row = [
    text(country),
    text(manifest.name),
    text(manifest.version),
    date(manifest.released_at ?? null),
    text(manifest.schema_min),
    text(certification?.status ?? 'community'),
    text(certification?.by ?? null),
    date(certification?.on ?? null),
    text(pack.checksum),
    // The register, as the pack declares it and in that order. A bare title of
    // the deprecated form carries no link and reaches no column: what an
    // application shows under "where do these rules come from" is a list of
    // things a reader can open, or it is nothing.
    register(sourcesOf(certification)),
  ];
  const evidence = certification?.evidence ?? [];
  const proven = evidence.length > 0;
  if (proven) row.push(evidenceList(evidence));
  return [
    'insert into country_packs',
    '  (country, name, version, released_at, schema_min, certification_status,',
    `   certified_by, certified_at, checksum, sources${proven ? ', evidence' : ''})`,
    'values',
    `  (${row.join(', ')})`,
    'on conflict (country) do update set',
    '  name                 = excluded.name,',
    '  version              = excluded.version,',
    '  released_at          = excluded.released_at,',
    '  schema_min           = excluded.schema_min,',
    '  certification_status = excluded.certification_status,',
    '  certified_by         = excluded.certified_by,',
    '  certified_at         = excluded.certified_at,',
    '  checksum             = excluded.checksum,',
    ...(proven
      ? ['  sources              = excluded.sources,', '  evidence             = excluded.evidence;']
      : ['  sources              = excluded.sources;']),
    '',
  ];
}

/**
 * One text of the register, in the header of the seed it produced.
 *
 * Two lines rather than one, because the link is the half a reader of the
 * generated SQL cannot reconstruct: an operator who opens a seed to find out
 * what their installation believes about their country should be able to go
 * and read the law it came from without leaving the file.
 */
function citation(source: string | PackSource): string[] {
  if (typeof source === 'string') return [`--   ${source}`];
  return [`--   ${source.title} (${source.publisher})`, `--     ${source.url}`];
}

/**
 * `reference` of the manifest: the currency and the territories this country
 * brings, written before anything of the pack names them.
 *
 * The same statements as `00_currencies.sql` and `00_territories.sql`, with
 * the same conflict rules: a currency is inserted once and left alone, a
 * territory is written again so that a correction reaches an installation
 * that exists. A pack row is outside the common system of VAT — the Member
 * States and their territories stay in the seed file. Nothing is written for a
 * pack that carries no `reference`, which is every pack whose rows are there.
 */
function reference(pack: Pack): string[] {
  const { currency, territories = [] } = pack.manifest.reference ?? {};
  const out: string[] = [];
  if (currency !== undefined) {
    out.push(
      '',
      'insert into currencies (code, name, symbol, decimal_places) values',
      `  (${text(currency.code)}, ${text(currency.name)}, ${text(currency.symbol)}, ${number(currency.decimal_places)})`,
      'on conflict (code) do nothing;',
    );
  }
  if (territories.length > 0) {
    out.push(
      '',
      'insert into territories (code, code_source, name, parent_code, eu_vat_scope, eu_vat_from, eu_vat_to, vat_prefix, legal_reference) values',
      territories
        .map(
          (row) =>
            `  (${text(row.code)}, ${text(row.code_source)}, ${text(row.name)}, ${text(row.parent_code ?? null)}, ` +
            `'none', null, null, null,\n   ${text(row.legal_reference)})`,
        )
        .join(',\n'),
      'on conflict (code) do update set',
      '  code_source     = excluded.code_source,',
      '  name            = excluded.name,',
      '  parent_code     = excluded.parent_code,',
      '  legal_reference = excluded.legal_reference;',
    );
  }
  return out;
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function byCode(a: { code: string }, b: { code: string }): number {
  return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
}

function text(value: string | null | undefined): string {
  if (value === null || value === undefined) return 'null';
  return `'${value.replace(/'/g, "''")}'`;
}

function date(value: string | null | undefined): string {
  return value === null || value === undefined ? 'null' : `date '${value}'`;
}

function number(value: number | null | undefined): string {
  return value === null || value === undefined ? 'null' : String(value);
}

/** A `text[]` literal, empty included, in the order the pack wrote it. */
/**
 * The cadences a form is filed on. Its own helper rather than `array()`,
 * because the column is an enum array and a text array will not cast itself
 * into one silently.
 */
function periods(values: readonly string[]): string {
  return `array[${values.map((value) => text(value)).join(', ')}]::declaration_period[]`;
}

function array(values: readonly string[]): string {
  if (values.length === 0) return `'{}'::text[]`;
  return `array[${values.map((value) => text(value)).join(', ')}]::text[]`;
}

/** What a tax turns on, as the closed vocabulary the column is typed on. */
function conditions(values: readonly string[]): string {
  if (values.length === 0) return `'{}'::tax_condition[]`;
  return `array[${values.map((value) => text(value)).join(', ')}]::tax_condition[]`;
}

/** A value of a PostgreSQL enum, or a null the column keeps as one. */
function enumeration(value: string | null, type: string): string {
  return value === null ? 'null' : `${text(value)}::${type}`;
}

function bool(value: boolean): string {
  return value ? 'true' : 'false';
}

/**
 * The pack's value, or a literal `null`. For a column with no default, which
 * is every column this release adds: nothing for the schema to fall back on,
 * so "the pack said nothing" is written as the absence it is.
 */
function orNull<T>(value: T | null | undefined, render: (value: T) => string): string {
  return value === null || value === undefined ? 'null' : render(value);
}

/**
 * A `text[]` of formats, or null. An empty list and a missing section say the
 * same thing here — this country has told us nothing about its banks — and
 * one of them has to reach the column, so it is null rather than `{}`, which
 * would read as "explicitly no format at all".
 */
function listOrNull(values: readonly string[]): string {
  return values.length === 0 ? 'null' : array(values);
}

/**
 * The value the pack declared, or the SQL keyword that lets the column decide.
 * `default` in a `values` row is also what `excluded` carries into the upsert,
 * so a pack that stops declaring something goes back to the schema's answer
 * rather than keeping the last one it was given.
 */
function defaulted<T>(value: T | null | undefined, render: (value: T) => string): string {
  return value === null || value === undefined ? 'default' : render(value);
}

/** A jsonb literal, with its keys in a fixed order so the output is stable. */
/**
 * The source register, as one jsonb array.
 *
 * In the order the pack declares, not sorted: a register is a reading list,
 * and the text a country's chart of accounts comes from belongs at the top of
 * it. The fields are written out by name rather than stringified whole, so a
 * field added to the format later is a field somebody decided to compile.
 */
function register(sources: PackSource[]): string {
  const rows = sources.map((source) => ({
    key: source.key,
    title: source.title,
    publisher: source.publisher,
    url: source.url,
    consulted_on: source.consulted_on,
    kind: source.kind,
  }));
  return `${text(JSON.stringify(rows))}::jsonb`;
}

/**
 * The evidence of a proven pack, as one jsonb array.
 *
 * In the order the pack declares, like the register, and written out field
 * by field for the same reason: a field added to the format later is a field
 * somebody decided to compile.
 */
function evidenceList(evidence: PackEvidence[]): string {
  const rows = evidence.map((entry) => ({
    scope: entry.scope,
    result: entry.result,
    fiscal_year: entry.fiscal_year,
    filing: entry.filing,
    summary: entry.summary,
    checked_on: entry.checked_on,
  }));
  return `${text(JSON.stringify(rows))}::jsonb`;
}

function json(value: Record<string, string> | undefined): string {
  const entries = Object.entries(value ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));
  const object: Record<string, string> = {};
  for (const [key, item] of entries) object[key] = item;
  return `${text(JSON.stringify(object))}::jsonb`;
}
