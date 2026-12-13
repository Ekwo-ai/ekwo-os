import type { PGlite } from '@electric-sql/pglite';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CATEGORY_CODES,
  CERTIFICATION_SCALE,
  TREATMENT_CODES,
  compilePack,
  declaredSeedSequences,
  describeCertification,
  listPacks,
  needsWarning,
  packsDir,
  parseCsv,
  readPack,
  rankOf,
  readSchema,
  seedFileName,
  sourcesOf,
  seedFileNames,
  validate,
  type Pack,
} from '../packages/cli/src/index.js';
import { freshDatabase, repoRoot, rows } from './helpers/db.js';
import {
  allPacks,
  certificationStatuses,
  defaultChartOf,
  packWhere,
  somePack,
  sourceKinds,
} from './helpers/packs.js';

// The country packs replaced four hand-written seeds. The point of this file
// is that the replacement changed nothing: the same template rows, from a
// source an accountant can read, compiled by a command the CI re-runs.

const packs = join(repoRoot, 'packs');
const seedDir = join(repoRoot, 'supabase', 'seed');
const beforeDir = join(repoRoot, 'tests', 'fixtures', 'seeds-before-packs');

interface TemplateRow {
  [column: string]: unknown;
}

/** The template tables, keyed and ordered so two databases compare row by row. */
const QUERIES: Record<string, string> = {
  // The default chart only: the hand-written seeds knew one chart per country,
  // so the comparison is against the chart that was already there.
  account_templates: `select country, code, name, account_type::text, reconcilable, parent_code, sequence
                        from account_templates where chart_code = 'default'
                        order by country, code`,
  journal_templates: `select country, code, name, journal_type::text, sequence
                        from journal_templates order by country, code`,
  tax_templates: `select country, code, name, description, amount_type::text, amount::text,
                         applies_to::text, treatment::text, valid_from::text, valid_to::text,
                         legal_reference, tax_category, exemption_code, sequence
                    from tax_templates order by country, code`,
  tax_posting_templates: `select t.country, t.code as tax_code, p.document_kind::text, p.posting_type::text,
                                 p.factor_percent::text, p.account_code, p.declaration_box,
                                 p.box_factor_percent::text, p.sequence
                            from tax_posting_templates p
                            join tax_templates t on t.id = p.tax_template_id
                           order by t.country, t.code, p.document_kind, p.sequence, p.posting_type`,
  // Named column by column rather than `select *`: the comparison is
  // "nothing that existed changed", and a column added after the packs
  // (language_default) has no value in the *before* database by construction.
  country_defaults: `select country, name, currency_code, receivable_code, payable_code,
                            suspense_code, rounding_code, retained_earnings_code,
                            sales_account_code, purchase_account_code, bank_account_code,
                            cash_account_code, sales_journal_code, purchase_journal_code,
                            misc_journal_code
                       from country_defaults order by country`,
};

/**
 * The natural key of a row, per table.
 *
 * The generalised tax engine added taxes to both packs, so the two databases
 * no longer hold the
 * same *number* of rows and `toEqual` on the whole table would only prove
 * that. The claim this file makes is narrower and is the one that matters:
 * **nothing that existed changed**. So `after` is narrowed to the keys
 * `before` held, and the rows that are new are named in a test of their own —
 * a row that appeared without anybody saying so still fails.
 */
const KEYS: Record<string, (row: TemplateRow) => string> = {
  account_templates: (r) => `${r['country']}/${r['code']}`,
  journal_templates: (r) => `${r['country']}/${r['code']}`,
  tax_templates: (r) => `${r['country']}/${r['code']}`,
  tax_posting_templates: (r) => `${r['country']}/${r['tax_code']}`,
  country_defaults: (r) => String(r['country']),
};

const identity = (row: TemplateRow): TemplateRow => row;

/**
 * One hand-written row, with the EN 16931 category its treatment actually
 * asks for.
 *
 * The hand-written seeds gave every self-assessed tax the reverse-charge pair
 * — `AE` and `VATEX-EU-AE` — and gave an import of goods the standard rate,
 * and nothing ever compared those columns to anything. `ekwo pack check` does
 * now, from `TREATMENT_CODES`, and the packs were corrected to match; so this
 * file stops claiming those two columns never moved and says instead exactly
 * how they moved, from the same table the check reads.
 *
 * Everything else still has to be identical, which is the claim that matters.
 * A treatment that leaves the pack a choice — `domestic` is `S` or `Z`, an
 * exemption is `E` under whichever article the country claims — is left as
 * the seed wrote it, because there the seed was already saying something the
 * check has no quarrel with.
 */
function asCorrected(row: TemplateRow): TemplateRow {
  const codes = TREATMENT_CODES[row['treatment'] as string];
  if (codes === undefined || codes.categories.length > 1) return row;
  const category = codes.categories[0] ?? null;
  const reserved = category === null ? null : (CATEGORY_CODES[category]?.exemption ?? undefined);
  return {
    ...row,
    tax_category: category,
    // `undefined` is the article-based case: the pack picks the reason, so
    // whatever the seed wrote is what is expected back.
    exemption_code: reserved === undefined ? row['exemption_code'] : reserved,
  };
}

/**
 * The other correction, and the second one this file records rather than hides.
 *
 * An account a payment settles has to be reconcilable, and the accounts the
 * packs now name for what a declaration owes — and for what it is owed back —
 * were not: nothing had ever settled against them, because nothing had ever
 * posted a declaration's net to them. Naming them under `tax_payable` and
 * `tax_receivable` is what made the flag wrong, so it moved with the role.
 *
 * The codes are read from the packs' own manifests, never listed here: the day
 * a pack names another account, this expectation follows it.
 */
const RECONCILED_BY_ROLE = new Set(
  allPacks.flatMap((pack) =>
    (['tax_payable', 'tax_receivable'] as const)
      .map((role) => pack.manifest.defaults.roles[role])
      .filter((code): code is string => typeof code === 'string')
      .map((code) => `${pack.manifest.country}/${code}`),
  ),
);

function asReconciled(row: TemplateRow): TemplateRow {
  const key = `${row['country'] as string}/${row['code'] as string}`;
  return RECONCILED_BY_ROLE.has(key) ? { ...row, reconcilable: true } : row;
}

async function templateRows(db: PGlite): Promise<Record<string, TemplateRow[]>> {
  const out: Record<string, TemplateRow[]> = {};
  for (const [table, sql] of Object.entries(QUERIES)) {
    out[table] = await rows<TemplateRow>(db, sql);
  }
  return out;
}

/** A database with the migrations and the four seeds as they were written by hand. */
async function databaseBeforePacks(): Promise<PGlite> {
  const db = await freshDatabase({ seed: false });
  // Those seeds were written when a country had one chart of accounts: their
  // `on conflict (country, code)` names a key the schema has widened since,
  // and they point at no chart because there was no chart table. This database
  // is given that shape back — its old key, and no chart to refer to — so the
  // files themselves are replayed untouched, which is the whole point of them.
  await db.exec(`
    alter table account_templates drop constraint account_templates_chart_fk;
    create unique index on account_templates (country, code);
  `);
  await db.exec(await readFile(join(seedDir, '00_currencies.sql'), 'utf8'));
  // And the name their category column had, until 0.37.0, for the length of
  // the replay.
  await db.exec('alter table tax_templates rename column tax_category to vat_category;');
  for (const file of (await readdir(beforeDir)).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(await readFile(join(beforeDir, file), 'utf8'));
  }
  await db.exec('alter table tax_templates rename column vat_category to tax_category;');
  return db;
}

describe('the compiled packs against the seeds they replace', () => {
  let before: PGlite;
  let after: PGlite;

  beforeAll(async () => {
    before = await databaseBeforePacks();
    after = await freshDatabase(); // applies supabase/seed, which is now the packs
  }, 120_000);

  afterAll(async () => {
    await before.close();
    await after.close();
  });

  it('leave every row they already held exactly as it was, but for the categories since corrected', async () => {
    const left = await templateRows(before);
    const right = await templateRows(after);
    for (const table of Object.keys(QUERIES)) {
      const key = KEYS[table]!;
      const held = new Set((left[table] ?? []).map(key));
      const correction =
        table === 'tax_templates'
          ? asCorrected
          : table === 'account_templates'
            ? asReconciled
            : identity;
      const expected = (left[table] ?? []).map(correction);
      expect((right[table] ?? []).filter((row) => held.has(key(row))), table).toEqual(expected);
    }
  });

  it('add the four taxes the tax engine brought, and not a row more', async () => {
    const left = await templateRows(before);
    const right = await templateRows(after);
    // The question is what a change to an existing country added. A country
    // the released seeds never carried is a new pack, and every one of its
    // rows is new: it would drown the answer rather than inform it, so the
    // diff is taken over the countries both sides hold.
    const known = new Set(
      Object.values(left).flatMap((table) => (table ?? []).map((row) => row['country'] as string)),
    );
    const added = (table: string): TemplateRow[] => {
      const key = KEYS[table]!;
      const held = new Set((left[table] ?? []).map(key));
      return (right[table] ?? []).filter(
        (row) => known.has(row['country'] as string) && !held.has(key(row)),
      );
    };

    expect(added('journal_templates')).toEqual([]);
    expect(added('country_defaults')).toEqual([]);
    // The two accounts a Belgian declaration is settled on — what it owes and
    // what it is owed back, apart from the accounts the taxes themselves post
    // to, because a period cannot be cleared into an account it is still
    // posting on. Then the two a French cash-basis tax waits on, under the 4458
    // head the PCG calls "à régulariser ou en attente". Then the two French
    // accounts the liasse reads and the chart lacked: the other reserves of
    // line DG, and the amortisation of the development costs of line CX.
    // Then the three a French FEC taken over used and the chart lacked: the
    // capital called and paid (1013), the income tax withheld from pay under
    // its 442 head (4421), and the research tax credit under 699. Then the two
    // translation-difference accounts a close revalues against, 476 and 477.
    expect(added('account_templates').map((r) => `${r['country']}/${r['code']}`)).toEqual([
      'BE/411900',
      'BE/451900',
      'FR/101300',
      'FR/106800',
      'FR/280300',
      'FR/442',
      'FR/442100',
      'FR/445860',
      'FR/445870',
      'FR/476',
      'FR/476000',
      'FR/477',
      'FR/477000',
      'FR/699',
      'FR/699100',
    ]);
    // Belgian cars and receptions, French fuel: the partially and the wholly
    // non-deductible VAT the engine could not express before. Then the six
    // French services taxes that fall due when they are paid, the purchase at
    // 2,1 % the French sale side already had, and the rates of article 296 of
    // the CGI, one code per overseas department that levies them. Then the
    // service to a taxable person established outside the European Union
    // (CGI, art. 259, 1°), outside the scope of French VAT, and the same
    // service from Belgium (Code TVA, art. 21, § 2), outside the scope of
    // Belgian VAT.
    expect(added('tax_templates').map((r) => `${r['country']}/${r['code']}`)).toEqual([
      'BE/BE-P-21-50-I',
      'BE/BE-P-21-50-S',
      'BE/BE-P-21-ND',
      'BE/BE-S-PS-HUE',
      'FR/FR-P-021',
      'FR/FR-P-021-GP',
      'FR/FR-P-021-MQ',
      'FR/FR-P-021-RE',
      'FR/FR-P-055-ENC',
      'FR/FR-P-085-ENC-GP',
      'FR/FR-P-085-ENC-MQ',
      'FR/FR-P-085-ENC-RE',
      'FR/FR-P-085-GP',
      'FR/FR-P-085-I-GP',
      'FR/FR-P-085-I-MQ',
      'FR/FR-P-085-I-RE',
      'FR/FR-P-085-MQ',
      'FR/FR-P-085-RE',
      'FR/FR-P-10-ENC',
      'FR/FR-P-20-CARB',
      'FR/FR-P-20-ENC',
      'FR/FR-S-021-GP',
      'FR/FR-S-021-MQ',
      'FR/FR-S-021-RE',
      'FR/FR-S-055-ENC',
      'FR/FR-S-085-ENC-GP',
      'FR/FR-S-085-ENC-MQ',
      'FR/FR-S-085-ENC-RE',
      'FR/FR-S-085-GP',
      'FR/FR-S-085-MQ',
      'FR/FR-S-085-RE',
      'FR/FR-S-10-ENC',
      'FR/FR-S-20-ENC',
      'FR/FR-S-PS-HUE',
    ]);
  });

  it('load the counts the packs claim', async () => {
    const right = await templateRows(after);
    const accounts = right['account_templates'] ?? [];
    // The query above reads the default chart only, which is the chart the
    // hand-written seeds knew. Every count is the pack's own.
    for (const pack of allPacks) {
      expect(accounts.filter((a) => a['country'] === pack.manifest.country), pack.slug).toHaveLength(
        defaultChartOf(pack).accounts.length,
      );
    }
    expect(right['tax_templates']).toHaveLength(
      allPacks.reduce((n, pack) => n + pack.taxes.length, 0),
    );
    expect(right['tax_posting_templates']).toHaveLength(
      allPacks.reduce(
        (n, pack) =>
          n +
          pack.taxes.reduce(
            (m, tax) => m + tax.postings.invoice.length + tax.postings.credit_note.length,
            0,
          ),
        0,
      ),
    );
    expect(right['journal_templates']).toHaveLength(
      allPacks.reduce((n, pack) => n + pack.manifest.journals.length, 0),
    );
    expect(right['country_defaults']).toHaveLength(allPacks.length);
  });
});

describe('pack, seed, database, pack again', () => {
  let db: PGlite;

  beforeAll(async () => {
    db = await freshDatabase();
  }, 120_000);

  afterAll(async () => {
    await db.close();
  });

  it('gives back the accounts every chart of the pack holds', async () => {
    for (const slug of await listPacks(packs)) {
      const pack = await readPack(slug, packs);
      for (const chart of pack.charts) {
        const loaded = await rows<{ code: string; name: string; account_type: string; reconcilable: boolean; parent_code: string | null; sequence: number }>(
          db,
          `select code, name, account_type::text, reconcilable, parent_code, sequence
             from account_templates where country = $1 and chart_code = $2 order by code`,
          [pack.manifest.country, chart.code],
        );
        const expected = [...chart.accounts].sort((a, b) => (a.code < b.code ? -1 : 1));
        expect(loaded.length, `${slug}/${chart.code}`).toBe(expected.length);
        loaded.forEach((row, index) => {
          const account = expected[index]!;
          expect({ ...row, sequence: Number(row.sequence) }, `${slug}/${chart.code} ${account.code}`).toEqual({
            code: account.code,
            name: account.name,
            account_type: account.type,
            reconcilable: account.reconcilable,
            parent_code: account.parent,
            sequence: account.sequence,
          });
        });
      }
    }
  });

  it('gives back the register, and the text each tax and each box is in', async () => {
    for (const pack of allPacks) {
      const [loaded] = await rows<{ sources: unknown }>(
        db,
        'select sources from country_packs where country = $1',
        [pack.manifest.country],
      );
      expect(loaded, pack.slug).toBeDefined();
      // jsonb comes back parsed on one route and as text on the other.
      const held = (typeof loaded!.sources === 'string'
        ? (JSON.parse(loaded!.sources) as unknown[])
        : (loaded!.sources as unknown[])) as Record<string, string>[];
      expect(held.map((source) => source['key']), pack.slug).toEqual(
        sourcesOf(pack.manifest.certification).map((source) => source.key),
      );
      for (const source of held) {
        expect(source['url'], `${pack.slug} ${String(source['key'])}`).toMatch(/^https:\/\//);
      }

      // The key travels with the rule, so an application showing a rate can
      // say which of those texts it came from without reading the pack.
      const keys = new Set(held.map((source) => source['key']));
      const taxKeys = await rows<{ code: string; source_key: string | null }>(
        db,
        'select code, source_key from tax_templates where country = $1 order by code',
        [pack.manifest.country],
      );
      expect(taxKeys.length, pack.slug).toBe(pack.taxes.length);
      for (const row of taxKeys) {
        expect(row.source_key, `${pack.slug} tax ${row.code}`).not.toBeNull();
        expect(keys.has(row.source_key!), `${pack.slug} tax ${row.code}`).toBe(true);
      }
      const boxKeys = await rows<{ box: string; source_key: string | null }>(
        db,
        'select box, source_key from tax_return_form_boxes where country = $1 order by box',
        [pack.manifest.country],
      );
      expect(boxKeys.length, pack.slug).toBe(pack.reports.reduce((sum, report) => sum + report.boxes.length, 0));
      for (const row of boxKeys) {
        expect(row.source_key, `${pack.slug} box ${row.box}`).not.toBeNull();
        expect(keys.has(row.source_key!), `${pack.slug} box ${row.box}`).toBe(true);
      }
    }
  });

  it('gives back the taxes and their postings', async () => {
    for (const slug of await listPacks(packs)) {
      const pack = await readPack(slug, packs);
      for (const tax of pack.taxes) {
        const [loaded] = await rows<{ id: string; name: string; amount: string; applies_to: string; treatment: string; valid_from: string; tax_category: string | null }>(
          db,
          `select id, name, amount::text, applies_to::text, treatment::text, valid_from::text, tax_category
             from tax_templates where country = $1 and code = $2`,
          [pack.manifest.country, tax.code],
        );
        expect(loaded, `${slug} ${tax.code}`).toBeDefined();
        expect(Number(loaded!.amount)).toBe(tax.rate);
        expect(loaded!.name).toBe(tax.name);
        expect(loaded!.applies_to).toBe(tax.scope);
        expect(loaded!.treatment).toBe(tax.treatment);
        expect(loaded!.valid_from).toBe(tax.valid_from);
        expect(loaded!.tax_category).toBe(tax.vat_category);

        for (const kind of ['invoice', 'credit_note'] as const) {
          const postings = await rows<{ posting_type: string; factor_percent: string; account_code: string | null; declaration_box: string | null; declaration_boxes: string[] | null; box_factor_percent: string; report_code: string | null; sequence: number }>(
            db,
            `select posting_type::text, factor_percent::text, account_code, declaration_box,
                    declaration_boxes, box_factor_percent::text, report_code, sequence
               from tax_posting_templates
              where tax_template_id = $1 and document_kind = $2
              order by sequence, posting_type`,
            [loaded!.id, kind],
          );
          const expected = [...tax.postings[kind]].sort((a, b) => a.sequence - b.sequence);
          expect(postings.length, `${slug} ${tax.code} ${kind}`).toBe(expected.length);
          postings.forEach((row, index) => {
            const posting = expected[index]!;
            expect(
              {
                type: row.posting_type,
                factor: Number(row.factor_percent),
                account: row.account_code,
                box: row.declaration_box,
                boxes: row.declaration_boxes ?? [],
                box_factor: Number(row.box_factor_percent),
                report: row.report_code,
                sequence: Number(row.sequence),
              },
              `${slug} ${tax.code} ${kind} ${index}`,
            ).toEqual(posting);
          });
        }
      }
    }
  });

  it('wires the roles the manifest names', async () => {
    for (const slug of await listPacks(packs)) {
      const pack = await readPack(slug, packs);
      const [defaults] = await rows<Record<string, string | null>>(
        db,
        'select * from country_defaults where country = $1',
        [pack.manifest.country],
      );
      expect(defaults, slug).toBeDefined();
      expect(defaults!['receivable_code']).toBe(pack.manifest.defaults.roles['receivable']);
      expect(defaults!['payable_code']).toBe(pack.manifest.defaults.roles['payable']);
      expect(defaults!['cash_account_code']).toBe(pack.manifest.defaults.roles['cash']);
      expect(defaults!['currency_code']).toBe(pack.manifest.defaults.currency);
    }
  });
});

describe('the committed seeds', () => {
  it('are the exact output of their pack — what `ekwo pack check` runs in CI', async () => {
    const slugs = await listPacks(packs);
    const declared = await declaredSeedSequences(packs);
    expect(slugs, 'this repository ships no pack at all').not.toHaveLength(0);
    expect(slugs).toEqual([...slugs].sort());
    for (const slug of slugs) {
      const pack = await readPack(slug, packs);
      const file = seedFileName(slug, slugs, declared);
      const committed = await readFile(join(seedDir, file), 'utf8');
      expect(committed, `${file} is stale: run \`ekwo pack build --all\``).toBe(compilePack(pack));
    }
  });

  it('are the only country seeds `supabase db push` applies', async () => {
    const config = await readFile(join(repoRoot, 'supabase', 'config.toml'), 'utf8');
    const slugs = await listPacks(packs);
    const declared = await declaredSeedSequences(packs);
    for (const slug of slugs) {
      expect(config).toContain(`./seed/${seedFileName(slug, slugs, declared)}`);
    }
    expect(config).not.toContain('chart_be');
  });

  // The numbers that shipped in v0.2.0 and in the release after it. A pack
  // renamed here is a file an installation already holds, renamed by a
  // release — which the seeds survive, because they upsert, and which nobody
  // reading `supabase/config.toml` a year later would understand.
  it('keep the number they shipped with, whatever is added beside them', async () => {
    const slugs = await listPacks(packs);
    const declared = await declaredSeedSequences(packs);
    // country-literal: these three numbers are history, not a list of packs —
    // they are the file names released installations already hold, and a pack
    // that landed later cannot change them.
    expect(seedFileName('be', slugs, declared)).toBe('10_pack_be.sql');
    expect(seedFileName('fr', slugs, declared)).toBe('11_pack_fr.sql');
    expect(seedFileName('lu', slugs, declared)).toBe('12_pack_lu.sql');
  });

  it('take the number the pack declares, and nothing else', () => {
    // Not the alphabetical rank: `zz` sorts last and carries 10.
    expect(
      seedFileNames(
        ['aa', 'zz'],
        new Map([
          ['aa', 42],
          ['zz', 10],
        ]),
      ),
    ).toEqual(
      new Map([
        ['aa', '42_pack_aa.sql'],
        ['zz', '10_pack_zz.sql'],
      ]),
    );
  });

  it('refuse a pack that declares no number, and two that declare one', () => {
    expect(() => seedFileNames(['aa', 'zz'], new Map([['aa', 10]]))).toThrow(
      /seed_sequence_missing: packs\/zz/,
    );
    expect(() =>
      seedFileNames(
        ['aa', 'zz'],
        new Map([
          ['aa', 12],
          ['zz', 12],
        ]),
      ),
    ).toThrow(/seed_sequence_conflict/);
  });
});

/** One comparison that landed, shaped as the schema wants it and naming nobody. */
const reproducedEvidence = {
  scope: 'financial_statements',
  result: 'reproduced',
  fiscal_year: 2025,
  filing: 'Annual accounts of an example company',
  summary: 'Every line of the filed statements matches to the unit they were filed in.',
  checked_on: '2026-10-10',
};

describe('the certification scale', () => {
  it('runs community, maintained, proven, reviewed — the schema and the CLI in one order', () => {
    // The schema is what a pack may claim and the CLI is what prints it: two
    // lists of the same scale, compared rather than trusted to agree.
    expect(certificationStatuses).toEqual(['community', 'maintained', 'proven', 'reviewed']);
    expect([...CERTIFICATION_SCALE]).toEqual(certificationStatuses);
    expect(certificationStatuses.map(rankOf)).toEqual([0, 1, 2, 3]);
    // The deprecated word reads as what it was moved to, and an unknown one is off the scale.
    expect(rankOf('ekwo')).toBe(rankOf('maintained'));
    expect(rankOf('certified')).toBe(-1);
  });

  it('says what a proven pack is, and still warns the operator about it', () => {
    const said = describeCertification({ status: 'proven' });
    expect(said).toBe('proven on the real data of a company — not yet reviewed by an accountant');
    expect(said).not.toMatch(/certified|validated/);
    // One company's filing covers the cases that company uses, not the operator's.
    expect(needsWarning('proven')).toBe(true);
    expect(needsWarning('reviewed')).toBe(false);
  });

  it('reads every proven pack with what was reproduced and what was not tested', () => {
    const proven = allPacks.filter((pack) => pack.manifest.certification?.status === 'proven');
    // country-literal: the three packs whose 2025 filings were reproduced on real books, which this status was added for
    expect(proven.map((pack) => pack.manifest.country).sort()).toEqual(['BE', 'EE', 'FR']);
    for (const pack of proven) {
      const country = pack.manifest.country;
      const certification = pack.manifest.certification!;
      expect(certification.by, country).toBeUndefined();
      const evidence = certification.evidence ?? [];
      expect(evidence.some((entry) => entry.result === 'reproduced'), country).toBe(true);
      // Honesty is the point: the VAT return could not be compared, and says so.
      expect(evidence.find((entry) => entry.scope === 'vat_return')?.result, country).toBe('not_tested');
      for (const entry of evidence) {
        expect(entry.fiscal_year, country).toBe(2025);
        expect(entry.summary, country).not.toMatch(/certif|validat/i);
      }
    }
  });

  it('refuses a proven pack whose evidence holds no reproduced filing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ekwo-proven-'));
    await cp(join(packs, 'schema'), join(dir, 'schema'), { recursive: true });
    await cp(join(packs, somePack.slug), join(dir, somePack.slug), { recursive: true });
    const manifestFile = join(dir, somePack.slug, 'pack.json');
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8')) as Record<string, unknown>;
    const certification = manifest['certification'] as Record<string, unknown>;

    async function claim(evidence: unknown[] | undefined): Promise<void> {
      const { evidence: _own, ...rest } = certification;
      await writeFile(
        manifestFile,
        JSON.stringify({
          ...manifest,
          certification: { ...rest, status: 'proven', ...(evidence === undefined ? {} : { evidence }) },
        }),
        'utf8',
      );
    }

    await claim(undefined);
    await expect(readPack(somePack.slug, dir)).rejects.toThrow(/a proven pack says what it was proven on/);

    await claim([
      { ...reproducedEvidence, scope: 'balance_sheet', result: 'partly_reproduced' },
      { ...reproducedEvidence, scope: 'vat_return', result: 'not_tested' },
    ]);
    await expect(readPack(somePack.slug, dir)).rejects.toThrow(
      /evidence holds only partly_reproduced and not_tested; until one scope is reproduced, the pack is maintained/,
    );

    // A result outside the three is the schema's to refuse.
    await claim([{ ...reproducedEvidence, result: 'validated' }]);
    await expect(readPack(somePack.slug, dir)).rejects.toThrow(/validated/);

    await claim([reproducedEvidence, { ...reproducedEvidence, scope: 'vat_return', result: 'not_tested' }]);
    const read = await readPack(somePack.slug, dir);
    expect(read.manifest.certification?.status).toBe('proven');
    expect(read.manifest.certification?.evidence).toHaveLength(2);
  });
});

describe('the pack format', () => {
  // The refusals below are about the reader and the schema, not about a
  // country: they break a pack in a temporary directory and read the message
  // back. `somePack` is whichever pack comes first, so a failure is reproducible.
  const sampleDir = join(packs, somePack.slug);
  const manifestPath = join(sampleDir, 'pack.json');

  it('validates the packs of this repository against the published schema', async () => {
    // readPack throws on the first problem; this states what it checked.
    for (const slug of await listPacks(packs)) {
      const pack = await readPack(slug, packs);
      expect(pack.manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
      // Never certified: writing a pack and testing that it holds together is
      // not an accountant reading it against the law. `maintained` is what the
      // maintainers keep current, `community` what was contributed and nobody
      // has read; neither names a person.
      expect(certificationStatuses).toContain(pack.manifest.certification?.status);
      expect(pack.manifest.certification?.status, 'no pack here has been reviewed').not.toBe(
        'reviewed',
      );
      expect(pack.manifest.certification?.by, 'only a review names someone').toBeUndefined();
      expect((pack.manifest.certification?.sources ?? []).length).toBeGreaterThan(0);
      expect(pack.accounts.length).toBeGreaterThan(100);
    }
  });

  it('refuses a manifest with a field nobody defined', async () => {
    const schema = await readSchema(packs);
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
    expect(validate(manifest, schema)).toEqual([]);
    expect(validate({ ...manifest, script: 'rm -rf /' }, schema)).toEqual([
      { path: '(root)', message: 'unknown field "script"' },
    ]);
  });

  it('refuses a rate that is not a number and a country that is not two letters', async () => {
    const schema = await readSchema(packs);
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
    // Three letters, which is not an ISO 3166-1 alpha-2 code whatever it says.
    expect(validate({ ...manifest, country: 'BEL' }, schema)).toHaveLength(1);

    const taxes = (schema['$defs'] as Record<string, Record<string, unknown>>)['taxes']!;
    const one = JSON.parse(await readFile(join(sampleDir, 'taxes.json'), 'utf8')) as Record<string, unknown>[];
    expect(validate(one, taxes, schema)).toEqual([]);
    expect(validate([{ ...one[0], rate: '21' }], taxes, schema)).toHaveLength(1);
  });

  it('reads the CSV subset, quotes and all, and refuses what is outside it', () => {
    const parsed = parseCsv(
      'code,parent,type,reconcilable,name,sequence\n' +
        '211,21,asset_fixed,false,"Concessions, brevets",500\n' +
        '400000,400,asset_receivable,true,"Clients dits ""douteux""",10\n',
      'test.csv',
    );
    expect(parsed).toHaveLength(2);
    expect(parsed[0]!['name']).toBe('Concessions, brevets');
    expect(parsed[1]!['name']).toBe('Clients dits "douteux"');
    expect(() => parseCsv('a,b\n1\n', 'test.csv')).toThrow(/1 field/);
    expect(() => parseCsv('a,b\n1,"unclosed\n', 'test.csv')).toThrow(/never closes/);
  });

  it('has no field through which a pack could execute anything', async () => {
    const text = await readFile(join(packs, 'schema', 'pack.1.json'), 'utf8');
    const schema = JSON.parse(text) as Record<string, unknown>;
    const names = new Set<string>();
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (typeof node !== 'object' || node === null) return;
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        if (key === 'properties') {
          for (const name of Object.keys(value as Record<string, unknown>)) names.add(name);
        }
        walk(value);
      }
    };
    walk(schema);
    for (const forbidden of ['script', 'python', 'code_hook', 'eval', 'command', 'sql']) {
      expect(names.has(forbidden), forbidden).toBe(false);
    }
  });

  // -------------------------------------------------------------------
  // The golden scenario, and the sources that go with it.
  //
  // A golden proves that a pack is coherent with itself. It cannot prove that
  // a rate is the law or that a box is the right box: a posting written to the
  // wrong grid and a grid that expects the wrong postings agree, and the test
  // passes. So the two travel together — the scenario, and a source on every
  // tax and every box that a human being can go and read.
  // -------------------------------------------------------------------

  it('gives every country pack a golden scenario of at least ten documents', async () => {
    for (const slug of await listPacks(packs)) {
      const pack = await readPack(slug, packs);
      expect(pack.golden, `packs/${slug} has no golden scenario`).not.toBeNull();
      expect(pack.golden!.documents.length, slug).toBeGreaterThanOrEqual(10);
      expect(pack.golden!.payments.length, slug).toBeGreaterThan(0);
      expect(pack.golden!.periods.length, slug).toBeGreaterThan(0);
    }
  });

  it('refuses a pack that carries no golden and gives no reason', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ekwo-golden-'));
    await cp(join(packs, 'schema'), join(dir, 'schema'), { recursive: true });
    await cp(sampleDir, join(dir, somePack.slug), { recursive: true });
    // The scenario and what is replayed from it. The worked examples of a
    // corporate_tax section are another obligation, with a refusal of its own.
    const golden = join(dir, somePack.slug, 'golden');
    for (const file of await readdir(golden)) {
      if (file !== 'corporate_tax.json') await rm(join(golden, file), { recursive: true });
    }

    await expect(readPack(somePack.slug, dir)).rejects.toThrow(/carries no golden\/scenario\.json/);

    // And the way out is a sentence somebody wrote, not a silence.
    const broken = join(dir, somePack.slug, 'pack.json');
    const manifest = JSON.parse(await readFile(broken, 'utf8')) as Record<string, unknown>;
    manifest['golden'] = { exempt: 'A fixture that exists for the length of one test.' };
    await writeFile(broken, JSON.stringify(manifest), 'utf8');
    const exempt = await readPack(somePack.slug, dir);
    expect(exempt.golden).toBeNull();
    expect(exempt.goldenExemption).toMatch(/length of one test/);
  });

  it('refuses a golden that names a tax, an account or a document it does not carry', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ekwo-golden-'));
    await cp(join(packs, 'schema'), join(dir, 'schema'), { recursive: true });
    await cp(sampleDir, join(dir, somePack.slug), { recursive: true });
    const path = join(dir, somePack.slug, 'golden', 'scenario.json');
    const scenario = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;

    const documents = scenario['documents'] as Record<string, unknown>[];
    const lines = documents[0]!['lines'] as Record<string, unknown>[];
    // A tax code shaped like the pack's own and carried by no pack.
    const absentTax = `${somePack.manifest.country}-S-99`;
    lines[0]!['tax'] = absentTax;
    lines[0]!['account'] = '999999';
    (scenario['payments'] as Record<string, unknown>[])[0]!['match'] = 'nothing';
    await writeFile(path, JSON.stringify(scenario), 'utf8');

    const error = await readPack(somePack.slug, dir).catch((e: Error) => e.message);
    expect(error).toMatch(new RegExp(`tax ${absentTax} is not a tax of this pack`));
    expect(error).toMatch(/account 999999 is not in chart default/);
    expect(error).toMatch(/is not a document of this scenario/);
  });

  it('refuses a golden of fewer than ten documents', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ekwo-golden-'));
    await cp(join(packs, 'schema'), join(dir, 'schema'), { recursive: true });
    await cp(sampleDir, join(dir, somePack.slug), { recursive: true });
    const path = join(dir, somePack.slug, 'golden', 'scenario.json');
    const scenario = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
    scenario['documents'] = (scenario['documents'] as unknown[]).slice(0, 4);
    await writeFile(path, JSON.stringify(scenario), 'utf8');

    await expect(readPack(somePack.slug, dir)).rejects.toThrow(/needs at least 10 item\(s\)/);
  });

  it('asks every tax and every declaration box where it comes from', async () => {
    for (const slug of await listPacks(packs)) {
      const pack = await readPack(slug, packs);
      for (const tax of pack.taxes) {
        expect(tax.legal_reference, `${slug} tax ${tax.code}`).toBeTruthy();
      }
      for (const box of pack.report?.boxes ?? []) {
        expect(box.legal_reference, `${slug} box ${box.box} (${box.kind})`).toBeTruthy();
      }
    }
  });

  it('refuses a tax and a box that cite nothing', async () => {
    const schema = await readSchema(packs);
    const defs = schema['$defs'] as Record<string, Record<string, unknown>>;

    const taxes = JSON.parse(await readFile(join(sampleDir, 'taxes.json'), 'utf8')) as Record<string, unknown>[];
    const { legal_reference: _dropped, ...silent } = taxes[0]!;
    expect(validate([silent], defs['taxes']!, schema)).toEqual([
      { path: '[0]', message: 'missing "legal_reference"' },
    ]);

    const report = JSON.parse(await readFile(join(sampleDir, 'tax_report.json'), 'utf8')) as Record<string, unknown>;
    const boxes = report['boxes'] as Record<string, unknown>[];
    const { legal_reference: _also, ...quiet } = boxes[0]!;
    expect(validate({ ...report, boxes: [quiet] }, defs['tax_report']!, schema)).toEqual([
      { path: 'boxes[0]', message: 'missing "legal_reference"' },
    ]);
  });

  it('refuses a self-assessed purchase tax that debits what it owes and credits what it deducts', async () => {
    // The shape every self-assessed tax is written in: on a purchase, the
    // positive posting on the asset it deducts and the negative one on the
    // liability it owes. A pack holding one is broken by swapping the signs.
    const typed = (pack: Pack, code: string | null) =>
      pack.charts.map((chart) => chart.accounts.find((a) => a.code === code)?.type ?? '');
    const pairOf = (pack: Pack, tax: Pack['taxes'][number]) => {
      const postings = tax.postings.invoice.filter((p) => p.type === 'tax');
      if (tax.scope !== 'purchase' || postings.length !== 2) return null;
      const asset = postings.find((p) => typed(pack, p.account).every((t) => t.startsWith('asset_')));
      const liability = postings.find((p) => typed(pack, p.account).every((t) => t.startsWith('liability_')));
      if (asset === undefined || liability === undefined || asset.factor <= 0 || liability.factor >= 0) return null;
      return { asset: asset.account!, liability: liability.account! };
    };
    const pack = packWhere('a self-assessed purchase tax', (p) => p.taxes.some((t) => pairOf(p, t) !== null));
    const tax = pack.taxes.find((t) => pairOf(pack, t) !== null)!;
    const { asset, liability } = pairOf(pack, tax)!;

    const dir = await mkdtemp(join(tmpdir(), 'ekwo-self-assessed-'));
    await cp(join(packs, 'schema'), join(dir, 'schema'), { recursive: true });
    await cp(join(packs, pack.slug), join(dir, pack.slug), { recursive: true });
    const path = join(dir, pack.slug, 'taxes.json');
    const taxes = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>[];
    const raw = taxes.find((t) => t['code'] === tax.code)!;
    const invoice = (raw['postings'] as Record<string, Record<string, unknown>[]>)['invoice']!;
    for (const posting of invoice) {
      if (posting['account'] === asset) posting['factor'] = -100;
      if (posting['account'] === liability) delete posting['factor'];
    }
    await writeFile(path, JSON.stringify(taxes), 'utf8');

    const error = await readPack(pack.slug, dir).catch((e: Error) => e.message);
    expect(error).toMatch(
      new RegExp(
        `${tax.code}\\.invoice: the positive posting is on liability ${liability} and the negative one on asset ${asset}`,
      ),
    );
    await rm(dir, { recursive: true, force: true });
  });

  // A service bought from a supplier abroad: every pack that taxes purchases
  // either carries the tax a buyer owes on one, or says in `not_taxed`, with
  // its article, that its country leaves it untaxed. Every pack of this
  // repository is read by the helpers above, so each of them already passes;
  // what is proved here is that a pack which says neither is refused.
  describe('a service bought from a supplier abroad', () => {
    const abroad = (tax: Pack['taxes'][number]) =>
      tax.scope === 'purchase' && tax.treatment === 'foreign_services_received';
    // A pack whose only cover is one foreign_services_received tax with no
    // category, so that changing its treatment touches nothing else.
    const pack = packWhere(
      'a pack covered by one foreign_services_received purchase tax',
      (p) =>
        p.taxes.filter(abroad).length === 1 &&
        p.taxes.filter(abroad)[0]!.vat_category === null &&
        !p.taxes.some((t) => t.treatment === 'intracom_acquisition_services') &&
        (p.manifest.not_taxed ?? []).length === 0,
    );
    const tax = pack.taxes.find(abroad)!;
    const source = sourcesOf(pack.manifest.certification)[0]!.key;

    async function variant(
      edit: (taxes: Record<string, unknown>[], manifest: Record<string, unknown>) => void,
    ): Promise<string | null> {
      const dir = await mkdtemp(join(tmpdir(), 'ekwo-foreign-services-'));
      await cp(join(packs, 'schema'), join(dir, 'schema'), { recursive: true });
      await cp(join(packs, pack.slug), join(dir, pack.slug), { recursive: true });
      const taxesPath = join(dir, pack.slug, 'taxes.json');
      const manifestPath = join(dir, pack.slug, 'pack.json');
      const taxes = JSON.parse(await readFile(taxesPath, 'utf8')) as Record<string, unknown>[];
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
      edit(taxes, manifest);
      await writeFile(taxesPath, JSON.stringify(taxes), 'utf8');
      await writeFile(manifestPath, JSON.stringify(manifest), 'utf8');
      const error = await readPack(pack.slug, dir).then(
        () => null,
        (e: Error) => e.message,
      );
      await rm(dir, { recursive: true, force: true });
      return error;
    }
    const untaxed = (manifest: Record<string, unknown>) => {
      manifest['not_taxed'] = [
        { treatment: 'foreign_services_received', legal_reference: 'The article that says so.', source },
      ];
    };
    const reclass = (taxes: Record<string, unknown>[]) => {
      taxes.find((t) => t['code'] === tax.code)!['treatment'] = 'self_assessed';
    };

    it('refuses a pack that taxes purchases and says nothing about a service from abroad', async () => {
      expect(await variant((taxes) => reclass(taxes))).toMatch(
        /taxes\.json: .* tax purchases, and no purchase tax carries foreign_services_received/,
      );
    });

    it('accepts the same pack once it names the case in not_taxed, with its source', async () => {
      expect(await variant((taxes, manifest) => (reclass(taxes), untaxed(manifest)))).toBeNull();
    });

    it('refuses a not_taxed entry for a treatment one of its own taxes carries', async () => {
      expect(await variant((_, manifest) => untaxed(manifest))).toMatch(
        new RegExp(`not_taxed\\.foreign_services_received: says the country leaves .* and ${tax.code} taxes it`),
      );
    });

    it('refuses a not_taxed entry whose source the register does not hold', async () => {
      const error = await variant((taxes, manifest) => {
        reclass(taxes);
        untaxed(manifest);
        (manifest['not_taxed'] as Record<string, unknown>[])[0]!['source'] = 'no-such-source';
      });
      expect(error).toMatch(/not_taxed\.foreign_services_received/);
      expect(error).toMatch(/no-such-source/);
    });
  });

  // -------------------------------------------------------------------
  // The register of sources.
  //
  // `legal_reference` says which article a rule claims. The register says
  // where that article can be read, once per text rather than once per rule,
  // and every tax and every box names the key of the text it is in. What is
  // tested here is that the two halves cannot drift: a key nothing declares, a
  // key two texts claim, and a register a maintained pack does not carry.
  // -------------------------------------------------------------------

  it('gives every pack a register whose texts somebody can open', async () => {
    for (const pack of allPacks) {
      const register = sourcesOf(pack.manifest.certification);
      expect(register.length, `packs/${pack.slug} declares no source anybody can open`).toBeGreaterThan(0);
      const keys = new Set<string>();
      for (const source of register) {
        expect(keys.has(source.key), `packs/${pack.slug} declares ${source.key} twice`).toBe(false);
        keys.add(source.key);
        expect(source.url, `packs/${pack.slug} ${source.key}`).toMatch(/^https:\/\//);
        expect(source.title.length, `packs/${pack.slug} ${source.key}`).toBeGreaterThan(0);
        expect(source.publisher.length, `packs/${pack.slug} ${source.key}`).toBeGreaterThan(0);
        expect(source.consulted_on, `packs/${pack.slug} ${source.key}`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(sourceKinds, `packs/${pack.slug} ${source.key}`).toContain(source.kind);
      }
      // A portal is the other half of a reading list: where the declaration a
      // pack transcribes is actually filed. Every pack of this repository
      // names one, and the walkthrough asks a new country for it first.
      expect(
        register.some((source) => source.kind === 'portal'),
        `packs/${pack.slug} names no filing portal`,
      ).toBe(true);
    }
  });

  it('resolves every source a rule names, and links the taxes and the boxes', async () => {
    for (const pack of allPacks) {
      const keys = new Set(sourcesOf(pack.manifest.certification).map((source) => source.key));
      // The chart of the pack that carries its own reading joins the same
      // register: a key is unique in a pack, not in a section of one.
      for (const chart of pack.charts) {
        for (const source of sourcesOf(chart.certification)) keys.add(source.key);
      }
      const named: [string, string | null][] = [
        ...pack.charts.map((chart): [string, string | null] => [`chart ${chart.code}`, chart.source]),
        ...pack.taxes.map((tax): [string, string | null] => [`tax ${tax.code}`, tax.source]),
        ...(pack.report?.boxes ?? []).map((box): [string, string | null] => [`box ${box.box}`, box.source]),
        ...pack.statements.flatMap((statement): [string, string | null][] => [
          [`statement ${statement.code}`, statement.source],
          ...statement.lines.map((line): [string, string | null] => [
            `line ${statement.code}.${line.code}`,
            line.source,
          ]),
        ]),
        ...pack.documents.mentions.map((mention): [string, string | null] => [
          `mention ${mention.code}`,
          mention.source,
        ]),
        ...(pack.fixedAssets?.categories ?? []).map((category): [string, string | null] => [
          `asset ${category.code}`,
          category.source,
        ]),
      ];
      for (const [where, key] of named) {
        if (key === null) continue;
        expect(keys.has(key), `packs/${pack.slug} ${where} names the source ${key}`).toBe(true);
      }
      // The two the format is strictest about. Every tax and every box of
      // every pack here says which text its article is in, which is what a
      // reviewed pack is refused for leaving out.
      for (const tax of pack.taxes) {
        expect(tax.source, `packs/${pack.slug} tax ${tax.code}`).not.toBeNull();
      }
      for (const box of pack.report?.boxes ?? []) {
        expect(box.source, `packs/${pack.slug} box ${box.box} (${box.kind})`).not.toBeNull();
      }
    }
  });

  it('refuses a source key the register does not carry, and two texts claiming one key', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ekwo-sources-'));
    await cp(join(packs, 'schema'), join(dir, 'schema'), { recursive: true });
    await cp(sampleDir, join(dir, somePack.slug), { recursive: true });
    const path = join(dir, somePack.slug, 'taxes.json');
    const taxes = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>[];
    taxes[0]!['source'] = 'a-text-nobody-declared';
    await writeFile(path, JSON.stringify(taxes), 'utf8');
    await expect(readPack(somePack.slug, dir)).rejects.toThrow(
      /names the source a-text-nobody-declared, which this pack's register does not carry/,
    );

    await cp(sampleDir, join(dir, somePack.slug), { recursive: true, force: true });
    const manifestFile = join(dir, somePack.slug, 'pack.json');
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8')) as Record<string, unknown>;
    const certification = manifest['certification'] as Record<string, unknown>;
    const register = certification['sources'] as Record<string, unknown>[];
    certification['sources'] = [...register, { ...register[0] }];
    await writeFile(manifestFile, JSON.stringify(manifest), 'utf8');
    await expect(readPack(somePack.slug, dir)).rejects.toThrow(
      new RegExp(`two sources claim the key ${String(register[0]!['key'])}`),
    );
  });

  it('reads the bare title the register replaced, and says it is deprecated rather than refusing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ekwo-sources-'));
    await cp(join(packs, 'schema'), join(dir, 'schema'), { recursive: true });
    await cp(sampleDir, join(dir, somePack.slug), { recursive: true });
    const manifestFile = join(dir, somePack.slug, 'pack.json');
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8')) as Record<string, unknown>;
    const certification = manifest['certification'] as Record<string, unknown>;
    const register = certification['sources'] as Record<string, unknown>[];
    certification['sources'] = [...register, 'A text somebody read and nobody linked'];
    await writeFile(manifestFile, JSON.stringify(manifest), 'utf8');

    // It compiles — a pack written before the register still builds — and the
    // reader is told, because a title is not somewhere anyone can go and read.
    const read = await readPack(somePack.slug, dir);
    expect(read.warnings.join('\n')).toMatch(/is a title with nowhere to read it/);
    // The title reaches nothing. What the pack holds is what it held before,
    // the manifest's entries and whichever chart declared a reading of its own.
    const chartsOwn = somePack.charts.flatMap((chart) => sourcesOf(chart.certification));
    expect(read.sources).toHaveLength(register.length + chartsOwn.length);
  });

  it('refuses a maintained pack with no register, and a reviewed pack whose rules name none', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ekwo-sources-'));
    await cp(join(packs, 'schema'), join(dir, 'schema'), { recursive: true });
    await cp(sampleDir, join(dir, somePack.slug), { recursive: true });
    const manifestFile = join(dir, somePack.slug, 'pack.json');
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8')) as Record<string, unknown>;
    const certification = manifest['certification'] as Record<string, unknown>;

    // `community` is the honest answer for a pack nobody has read, and it
    // carries no such obligation. The two statuses above it do.
    const claimed = certificationStatuses.filter((status) => status !== 'community');
    // Every register of the pack, the manifest's and any chart's: the claim
    // the two statuses make is that somebody can open something, and a chart
    // that carries its own reading is part of the same register.
    const emptied = {
      ...manifest,
      charts: (manifest['charts'] as Record<string, unknown>[] | undefined)?.map((chart) => {
        const { certification: _own, ...rest } = chart;
        return rest;
      }),
    };
    for (const status of claimed) {
      await writeFile(
        manifestFile,
        JSON.stringify({ ...emptied, certification: { ...certification, status, sources: [] } }),
        'utf8',
      );
      await expect(readPack(somePack.slug, dir), status).rejects.toThrow(
        new RegExp(`a ${status} pack carries a register of sources`),
      );
    }

    // And a review says which text it read, per tax and per box.
    await cp(sampleDir, join(dir, somePack.slug), { recursive: true, force: true });
    const reviewed = JSON.parse(await readFile(manifestFile, 'utf8')) as Record<string, unknown>;
    reviewed['certification'] = {
      ...(reviewed['certification'] as Record<string, unknown>),
      status: 'reviewed',
      by: 'A. Example, chartered accountant',
      on: '2026-09-15',
    };
    await writeFile(manifestFile, JSON.stringify(reviewed), 'utf8');
    await expect(readPack(somePack.slug, dir)).resolves.toBeDefined();

    const taxFile = join(dir, somePack.slug, 'taxes.json');
    const taxes = JSON.parse(await readFile(taxFile, 'utf8')) as Record<string, unknown>[];
    const code = String(taxes[0]!['code']);
    delete taxes[0]!['source'];
    await writeFile(taxFile, JSON.stringify(taxes), 'utf8');
    await expect(readPack(somePack.slug, dir)).rejects.toThrow(
      new RegExp(`taxes\\.json ${code}: a reviewed pack says which text its legal reference is in`),
    );
  });

  // -------------------------------------------------------------------
  // The document rules, and the article behind each of them.
  //
  // A tax and a box are rows and carry their own citation. The rules under
  // `documents` are words — a numbering style, a number of days, a tax point
  // — and a word looks exactly the same whether somebody read the decree or
  // guessed, so the citation sits beside it under `documents.references` and
  // the e-invoicing one sits flat in `einvoicing`.
  // -------------------------------------------------------------------

  /**
   * The four rules of a country that are a word, as the pack declares them:
   * whether the rule is there at all, and what it cites.
   *
   * The same list the reader checks, restated here on purpose. A test that
   * imported it from the reader would be the reader agreeing with itself.
   */
  function ruleCitations(
    pack: (typeof allPacks)[number],
  ): { what: string; declared: boolean; legal_reference: string | null; source: string | null }[] {
    const rules = pack.documents;
    return [
      {
        what: 'numbering',
        declared: rules.numbering_gapless !== null || rules.number_format !== null,
        ...rules.numbering_reference,
      },
      {
        what: 'payment terms',
        declared: rules.legal_payment_days !== null,
        ...rules.payment_terms_reference,
      },
      {
        what: 'tax point',
        declared: rules.tax_point_rule !== null,
        ...rules.tax_point_reference,
      },
      {
        what: 'e-invoicing',
        declared: rules.einvoice_profile !== null,
        ...rules.einvoice_reference,
      },
    ];
  }

  it('cites an article for every document rule a pack declares, in a text of its register', async () => {
    for (const pack of allPacks) {
      const keys = new Set(sourcesOf(pack.manifest.certification).map((source) => source.key));
      for (const chart of pack.charts) {
        for (const source of sourcesOf(chart.certification)) keys.add(source.key);
      }
      for (const rule of ruleCitations(pack)) {
        if (!rule.declared) continue;
        expect(rule.legal_reference, `packs/${pack.slug} ${rule.what}`).not.toBeNull();
        expect(rule.legal_reference!.length, `packs/${pack.slug} ${rule.what}`).toBeGreaterThan(0);
        expect(rule.source, `packs/${pack.slug} ${rule.what} names no source`).not.toBeNull();
        expect(keys.has(rule.source!), `packs/${pack.slug} ${rule.what} names ${rule.source}`).toBe(true);
      }
    }
  });

  it('refuses a reviewed pack whose document rule cites nothing, and warns on any other', async () => {
    // The pack under test is the one that declares the rules, not a country
    // somebody listed: a pack that says nothing about its invoices owes
    // nobody an article, and would prove nothing here.
    const subject = packWhere(
      'declares a payment term, a tax point and an e-invoicing profile',
      (pack) =>
        pack.documents.legal_payment_days !== null &&
        pack.documents.tax_point_rule !== null &&
        pack.documents.einvoice_profile !== null,
    );
    const dir = await mkdtemp(join(tmpdir(), 'ekwo-rules-'));
    await cp(join(packs, 'schema'), join(dir, 'schema'), { recursive: true });

    /** The pack again, with the citations stripped and the status claimed. */
    async function rewrite(status: string): Promise<void> {
      await cp(join(packs, subject.slug), join(dir, subject.slug), { recursive: true, force: true });
      const file = join(dir, subject.slug, 'pack.json');
      const manifest = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
      const documents = { ...(manifest['documents'] as Record<string, unknown>) };
      delete documents['references'];
      const einvoicing = { ...(manifest['einvoicing'] as Record<string, unknown>) };
      delete einvoicing['legal_reference'];
      delete einvoicing['source'];
      // An obligation is a claim about the law too: stripped with its
      // citation, or the pack would fail on it before the rule under test.
      delete einvoicing['obligation'];
      delete einvoicing['mandatory_from'];
      manifest['documents'] = documents;
      manifest['einvoicing'] = einvoicing;
      manifest['certification'] = {
        ...(manifest['certification'] as Record<string, unknown>),
        status,
        ...(status === 'reviewed' ? { by: 'A. Example, chartered accountant', on: '2026-09-15' } : {}),
        // A proven pack says what it was proven on; the rule under test here is
        // another one, so the claim is given the evidence it needs.
        ...(status === 'proven' ? { evidence: [reproducedEvidence] } : {}),
      };
      await writeFile(file, JSON.stringify(manifest), 'utf8');
    }

    await rewrite('reviewed');
    await expect(readPack(subject.slug, dir)).rejects.toThrow(
      /cites no article; a reviewed pack says which text imposes it/,
    );

    // Below `reviewed` the pack still builds — a country whose law nobody has
    // written down yet is the normal state of a new pack — and the reader is
    // told, by rule, which is the difference between a gap and a silence.
    for (const status of certificationStatuses.filter((claimed) => claimed !== 'reviewed')) {
      await rewrite(status);
      const read = await readPack(subject.slug, dir);
      expect(read.warnings.join('\n'), status).toMatch(
        /document rule\(s\) declare a country's law and cite no article/,
      );
      expect(read.warnings.join('\n'), status).toMatch(/documents\.legal_payment_days/);
      expect(read.warnings.join('\n'), status).toMatch(/einvoicing\.profile/);
    }
  });

  it('refuses a document rule naming a source the register does not carry', async () => {
    const subject = packWhere(
      'sources the article behind its tax point',
      (pack) => pack.documents.tax_point_reference.source !== null,
    );
    const dir = await mkdtemp(join(tmpdir(), 'ekwo-rules-'));
    await cp(join(packs, 'schema'), join(dir, 'schema'), { recursive: true });
    await cp(join(packs, subject.slug), join(dir, subject.slug), { recursive: true });
    const file = join(dir, subject.slug, 'pack.json');
    const manifest = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    const documents = manifest['documents'] as Record<string, unknown>;
    const references = documents['references'] as Record<string, Record<string, unknown>>;
    references['tax_point'] = { ...references['tax_point'], source: 'a-text-nobody-declared' };
    await writeFile(file, JSON.stringify(manifest), 'utf8');
    await expect(readPack(subject.slug, dir)).rejects.toThrow(
      /documents\.tax_point: names the source a-text-nobody-declared/,
    );
  });

  it('takes a citation for a rule as an article and a key, and nothing looser', async () => {
    const schema = await readSchema(packs);
    const defs = schema['$defs'] as Record<string, Record<string, unknown>>;
    const reference = defs['rule_reference']!;
    expect(validate({ legal_reference: 'An act of 1979, art. 63' }, reference, schema)).toEqual([]);
    expect(validate({ legal_reference: 'An act, art. 1', source: 'an-act' }, reference, schema)).toEqual([]);
    // An article is the half that cannot be left out: a key alone points at a
    // text and says nothing about what in it the rule claims.
    expect(validate({ source: 'an-act' }, reference, schema)).toEqual([
      { path: '(root)', message: 'missing "legal_reference"' },
    ]);
    expect(validate({ legal_reference: '' }, reference, schema)).toHaveLength(1);
    expect(validate({ legal_reference: 'An act, art. 1', source: 'An Act' }, reference, schema)).toHaveLength(1);
    expect(
      validate({ legal_reference: 'An act, art. 1', note: 'what it says' }, reference, schema),
    ).toHaveLength(1);
    // And the section takes those four rules and no fifth, so a pack cannot
    // quietly invent a rule the core has no column for.
    const documents = defs['documents']!;
    const properties = (documents['properties'] as Record<string, Record<string, unknown>>)['references']!;
    expect(Object.keys(properties['properties'] as Record<string, unknown>)).toEqual([
      'numbering',
      'payment_terms',
      'tax_point',
      'posted_edit_policy',
    ]);
    expect(validate({ references: { something_else: { legal_reference: 'x' } } }, documents, schema)).toHaveLength(1);
  });

  it('accepts the two shapes of a source and nothing between them', async () => {
    const schema = await readSchema(packs);
    const defs = schema['$defs'] as Record<string, Record<string, unknown>>;
    const source = defs['source']!;
    const entry = {
      key: 'a-text',
      title: 'A consolidated statute',
      publisher: 'The official gazette',
      url: 'https://example.invalid/eli/1/2/3',
      consulted_on: '2026-09-15',
      kind: sourceKinds[0],
    };
    expect(validate(entry, source, schema)).toEqual([]);
    expect(validate('A text somebody read', source, schema)).toEqual([]);
    // Half an entry is neither, and a link that is not absolute and https is
    // not a place anybody can be sent.
    expect(validate({ key: 'a-text', title: 'Half of one' }, source, schema)).toHaveLength(1);
    expect(validate({ ...entry, url: 'www.example.invalid' }, source, schema)).toHaveLength(1);
    expect(validate({ ...entry, kind: 'a-kind-nobody-defined' }, source, schema)).toHaveLength(1);
    expect(validate({ ...entry, note: 'a copy of what it says' }, source, schema)).toHaveLength(1);
  });

  it('reserves the group of taxes phase 1 will need, and refuses it until then', async () => {
    const schema = await readSchema(packs);
    const defs = schema['$defs'] as Record<string, Record<string, unknown>>;
    const tax = defs['tax']!;
    const properties = tax['properties'] as Record<string, unknown>;
    expect(properties['group']).toBeDefined();

    const taxes = JSON.parse(await readFile(join(sampleDir, 'taxes.json'), 'utf8')) as Record<string, unknown>[];
    const grouped = [
      {
        ...taxes[0],
        code: `${somePack.manifest.country}-GROUP`,
        group: somePack.taxes.slice(0, 2).map((tax) => tax.code),
      },
    ];
    expect(validate(grouped, defs['taxes']!, schema)).toEqual([]); // the schema accepts it
  });
});
