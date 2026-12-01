import type { PGlite } from '@electric-sql/pglite';
import { cp, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { otherFormOf, PackError, readPack, resolveBoxRef, type Pack } from '../packages/cli/src/index.js';
import { asUser, expectError, freshDatabase, one, repoRoot, rows } from './helpers/db.js';
import {
  allPacks,
  declarationPeriods,
  expectationsOf,
  packWhere,
  packsWhere,
  packsRoot,
} from './helpers/packs.js';
import { demoCompanyId, newCompany, newContact, newDocument } from './helpers/factory.js';

// A declaration form is data. `vat_return()` used to sum the ledger
// boxes — which never knew a country — and then hard-code the Belgian frame
// VI behind `fiscal_country = 'BE'`. The boxes and their formulas now come
// from `packs/<cc>/tax_report.json`, and this file holds the two things that
// matters: Belgium answers exactly what it answered before, and France, which
// had no total at all, now has all four.

let db: PGlite;
let companyId: string;

beforeAll(async () => {
  db = await freshDatabase();
  companyId = await demoCompanyId(db);
}, 120_000);

afterAll(async () => {
  await db.close();
});

const n = (value: string | null | undefined): number => Number(value ?? 0);

interface Box {
  box: string;
  kind: string;
  amount: string;
  computed: boolean;
  name: string | null;
  sequence: number | null;
  print_sequence: number | null;
  hidden: boolean;
  report_code: string | null;
}

async function vatReturn(company: string, from: string, to: string, code?: string): Promise<Box[]> {
  return rows<Box>(
    db,
    code === undefined
      ? `select * from vat_return($1, $2, $3)`
      : `select * from vat_return($1, $2, $3, $4)`,
    code === undefined ? [company, from, to] : [company, from, to, code],
  );
}

describe('the forms the packs carry', () => {
  it('are seeded with their boxes, and belong to nobody', async () => {
    const forms = await rows<{ country: string; code: string; periods: string[]; boxes: number }>(
      db,
      `select t.country, t.code, t.periods::text[] as periods,
              (select count(*)::int from tax_report_box_templates b
                where b.country = t.country and b.report_code = t.code) as boxes
         from tax_report_templates t
        where not exists (select 1 from turnover_tax_regimes r where r.country = t.country and r.report_code = t.code)
        order by t.country, t.code`,
    );
    // The forms are the ones the packs carry: a country whose pack declares a
    // form has it seeded whole — every form, where tax_report.json holds
    // several — and one more pack needs no line here.
    const expected = allPacks
      .flatMap((pack) =>
        pack.reports.map((report) => ({
          country: pack.manifest.country,
          code: report.code,
          periods: report.periods,
          boxes: report.boxes.length,
        })),
      )
      .sort((a, b) => (a.country === b.country ? (a.code < b.code ? -1 : 1) : a.country < b.country ? -1 : 1));
    expect(forms).toEqual(expected);
    expect(expected.length, 'no pack carries a periodic return').toBeGreaterThan(0);
    // The form of a regime on turnover is seeded from turnover_tax.json, once per form.
    const turnoverForms = await rows<{ country: string; code: string }>(
      db,
      `select distinct t.country, t.code from tax_report_templates t
         join turnover_tax_regimes r on r.country = t.country and r.report_code = t.code
        order by t.country, t.code`,
    );
    const declared = [
      ...new Set(allPacks.flatMap((pack) => (pack.turnoverTax?.regimes ?? []).map((r) => `${pack.manifest.country}|${r.report.code}`))),
    ].sort();
    expect(turnoverForms.map((f) => `${f.country}|${f.code}`)).toEqual(declared);
  });

  it('refuse a formula on a box that is summed from the ledger', async () => {
    const message = await expectError(
      db,
      `insert into tax_report_box_templates (country, report_code, box, kind, name, plus_boxes)
       values ('BE', 'BE-VAT-PERIODIC', '99', 'tax', 'Essai', array['54'])`,
    );
    expect(message).toMatch(/tax_report_box_templates_formula_is_a_total/);
  });

  it('refuse a box on a form that does not exist', async () => {
    const message = await expectError(
      db,
      `insert into tax_report_box_templates (country, report_code, box, kind, name)
       values ('BE', 'BE-VAT-NOPE', '99', 'tax', 'Essai')`,
    );
    expect(message).toMatch(/foreign key/i);
  });
});

describe('vat_return on the demo company, Belgium', () => {
  it('answers what the hard-coded rule answered, box by box', async () => {
    const boxes = await vatReturn(companyId, '2026-07-01', '2026-09-30');
    const byBox = Object.fromEntries(boxes.map((b) => [b.box, n(b.amount)]));

    const due = ['54', '55', '56', '57', '61', '63'].reduce((s, b) => s + (byBox[b] ?? 0), 0);
    const deductible = ['59', '62', '64'].reduce((s, b) => s + (byBox[b] ?? 0), 0);

    expect(due).toBeCloseTo(1176.9, 2);
    expect(deductible).toBeCloseTo(1331.4, 2);
    expect(byBox['71'] ?? 0).toBeCloseTo(Math.max(due - deductible, 0), 2);
    expect(byBox['72'] ?? 0).toBeCloseTo(Math.max(deductible - due, 0), 2);
    expect(byBox['72']).toBeCloseTo(154.5, 2);
  });

  it('returns the two intermediate totals, flagged as the form does not print them', async () => {
    const boxes = await vatReturn(companyId, '2026-07-01', '2026-09-30');
    const xx = boxes.find((b) => b.box === 'XX');
    const yy = boxes.find((b) => b.box === 'YY');

    expect(n(xx?.amount)).toBeCloseTo(1176.9, 2);
    expect(n(yy?.amount)).toBeCloseTo(1331.4, 2);
    expect(xx?.hidden).toBe(true);
    expect(yy?.hidden).toBe(true);
    expect(boxes.filter((b) => b.hidden).map((b) => b.box)).toEqual(['XX', 'YY']);
    expect(boxes.find((b) => b.box === '72')?.hidden).toBe(false);
  });

  it('names every box and says which form it is on', async () => {
    const boxes = await vatReturn(companyId, '2026-07-01', '2026-09-30');
    expect(boxes.every((b) => b.report_code === 'BE-VAT-PERIODIC')).toBe(true);
    expect(boxes.find((b) => b.box === '59')?.name).toBe('TVA déductible');
    expect(boxes.find((b) => b.box === '72')?.name).toBe('Sommes dues par l’État'.replace('’', "'"));
    expect(boxes.every((b) => b.sequence !== null)).toBe(true);
  });

  it('gives the same answer when the form is named, and refuses one that is not in force', async () => {
    const implied = await vatReturn(companyId, '2026-07-01', '2026-09-30');
    const named = await vatReturn(companyId, '2026-07-01', '2026-09-30', 'BE-VAT-PERIODIC');
    expect(named).toEqual(implied);

    const message = await expectError(
      db,
      `select * from vat_return($1, '2026-07-01', '2026-09-30', 'FR-CA3-2050')`,
      [companyId],
    );
    expect(message).toMatch(/unknown_tax_report/);
  });

  it('drops a total that is nil, as it has always dropped a nil box', async () => {
    const boxes = await vatReturn(companyId, '2026-07-01', '2026-09-30');
    expect(boxes.map((b) => b.box)).not.toContain('71');
    expect(boxes.every((b) => n(b.amount) !== 0)).toBe(true);
  });
});

describe('vat_return on a French company', () => {
  let french: string;

  beforeAll(async () => {
    const fx = await newCompany(db, { country: 'FR', name: 'Déclarante SAS' });
    french = fx.companyId;

    const customer = await newContact(db, french, { name: 'Client FR', country: 'FR' });
    const supplier = await newContact(db, french, {
      name: 'Fournisseur FR',
      type: 'supplier',
      country: 'FR',
    });

    const sale = await newDocument(db, french, {
      docType: 'sale_invoice',
      number: 'FA-2026-0001',
      contactId: customer,
      date: '2026-06-15',
      lines: [{ unitPrice: 1000, taxCode: 'FR-S-20', accountCode: '706000' }],
    });
    await db.query(`select post_document($1)`, [sale]);

    const purchase = await newDocument(db, french, {
      docType: 'purchase_invoice',
      number: 'ACH-2026-0001',
      contactId: supplier,
      date: '2026-06-20',
      lines: [{ unitPrice: 500, taxCode: 'FR-P-20', accountCode: '606300' }],
    });
    await db.query(`select post_document($1)`, [purchase]);
  }, 60_000);

  it('fills the CA3 to the cent, totals included', async () => {
    const boxes = await vatReturn(french, '2026-06-01', '2026-06-30');
    const byBox = Object.fromEntries(boxes.map((b) => [`${b.box}:${b.kind}`, n(b.amount)]));

    // What the postings wrote.
    expect(byBox['08:base']).toBeCloseTo(1000, 2); // the 20 % sale, net of tax
    expect(byBox['08:tax']).toBeCloseTo(200, 2); // the VAT it owes
    expect(byBox['20:tax']).toBeCloseTo(100, 2); // the VAT on the purchase

    // What the form derives, in the order it declares them.
    expect(byBox['01:total']).toBeCloseTo(1000, 2); // sales, from the bases
    expect(byBox['16:total']).toBeCloseTo(200, 2); // gross VAT due
    expect(byBox['23:total']).toBeCloseTo(100, 2); // deductible VAT
    expect(byBox['28:total']).toBeCloseTo(100, 2); // net VAT due
    expect(byBox['25:total'] ?? 0).toBeCloseTo(0, 2); // and no credit
    expect(boxes.map((b) => b.box)).not.toContain('25');
  });

  it('turns the pair over when the purchases are the bigger side', async () => {
    const supplier = await newContact(db, french, {
      name: 'Gros fournisseur',
      type: 'supplier',
      country: 'FR',
    });
    const purchase = await newDocument(db, french, {
      docType: 'purchase_invoice',
      number: 'ACH-2026-0002',
      contactId: supplier,
      date: '2026-07-10',
      lines: [{ unitPrice: 2000, taxCode: 'FR-P-20', accountCode: '606300' }],
    });
    await db.query(`select post_document($1)`, [purchase]);

    const boxes = await vatReturn(french, '2026-07-01', '2026-07-31');
    const byBox = Object.fromEntries(boxes.map((b) => [b.box, n(b.amount)]));
    expect(byBox['23']).toBeCloseTo(400, 2);
    expect(byBox['25']).toBeCloseTo(400, 2); // the credit
    expect(byBox['28'] ?? 0).toBeCloseTo(0, 2); // floored, not negative
    expect(boxes.map((b) => b.box)).not.toContain('28');
  });

  it('reads a total that names a total computed before it', async () => {
    // 28 is 16 less 23, and both are themselves totals. The evaluation order
    // is the sequence of the form, which is what makes this work at all.
    const boxes = await vatReturn(french, '2026-06-01', '2026-06-30');
    const twentyEight = boxes.find((b) => b.box === '28');
    const sixteen = boxes.find((b) => b.box === '16');
    const twentyThree = boxes.find((b) => b.box === '23');
    expect(n(twentyEight?.amount)).toBeCloseTo(n(sixteen?.amount) - n(twentyThree?.amount), 2);
    expect(twentyEight?.computed).toBe(true);
    expect(twentyEight?.sequence ?? 0).toBeGreaterThan(sixteen?.sequence ?? 0);
  });
});

describe('no country lives in the core any more', () => {
  // A country is data: a pack. So a country code has no business being
  // written down in a function, in a migration, or in the CLI — only in
  // `packs/`, in the seeds compiled from them, and in a test that picks one.
  const COUNTRY_LITERAL = /'(BE|FR|UK|US|CA|GB|IE|NL|DE|LU)'|"(BE|FR|UK|US|CA|GB|IE|NL|DE|LU)"/;

  // The same rule one step further out: a currency and a language are what a
  // country decides, so a literal one in the code is a country in the code
  // wearing a different hat. The answer comes from the pack, or from the
  // company row, or the caller is asked — never from a euro written here.
  const LOCALE_LITERAL = /'(EUR|USD|GBP|CAD|CHF)'|'(fr|en|nl|de)'|"(EUR|USD|GBP|CAD|CHF)"/;

  /**
   * The file without the lines that are purely a comment. A comment may quote
   * the country rule it replaced — that is documentation, and this guard is
   * about what runs. A trailing comment on a line of code is *not* stripped,
   * which makes the guard stricter rather than looser.
   */
  function code(text: string, marker: '--' | '//'): string {
    return text
      .split('\n')
      .filter((line) => {
        const trimmed = line.trimStart();
        return !trimmed.startsWith(marker) && !trimmed.startsWith('*') && !trimmed.startsWith('/*');
      })
      .join('\n');
  }

  async function filesUnder(dir: string, ending: string): Promise<string[]> {
    const out: string[] = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...(await filesUnder(path, ending)));
      else if (entry.name.endsWith(ending)) out.push(path);
    }
    return out.sort();
  }

  it('has no SQL function holding a country code', async () => {
    const guilty = await rows<{ proname: string }>(
      db,
      `select p.proname
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'ekwo'
          and p.prosrc ~ '''(BE|FR|UK|US|CA|GB|IE|NL|DE|LU)'''
        order by 1`,
    );
    expect(guilty.map((r) => r.proname)).toEqual([]);
  });

  it('has no migration holding a country code', async () => {
    // The seeds are excluded on purpose: one seed per country is the whole
    // design, and the demo company is Belgian because sample data has to be
    // from somewhere. A migration is the core, and the core has no country.
    const guilty: string[] = [];
    for (const file of await filesUnder(join(repoRoot, 'supabase', 'migrations'), '.sql')) {
      const match = COUNTRY_LITERAL.exec(code(await readFile(file, 'utf8'), '--'));
      if (match !== null) guilty.push(`${file.split('/').at(-1)}: ${match[0]}`);
    }
    expect(guilty).toEqual([]);
  });

  it('has no country code in the source of the CLI, the MCP server or the core', async () => {
    expect(await literalsIn(COUNTRY_LITERAL)).toEqual([]);
  });

  it('has no currency or language written into that source either', async () => {
    expect(await literalsIn(LOCALE_LITERAL)).toEqual([]);
  });

  // The audit of 13 September 2026. The rule stopped at the three packages,
  // and the schema itself was carrying eight `default 'EUR'` / `default 'fr'`
  // columns — a Canadian installation that named no currency got euros in its
  // documents, its payments, its catalogue and its bank lines, and found out
  // at the first report. 20260913102758 drops all eight and replaces them with
  // a lookup: a row takes the currency of the company above it, and a company
  // takes the currency and the language of its country's pack.
  //
  // Two guards, because a published migration cannot be edited. The file rule
  // allows a locale literal **only** where it is a column default — the shape
  // those eight had — and the schema rule then says no such default survives.
  // A new migration writing one in a function, a policy or a backfill is
  // refused by the first; one writing a new column default is refused by the
  // second. There is no gap between them.
  it('has no currency or language in a migration, except a default the schema no longer has', async () => {
    const dirs = [
      join(repoRoot, 'supabase', 'migrations'),
      join(repoRoot, 'modules'),
    ];
    const guilty: string[] = [];
    for (const dir of dirs) {
      for (const file of await filesUnder(dir, '.sql')) {
        for (const line of code(await readFile(file, 'utf8'), '--').split('\n')) {
          const match = LOCALE_LITERAL.exec(line);
          if (match === null) continue;
          if (/default\s+'[A-Za-z]{2,3}'/.test(line)) continue;
          guilty.push(`${file.split('/').at(-1)}: ${line.trim()}`);
        }
      }
    }
    expect(guilty).toEqual([]);
  });

  it('keeps no column default that is a currency or a language', async () => {
    const defaults = await rows<{ table_name: string; column_name: string; expression: string }>(
      db,
      `select c.relname as table_name, a.attname as column_name,
              pg_get_expr(d.adbin, d.adrelid) as expression
         from pg_attrdef d
         join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
         join pg_class c on c.oid = d.adrelid
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'ekwo'
          and pg_get_expr(d.adbin, d.adrelid) ~ '^''(EUR|USD|GBP|CAD|CHF|fr|en|nl|de)'''
        order by 1, 2`,
    );
    expect(
      defaults.map((d) => `${d.table_name}.${d.column_name} = ${d.expression}`),
      'a currency or a language as a column default is a country in the core',
    ).toEqual([]);
  });

  async function literalsIn(pattern: RegExp): Promise<string[]> {
    const guilty: string[] = [];
    // The three packages that are the core. `packages/formats/*` is judged by
    // its own rule, in `formats.test.ts`: a format brick may name the country
    // whose format it implements — the NBB scheme is Belgian by nature, and a
    // format is code — so what is checked there is that it stays MIT, imports
    // nothing of ours, and depends on nothing its format does not need.
    for (const pkg of ['cli', 'mcp', 'core']) {
      const dir = join(repoRoot, 'packages', pkg, 'src');
      for (const file of await filesUnder(dir, '.ts')) {
        let text = code(await readFile(file, 'utf8'), '//');
        // A source of exchange rates is a published series, and the currency
        // it quotes against is a fact of that series, as the country of a
        // format is a fact of the format: the European Central Bank quotes
        // against the euro whatever the installation. Its module states it
        // once, on its `base:` line, and nowhere else.
        if (file.includes(join('cli', 'src', 'fx-sources'))) {
          text = text.replace(/^\s*base: '[A-Z]{3}',$/gm, '');
        }
        const match = pattern.exec(text);
        if (match !== null) guilty.push(`${pkg}/${file.split('/').at(-1)}: ${match[0]}`);
      }
    }
    return guilty;
  }
});

describe('the form tables under row level security', () => {
  it('let a signed-in user read them, and nobody write them', async () => {
    const { ownerId } = await newCompany(db, { country: 'BE', name: 'Lectrice SRL' });

    await asUser(db, ownerId, async () => {
      const seen = await one<{ n: number }>(
        db,
        `select count(*)::int as n from tax_report_box_templates`,
      );
      expect(seen.n).toBeGreaterThan(40);

      // An insert is refused outright.
      for (const statement of [
        `insert into tax_report_templates (country, code, name) values ('BE', 'BE-MINE', 'À moi')`,
        `insert into tax_report_box_templates (country, report_code, box, kind, name)
         values ('BE', 'BE-VAT-PERIODIC', '99', 'tax', 'À moi')`,
      ]) {
        const message = await expectError(db, statement);
        expect(message, statement).toMatch(/row-level security|permission denied/);
      }

      // An update and a delete are refused in the same breath since
      // `20260914151207`: the grant on a form table is SELECT, so neither
      // statement reaches a policy.
      for (const statement of [
        `update tax_report_box_templates set name = 'Changé' where box = '59'`,
        `delete from tax_report_box_templates where box = '59'`,
      ]) {
        expect(await expectError(db, statement), statement).toMatch(
          /permission denied for table tax_report_box_templates/,
        );
      }
    });

    const intact = await one<{ name: string }>(
      db,
      `select name from tax_report_box_templates
        where country = 'BE' and box = '59' and kind = 'tax'`,
    );
    expect(intact.name).toBe('TVA déductible');
  });

  it('are refused to a request that carries no user', async () => {
    // A Supabase `anon` key carries no `sub`, so `auth.uid()` is null and the
    // policy would be false. Since `20260914151207` the statement does not get
    // that far: `anon` holds no privilege on any table of this schema.
    await db.exec(`select set_config('request.jwt.claims', '', false); set role anon;`);
    try {
      for (const sql of [
        `select code from tax_report_templates`,
        `select box from tax_report_box_templates`,
      ]) {
        expect(await expectError(db, sql), sql).toMatch(/permission denied for table/);
      }
    } finally {
      await db.exec(`reset role;`);
    }
  });
});

describe('what `ekwo pack check` refuses in a formula', () => {
  const packs = packsRoot;

  // A refusal is about the reader. It replaces the boxes of whichever pack
  // carries a periodic return and comes first, so no country is named here.
  const broken = packWhere('carries a periodic return', (pack) => pack.report !== null);

  /** A copy of that pack in a temporary directory, with its form replaced. */
  async function packWith(boxes: unknown[]): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), 'ekwo-pack-'));
    await cp(join(packs, 'schema'), join(dir, 'schema'), { recursive: true });
    await cp(join(packs, broken.slug), join(dir, broken.slug), { recursive: true });
    const form = JSON.parse(
      await readFile(join(packs, broken.slug, 'tax_report.json'), 'utf8'),
    ) as { boxes: unknown[] };
    form.boxes = boxes;
    await writeFile(join(dir, broken.slug, 'tax_report.json'), JSON.stringify(form), 'utf8');
    await readPack(broken.slug, dir);
  }

  const base = { kind: 'base', name: 'Base', sequence: 10 } as const;
  const total = { kind: 'total', name: 'Total' } as const;

  it('accepts the packs of this repository as they are', async () => {
    for (const pack of allPacks) {
      // A pack whose country charges no turnover tax at all declares no
      // periodic return — there is nothing for one to hold — and none of
      // what follows is a claim about it.
      if (pack.report === null) continue;
      // A country pack of a VAT jurisdiction carries a periodic return, its
      // code is the one the seed loaded, and its boxes are not a stub.
      expect(pack.report, pack.slug).not.toBeNull();
      // Not a stub, asked of the pack rather than of a number: the form carries
      // every box this pack's taxes post to, at least one of them, and at least
      // one total computed from them. How many boxes a return has is the
      // country's own answer — nine printed in the United Kingdom, a hundred
      // and fifty-six in Luxembourg — and a threshold here would be a country
      // nobody named.
      // Each box on the form its posting names: a pack that files one form
      // per territory posts to more than one.
      const declared = new Set(pack.reports.flatMap((form) => form.boxes.map((box) => `${form.code} ${box.box}`)));
      // Every box of every posting, not just the one it is known by: a
      // posting may print its amount in more than one, and a box named only
      // second is a box the form still has to carry.
      const posted = new Set(
        pack.taxes
          .flatMap((tax) => Object.values(tax.postings).flat())
          .flatMap((posting) =>
            posting.boxes.map((box) => {
              // A box of another form is named with the form in front.
              const other = otherFormOf(box);
              return other === null ? `${posting.report ?? pack.report!.code} ${box}` : `${other.form} ${other.box}`;
            }),
          ),
      );
      expect([...posted].filter((box) => !declared.has(box)), pack.slug).toEqual([]);
      expect(posted.size, pack.slug).toBeGreaterThan(0);
      expect(
        pack.report!.boxes.some((box) => box.kind === 'total'),
        pack.slug,
      ).toBe(true);
      expect(pack.reportCode, pack.slug).toBe(pack.report!.code);
      expect(pack.report!.code.startsWith(pack.manifest.country), pack.slug).toBe(true);
    }
  });

  it('refuses a reference to a box the form does not carry', async () => {
    await expect(
      packWith([
        { ...base, box: '08' },
        { ...total, box: '16', sequence: 20, plus: ['08:base', '77'] },
      ]),
    ).rejects.toThrow(/77 is not a box of this form/);
  });

  it('refuses a bare reference that could mean two boxes', async () => {
    await expect(
      packWith([
        { ...base, box: '08' },
        { box: '08', kind: 'tax', name: 'Taxe', sequence: 20 },
        { ...total, box: '16', sequence: 30, plus: ['08'] },
      ]),
    ).rejects.toThrow(/08 is ambiguous.*08:base or 08:tax/s);
  });

  it('refuses a total that names itself', async () => {
    await expect(
      packWith([
        { ...base, box: '08' },
        { ...total, box: '16', sequence: 20, plus: ['08:base', '16'] },
      ]),
    ).rejects.toThrow(/16 is the box itself/);
  });

  it('accepts a total that names a total declared after it', async () => {
    // The rule that refused this is gone. A form prints a subtotal above the
    // boxes it adds up — an eCDF section, line 11 of CDTFA-401-A — and the
    // evaluator has resolved by dependency since it became the one evaluator,
    // so the declaration order was never the evaluation order. What made the
    // two look like one was this check, and a pack had to spend its ordering
    // field on the evaluator to get past it.
    //
    // The whole real form is used, with two sequences swapped: a fabricated
    // form of two boxes would be refused for everything else it is missing.
    const boxes = JSON.parse(
      await readFile(join(packs, broken.slug, 'tax_report.json'), 'utf8'),
    ).boxes as { box: string; kind: string; sequence?: number; plus?: string[]; minus?: string[] }[];
    const read = broken.report!.boxes;
    const named = read.find(
      (b) =>
        b.kind === 'total' &&
        [...b.plus, ...b.minus].some((ref) => {
          const target = resolveBoxRef(ref, read);
          return typeof target !== 'string' && target.kind === 'total';
        }),
    );
    expect(named, 'no total of this form names another total').toBeDefined();
    const behind = [...named!.plus, ...named!.minus]
      .map((ref) => resolveBoxRef(ref, read))
      .filter((target) => typeof target !== 'string' && target.kind === 'total');

    // Every total this one names is declared after it, which is exactly what
    // the removed rule refused.
    for (const target of behind) {
      const raw = boxes.find(
        (b) => b.box === (target as { box: string }).box && b.kind === 'total',
      )!;
      raw.sequence = named!.sequence + 100_000;
    }
    await packWith(boxes);
  });

  it('refuses two boxes that are worked out from each other', async () => {
    // A cycle is what a dependency order cannot survive, and it is named here
    // rather than met at runtime, where `evaluate_totals()` raises
    // `formula_cycle` instead of looping.
    await expect(
      packWith([
        { ...base, box: '08' },
        { ...total, box: '16', sequence: 20, plus: ['28'] },
        { ...total, box: '28', sequence: 30, plus: ['16'] },
      ]),
    ).rejects.toThrow(/the boxes 16, 28 depend on each other and on nothing else/);
  });

  it('refuses a formula on a box that is summed from the ledger', async () => {
    await expect(
      packWith([
        { ...base, box: '08' },
        { box: '09', kind: 'tax', name: 'Taxe', sequence: 20, plus: ['08:base'] },
      ]),
    ).rejects.toThrow(/only a total is computed from other boxes/);
  });

  it('refuses a rate on a box that is summed from the ledger', async () => {
    await expect(
      packWith([
        { ...base, box: '08' },
        { box: '09', kind: 'tax', name: 'Taxe', sequence: 20, rate: 6, rate_of: '08:base' },
      ]),
    ).rejects.toThrow(/only a total is a rate of another box/);
  });

  it('refuses a rate beside a list, which would be two ways of computing one box', async () => {
    await expect(
      packWith([
        { ...base, box: '08' },
        { ...total, box: '16', sequence: 20, plus: ['08:base'], rate: 6, rate_of: '08:base' },
      ]),
    ).rejects.toThrow(/a box is a list of boxes or a rate of one box, never both/);
  });

  it('refuses a rate with no box to apply it to, and a box with no rate', async () => {
    await expect(
      packWith([
        { ...base, box: '08' },
        { ...total, box: '16', sequence: 20, rate: 6 },
      ]),
    ).rejects.toThrow(/rate is a percentage of nothing/);
    await expect(
      packWith([
        { ...base, box: '08' },
        { ...total, box: '16', sequence: 20, rate_of: '08:base' },
      ]),
    ).rejects.toThrow(/rate_of names a box and no rate is applied to it/);
  });

  it('refuses a box that is a rate of itself', async () => {
    await expect(
      packWith([
        { ...base, box: '08' },
        { ...total, box: '16', sequence: 20, rate: 6, rate_of: '16' },
      ]),
    ).rejects.toThrow(/16 is the box itself/);
  });

  it('refuses two boxes that are each a rate of the other', async () => {
    await expect(
      packWith([
        { ...base, box: '08' },
        { ...total, box: '16', sequence: 20, rate: 6, rate_of: '28' },
        { ...total, box: '28', sequence: 30, rate: 50, rate_of: '16' },
      ]),
    ).rejects.toThrow(/the boxes 16, 28 depend on each other and on nothing else/);
  });

  it('refuses the same box declared twice with the same kind', async () => {
    await expect(
      packWith([
        { ...base, box: '08' },
        { ...base, box: '08', sequence: 20 },
      ]),
    ).rejects.toThrow(/duplicate base box/);
  });

  it('refuses a tax that posts to a box the form does not carry', async () => {
    // Every tax of the pack posts its base to a box. A form that carries none
    // of them is a return that would silently lose the amount, and the reader
    // names the first box it could not find.
    const posted = broken.taxes
      .flatMap((tax) => tax.postings.invoice)
      .find((posting) => posting.type === 'base' && posting.box !== null)!;
    await expect(packWith([{ ...base, box: '99' }])).rejects.toThrow(
      new RegExp(`box ${posted.box}:base is not a base box of this form`),
    );
  });

  it('names the file and the box when it refuses', async () => {
    const error = await packWith([
      { ...base, box: '08' },
      { ...total, box: '16', sequence: 20, plus: ['08:base', '77'] },
    ]).catch((e: unknown) => e as PackError);
    expect((error as PackError).message).toMatch(/tax_report\.json 16\.plus/);
  });
});

// ---------------------------------------------------------------------------
// A box that is a rate of another box, and the order the two are worked out in.
// ---------------------------------------------------------------------------

describe('evaluate_totals, where a total is a rate of one key', () => {
  /** The evaluator, with the rounding of the company this file already has. */
  async function evaluate(values: unknown, formulas: unknown): Promise<Record<string, string>> {
    const row = await one<{ out: Record<string, string> }>(
      db,
      `select evaluate_totals($1::jsonb, $2::jsonb, rounding_of($3), true) as out`,
      [JSON.stringify(values), JSON.stringify(formulas), companyId],
    );
    return row.out;
  }

  it('applies the percentage to the key it names', async () => {
    const out = await evaluate(
      { 'A|base': 24000 },
      [{ key: 'B|total', sequence: 10, rate: 6, rate_of: 'A' }],
    );
    expect(Number(out['B|total'])).toBeCloseTo(1440, 2);
  });

  it('works a rate out after its source, even where the sequence puts it first', async () => {
    // This is the whole point of separating the two orders. `B` is a rate of
    // `A`, `A` is a total of a ledger box, and `B` is declared — and printed —
    // first. An evaluator that followed the sequence would read a nil `A` and
    // answer nothing; this one answers six per cent of what `A` comes to.
    const out = await evaluate({ 'X|base': 24000 }, [
      { key: 'B|total', sequence: 10, rate: 6, rate_of: 'A' },
      { key: 'A|total', sequence: 20, plus: ['X'] },
    ]);
    expect(Number(out['A|total'])).toBeCloseTo(24000, 2);
    expect(Number(out['B|total'])).toBeCloseTo(1440, 2);
  });

  it('says which keys are in a cycle rather than looping on one', async () => {
    const message = await expectError(
      db,
      `select evaluate_totals($1::jsonb, $2::jsonb, rounding_of($3), true)`,
      [
        JSON.stringify({}),
        JSON.stringify([
          { key: 'A|total', sequence: 10, rate: 50, rate_of: 'B' },
          { key: 'B|total', sequence: 20, rate: 50, rate_of: 'A' },
        ]),
        companyId,
      ],
    );
    expect(message).toMatch(/formula_cycle: .*A\|total, B\|total/);
  });
});

describe('vat_return, where a box is printed before the box it is worked out from', () => {
  it('answers the rate of its source, and prints where the form prints', async () => {
    // Two boxes added to the form this company files, inside a transaction
    // that is rolled back: the fixture is a real form with real figures on it,
    // and nothing outside this test ever sees the two extra boxes.
    const before = await vatReturn(companyId, '2026-07-01', '2026-09-30');
    const source = before.find((b) => b.computed && n(b.amount) !== 0);
    expect(source, 'this form derives no total from the ledger').toBeDefined();
    const form = await one<{ country: string; code: string }>(
      db,
      `select country, code from tax_report_templates where code = $1`,
      [source!.report_code],
    );

    await db.exec('begin');
    try {
      await db.query(
        `insert into tax_report_box_templates
           (country, report_code, box, kind, name, sequence, print_sequence, plus_boxes)
         values ($1, $2, 'ZZS', 'total', 'The source, printed last', 900000, 900000, array[$3])`,
        [form.country, form.code, `${source!.box}:${source!.kind}`],
      );
      await db.query(
        `insert into tax_report_box_templates
           (country, report_code, box, kind, name, sequence, print_sequence, rate, rate_of_box)
         values ($1, $2, 'ZZR', 'total', 'A half of it, printed first', 1, 1, 50, 'ZZS')`,
        [form.country, form.code],
      );
      // And one that says nothing about where it is printed, which is what
      // every box written before this said.
      await db.query(
        `insert into tax_report_box_templates
           (country, report_code, box, kind, name, sequence, plus_boxes)
         values ($1, $2, 'ZZQ', 'total', 'Silent about its print order', 900001, array['ZZR'])`,
        [form.country, form.code],
      );

      const boxes = await vatReturn(companyId, '2026-07-01', '2026-09-30');
      const derived = boxes.find((b) => b.box === 'ZZR');
      const root = boxes.find((b) => b.box === 'ZZS');
      const silent = boxes.find((b) => b.box === 'ZZQ');
      expect(n(root?.amount)).toBeCloseTo(n(source!.amount), 2);
      expect(n(derived?.amount)).toBeCloseTo(n(source!.amount) / 2, 2);
      expect(derived?.computed).toBe(true);

      // It prints first and is worked out last, which is the whole point.
      expect(derived?.print_sequence).toBe(1);
      expect(root?.print_sequence).toBe(900000);
      expect(derived?.sequence).toBeLessThan(root?.sequence ?? 0);

      // A box that declares no print order prints where it is declared.
      expect(silent?.print_sequence).toBe(silent?.sequence);
      expect(boxes.every((b) => b.print_sequence !== null)).toBe(true);
    } finally {
      await db.exec('rollback');
    }
  });

  it('refuses a rate on a box the ledger fills, and a rate that names itself', async () => {
    const country = await one<{ country: string; code: string }>(
      db,
      `select t.country, t.code from tax_report_templates t
        where t.is_periodic_return order by t.country limit 1`,
    );
    const cases: [string, RegExp][] = [
      [
        `insert into tax_report_box_templates (country, report_code, box, kind, name, rate, rate_of_box)
         values ($1, $2, 'ZZ1', 'tax', 'Essai', 6, '54')`,
        /tax_report_box_templates_rate_is_a_total/,
      ],
      [
        `insert into tax_report_box_templates (country, report_code, box, kind, name, rate)
         values ($1, $2, 'ZZ2', 'total', 'Essai', 6)`,
        /tax_report_box_templates_rate_names_a_box/,
      ],
      [
        `insert into tax_report_box_templates (country, report_code, box, kind, name, rate, rate_of_box, plus_boxes)
         values ($1, $2, 'ZZ3', 'total', 'Essai', 6, '54', array['54'])`,
        /tax_report_box_templates_rate_or_a_list/,
      ],
      [
        `insert into tax_report_box_templates (country, report_code, box, kind, name, rate, rate_of_box)
         values ($1, $2, 'ZZ4', 'total', 'Essai', 6, 'ZZ4:total')`,
        /tax_report_box_templates_rate_is_not_itself/,
      ],
    ];
    for (const [sql, expected] of cases) {
      expect(await expectError(db, sql, [country.country, country.code]), sql).toMatch(expected);
    }
  });
});

describe('what a pack claims about the arithmetic of its own form', () => {
  // `packs/<cc>/golden/expectations.json` is where a claim only one country can
  // make is written down: the form's instructions say "add lines 1 and 2" and
  // "multiply line 12 by 0.06", and the pack is the transcription. Comparing
  // the two catches a typo on either side, which no golden figure would — a
  // box that adds the wrong boxes and a tax that posts to the wrong box agree.
  it('is what the form the pack carries actually says, box by box', () => {
    let claimed = 0;
    for (const pack of allPacks) {
      for (const claim of expectationsOf(pack).report_arithmetic ?? []) {
        const where = `${pack.slug} box ${claim.box}`;
        const box = (pack.report?.boxes ?? []).find(
          (b) => b.box === claim.box && b.kind === claim.kind,
        );
        expect(box, where).toBeDefined();
        expect(box!.plus, where).toEqual(claim.plus ?? []);
        expect(box!.minus, where).toEqual(claim.minus ?? []);
        expect(box!.rate, where).toBe(claim.rate ?? null);
        expect(box!.rate_of, where).toBe(claim.rate_of ?? null);
        claimed += 1;
      }
    }
    expect(claimed, 'no pack states the arithmetic of its own form').toBeGreaterThan(0);
  });
});

describe('resolveBoxRef', () => {
  const shape = {
    print_sequence: null,
    plus: [],
    minus: [],
    rate: null,
    rate_of: null,
    floor_zero: false,
    hidden: false,
    xml_element: null,
    legal_reference: null,
    source: null,
    from: [],
    reads: null,
  };
  const boxes = [
    { box: '08', kind: 'base' as const, name: 'Base', sequence: 10, ...shape },
    { box: '08', kind: 'tax' as const, name: 'Taxe', sequence: 20, ...shape },
    { box: '19', kind: 'tax' as const, name: 'Immobilisations', sequence: 30, ...shape },
  ];

  it('takes a bare code when only one box carries it', () => {
    expect(resolveBoxRef('19', boxes)).toBe(boxes[2]);
  });

  it('takes a qualified code when two do', () => {
    expect(resolveBoxRef('08:tax', boxes)).toBe(boxes[1]);
    expect(resolveBoxRef('08', boxes)).toMatch(/ambiguous/);
  });

  it('says so when nothing carries it', () => {
    expect(resolveBoxRef('44', boxes)).toMatch(/not a box of this form/);
    expect(resolveBoxRef('19:base', boxes)).toMatch(/not a base box of this form/);
  });
});

// ---------------------------------------------------------------------------
// Where a currency comes from now that nothing writes one down.
// ---------------------------------------------------------------------------

describe('a row that names no currency', () => {
  it('takes the currency of its company, and a company takes its pack’s', async () => {
    const company = await one<{ id: string; currency_code: string; language: string }>(
      db,
      `insert into companies (name, country, fiscal_country)
       values ('Sans Devise SRL', 'FR', 'FR') returning id, currency_code, language`,
    );
    const pack = await one<{ currency_code: string; language_default: string }>(
      db,
      `select currency_code, language_default from country_defaults where country = 'FR'`,
    );
    expect(company.currency_code).toBe(pack.currency_code);
    expect(company.language).toBe(pack.language_default);

    await db.query(`select install_country_template($1, 'FR')`, [company.id]);
    const contact = await one<{ id: string }>(
      db,
      `insert into contacts (company_id, name) values ($1, 'Cliente') returning id`,
      [company.id],
    );

    const document = await one<{ currency_code: string }>(
      db,
      `insert into documents (company_id, doc_type, contact_id, document_date)
       values ($1, 'sale_invoice', $2, date '2026-05-05') returning currency_code`,
      [company.id, contact.id],
    );
    expect(document.currency_code).toBe(company.currency_code);

    const product = await one<{ currency_code: string }>(
      db,
      `insert into products (company_id, code, name) values ($1, 'ART-1', 'Article')
       returning currency_code`,
      [company.id],
    );
    expect(product.currency_code).toBe(company.currency_code);

    const payment = await one<{ currency_code: string }>(
      db,
      `insert into payments (company_id, direction, payment_date, amount, journal_id)
       values ($1, 'inbound', date '2026-05-06', 100,
               (select id from journals where company_id = $1 and journal_type = 'bank' limit 1))
       returning currency_code`,
      [company.id],
    );
    expect(payment.currency_code).toBe(company.currency_code);

    await db.query(`delete from companies where id = $1`, [company.id]);
  });

  it('is refused outright when no pack answers, instead of being given euros', async () => {
    // A country this installation carries no pack for. There used to be an
    // answer for it — the euro, written into the column — and now there is
    // none, which is the correct answer.
    const message = await expectError(
      db,
      `insert into companies (name, country, fiscal_country) values ('Muette SRL', 'ZZ', 'ZZ')`,
    );
    expect(message).toMatch(/currency_code|not-null|null value/i);
  });
});

// How often a company files, and what the return does with it
//
// `vat_return()` takes two dates, which is right: a return is a period and the
// caller knows which one. What nothing held was how often the company files at
// all, so a quarterly filer could be handed a July return and nothing said so.

describe('the cadence a pair of dates is', () => {
  it('names a whole period of a cadence, and nothing else', async () => {
    const cases: [string, string, string | null][] = [
      ['2026-07-01', '2026-07-31', 'month'],
      ['2026-02-01', '2026-02-28', 'month'],
      ['2026-07-01', '2026-09-30', 'quarter'],
      ['2026-01-01', '2026-03-31', 'quarter'],
      ['2026-01-01', '2026-12-31', 'year'],
      // Since 20260921145412: two, four and six months, anchored on January.
      ['2026-03-01', '2026-04-30', 'bimonth'],
      ['2026-05-01', '2026-08-31', 'four_month'],
      ['2026-01-01', '2026-06-30', 'half_year'],
      // A fortnight, two months off their anchor and a month that stops a day
      // early are not filing periods, and null is what says so.
      ['2026-07-01', '2026-07-15', null],
      ['2026-02-01', '2026-03-31', null],
      ['2026-07-02', '2026-07-31', null],
      ['2026-07-01', '2026-07-30', null],
    ];
    for (const [from, to, expected] of cases) {
      const answer = await one<{ period: string | null }>(
        db,
        'select declaration_period_of($1::date, $2::date) as period',
        [from, to],
      );
      expect(answer.period, `${from} to ${to}`).toBe(expected);
    }
  });
});

describe('a return asked for a period the company does not file', () => {
  // The country whose form offers a choice is the one this is about: where a
  // form is filed on a single cadence there is no wrong period to ask for.
  const choice = packWhere(
    'whose periodic return is filed on more than one cadence, and not on every one',
    (pack) =>
      (pack.report?.periods.length ?? 0) > 1 &&
      declarationPeriods.some((cadence) => !pack.report!.periods.includes(cadence)),
  );
  const files = choice.report!.periods[1]!;
  const asked = choice.report!.periods[0]!;
  const notFiled = declarationPeriods.find(
    (cadence) => !choice.report!.periods.includes(cadence),
  )!;

  /** A whole period of each cadence, in the year the fixtures book in. */
  const RANGE: Record<string, [string, string]> = {
    month: ['2026-07-01', '2026-07-31'],
    bimonth: ['2026-07-01', '2026-08-31'],
    quarter: ['2026-07-01', '2026-09-30'],
    four_month: ['2026-09-01', '2026-12-31'],
    half_year: ['2026-07-01', '2026-12-31'],
    year: ['2026-01-01', '2026-12-31'],
  };

  let filer: { companyId: string; ownerId: string };

  beforeAll(async () => {
    filer = await newCompany(db, { country: choice.manifest.country, name: 'Déclarante SRL' });
    // Recorded by a member of the company, under row level security, because
    // that is who records it in an installation.
    await asUser(db, filer.ownerId, async () => {
      await db.query('update companies set vat_period = $2::declaration_period where id = $1', [
        filer.companyId,
        files,
      ]);
    });
  }, 60_000);

  it('refuses the other cadence of the same form, by name', async () => {
    const message = await expectError(
      db,
      `select * from vat_return($1, $2::date, $3::date)`,
      [filer.companyId, ...RANGE[asked]!],
    );
    expect(message).toMatch(/wrong_declaration_period/);
    expect(message).toMatch(new RegExp(`${files}\\b`));
  });

  it('answers the cadence it does file', async () => {
    const [from, to] = RANGE[files]!;
    const boxes = await vatReturn(filer.companyId, from, to);
    expect(Array.isArray(boxes)).toBe(true);
  });

  it('answers a range that is no filing period at all', async () => {
    // A fortnight is an analysis, not a return filed on the wrong cadence, and
    // a control query is refused for nothing.
    const boxes = await vatReturn(filer.companyId, '2026-07-01', '2026-07-15');
    expect(Array.isArray(boxes)).toBe(true);
  });

  it('answers a cadence this form is not filed on at all', async () => {
    // The guard only speaks about cadences the form itself accepts. Anything
    // else is a figure somebody wants, not a filing.
    const [from, to] = RANGE[notFiled]!;
    const boxes = await vatReturn(filer.companyId, from, to);
    expect(Array.isArray(boxes)).toBe(true);
  });

  it('imposes nothing on a company that has recorded no cadence', async () => {
    const silent = await newCompany(db, {
      country: choice.manifest.country,
      name: 'Sans cadence SRL',
    });
    const recorded = await one<{ vat_period: string | null }>(
      db,
      'select vat_period from companies where id = $1',
      [silent.companyId],
    );
    expect(recorded.vat_period).toBeNull();
    const [from, to] = RANGE[asked]!;
    const boxes = await vatReturn(silent.companyId, from, to);
    expect(Array.isArray(boxes)).toBe(true);
  });

  it('refuses a cadence that is not one, at the column', async () => {
    const message = await expectError(
      db,
      `update companies set vat_period = 'fortnight' where id = $1`,
      [filer.companyId],
    );
    expect(message).toMatch(/declaration_period|invalid input value/i);
  });
});

describe('what `ekwo pack check` refuses about a cadence', () => {
  /** A pack in a temporary directory, with some of its files edited. */
  async function packWithFiles(
    pack: Pack,
    edits: Record<string, (content: Record<string, unknown>) => void>,
  ): Promise<Pack> {
    const dir = await mkdtemp(join(tmpdir(), 'ekwo-period-'));
    await cp(join(packsRoot, 'schema'), join(dir, 'schema'), { recursive: true });
    await cp(join(packsRoot, pack.slug), join(dir, pack.slug), { recursive: true });
    for (const [file, edit] of Object.entries(edits)) {
      const content = JSON.parse(
        await readFile(join(packsRoot, pack.slug, file), 'utf8'),
      ) as Record<string, unknown>;
      edit(content);
      await writeFile(join(dir, pack.slug, file), JSON.stringify(content), 'utf8');
    }
    return readPack(pack.slug, dir);
  }

  /** A pack in a temporary directory, with one of its files edited. */
  async function packWith(
    pack: Pack,
    file: string,
    edit: (content: Record<string, unknown>) => void,
  ): Promise<Pack> {
    return packWithFiles(pack, { [file]: edit });
  }

  it('reads every form of this repository as a list of cadences', async () => {
    for (const pack of allPacks) {
      if (pack.report === null) continue;
      expect(pack.report.periods.length, pack.slug).toBeGreaterThan(0);
      for (const period of pack.report.periods) {
        expect(declarationPeriods, `${pack.slug} ${period}`).toContain(period);
      }
    }
  });

  it('refuses a form that names no cadence', async () => {
    // The column used to default to "monthly or quarterly", so a pack that had
    // never thought about it filed on somebody else's cadence and nothing said
    // so.
    const carrier = packWhere('that carries a declaration form', (p) => p.report !== null);
    await expect(
      packWith(carrier, 'tax_report.json', (r) => delete r['period']),
    ).rejects.toThrow(/names no cadence/);
  });

  it('still reads the single word a pack written before the list uses', async () => {
    // The word means the two cadences it names, so the pack it is tried on is
    // one whose form is filed on exactly those two.
    const two = packWhere(
      'whose periodic return is filed monthly or quarterly, and on nothing else',
      (p) =>
        p.report?.periods.length === 2 &&
        p.report.periods.includes('month') &&
        p.report.periods.includes('quarter'),
    );
    const legacy = await packWith(two, 'tax_report.json', (r) => {
      r['period'] = 'month_or_quarter';
    });
    expect(legacy.report?.periods).toEqual(two.report?.periods);
  });

  it('refuses a proposed cadence the form is not filed on', async () => {
    const two = packWhere(
      'whose periodic return is filed on more than one cadence, and not on every one',
      (p) =>
        (p.report?.periods.length ?? 0) > 1 &&
        declarationPeriods.some((cadence) => !p.report!.periods.includes(cadence)),
    );
    const absent = declarationPeriods.find((c) => !two.report!.periods.includes(c))!;
    await expect(
      packWith(two, 'tax_report.json', (r) => {
        r['period_default'] = absent;
      }),
    ).rejects.toThrow(new RegExp(`not a cadence ${two.report!.code} is filed on`));
  });

  it('accepts a proposed cadence the form does offer', async () => {
    const two = packWhere(
      'whose periodic return is filed on more than one cadence',
      (p) => (p.report?.periods.length ?? 0) > 1,
    );
    const offered = two.report!.periods[1]!;
    const proposing = await packWith(two, 'tax_report.json', (r) => {
      r['period_default'] = offered;
    });
    expect(proposing.report?.period_default).toBe(offered);
  });

  it('still reads a proposal a pack written before the move put in its manifest', async () => {
    // `defaults.vat_period` is where the proposal used to live, and a pack
    // outside this repository still says it there. It is read from there when
    // the form says nothing, so such a pack keeps working unchanged.
    const two = packWhere(
      'whose periodic return is filed on more than one cadence',
      (p) => (p.report?.periods.length ?? 0) > 1,
    );
    const offered = two.report!.periods[1]!;
    const legacy = await packWithFiles(two, {
      'tax_report.json': (r) => {
        delete r['period_default'];
      },
      'pack.json': (m) => {
        (m['defaults'] as Record<string, unknown>)['vat_period'] = offered;
      },
    });
    expect(legacy.report?.period_default).toBe(offered);
  });

  it('refuses a pack that proposes one cadence on the form and another in the manifest', async () => {
    const two = packWhere(
      'whose form proposes a cadence',
      (p) => p.report?.period_default !== null && p.report?.period_default !== undefined,
    );
    const other = two.report!.periods.find((c) => c !== two.report!.period_default)!;
    await expect(
      packWith(two, 'pack.json', (m) => {
        (m['defaults'] as Record<string, unknown>)['vat_period'] = other;
      }),
    ).rejects.toThrow(/The form is where a proposal belongs now/);
  });

  it('lets a pack propose only a cadence its own form is filed on', () => {
    // The policy, stated as an assertion rather than as five country names,
    // and it is no longer a count of the list.
    //
    // A form filed on a single cadence leaves nothing to choose. A form filed
    // on several may still have a default, because whether the law gives one
    // is a reading of the law and not a length: reg. 25(1) of the Value Added
    // Tax Regulations 1995 makes three months the prescribed accounting period
    // for everybody while a month and a year are both available on
    // application. Where the cadence follows turnover instead, the pack
    // proposes nothing, because it would be choosing a filing deadline for
    // somebody it knows nothing about.
    for (const pack of allPacks) {
      const proposed = pack.report?.period_default ?? null;
      if (pack.report === null || proposed === null) continue;
      expect(pack.report.periods, pack.slug).toContain(proposed);
    }
  });

  it('has a pack of each kind, so neither half of that policy is vacuous', () => {
    expect(
      packsWhere(
        'whose form is filed on several cadences and still proposes one',
        (p) => (p.report?.periods.length ?? 0) > 1 && p.report?.period_default !== null,
      ).length,
    ).toBeGreaterThan(0);
    expect(
      packsWhere(
        'whose form is filed on several cadences and proposes none',
        (p) => (p.report?.periods.length ?? 0) > 1 && p.report?.period_default === null,
      ).length,
    ).toBeGreaterThan(0);
  });

  it('installs exactly what each form proposes, and null where it proposes none', async () => {
    for (const pack of allPacks) {
      if (pack.report === null) continue;
      const form = await one<{ period_default: string | null }>(
        db,
        'select period_default::text as period_default from tax_report_templates where country = $1 and code = $2',
        [pack.manifest.country, pack.report.code],
      );
      expect(form.period_default, pack.slug).toBe(pack.report.period_default);
      // The deprecated column carries a copy of the periodic return's own
      // default, written from the same one place, so the two cannot disagree.
      const country = await one<{ vat_period_default: string | null }>(
        db,
        'select vat_period_default::text as vat_period_default from country_defaults where country = $1',
        [pack.manifest.country],
      );
      expect(country.vat_period_default, pack.slug).toBe(pack.report.period_default);
    }
  });
});

// ---------------------------------------------------------------------------
// One posting, printed in as many boxes as the form asks for.
//
// A tax carries one `base` posting per kind of document, and every further
// place the form shows that amount is a `total` naming the box it was written
// to. That holds wherever the parent is a sum. Where it is not — form KMD
// nests box 6.1 inside box 6 inside box 1 and prints only the innermost, the
// British VAT Return prints a service received from abroad in box 6 and in
// box 7 at once — the posting names every box instead, and `vat_return()`
// sums the line into each of them.
// ---------------------------------------------------------------------------

describe('a posting that names more than one box', () => {
  const host = packWhere('carries a periodic return', (pack) => pack.report !== null);

  let own: PGlite;
  let ownCompany: string;
  const form = `${host.manifest.country}-FIXTURE`;

  beforeAll(async () => {
    own = await freshDatabase();
    const fixture = await newCompany(own, { country: host.manifest.country, name: 'Two Boxes' });
    ownCompany = fixture.companyId;

    // A form of this test's own rather than a country's: three boxes, two of
    // them printed side by side and neither the sum of the other, and a total
    // above one of the two. It is not a periodic return, so it is asked for
    // by name and the pack's own form is left alone.
    await own.query(
      `insert into tax_report_templates (country, code, name, periods, is_periodic_return)
       values ($1, $2, 'A form of one test', array[$3]::declaration_period[], false)`,
      [host.manifest.country, form, host.report!.periods[0]!],
    );
    await own.query(
      `insert into tax_report_box_templates (country, report_code, box, kind, name, sequence)
       values ($1, $2, 'AA', 'base', 'Outputs', 10), ($1, $2, 'BB', 'base', 'Inputs', 20)`,
      [host.manifest.country, form],
    );
    await own.query(
      `insert into tax_report_box_templates
         (country, report_code, box, kind, name, sequence, plus_boxes)
       values ($1, $2, 'PP', 'total', 'Outputs, totalled', 30, array['AA'])`,
      [host.manifest.country, form],
    );

    const tax = await one<{ id: string }>(
      own,
      `insert into taxes (company_id, code, name, amount_type, amount, applies_to,
                          treatment, country, valid_from)
       values ($1, 'FIXTURE-TWO-BOX', 'Printed twice', 'percent', 0, 'sale',
               'domestic', $2, date '2026-01-01')
       returning id`,
      [ownCompany, host.manifest.country],
    );
    await own.query(
      `insert into tax_postings (tax_id, company_id, document_kind, posting_type,
                                 declaration_box, declaration_boxes, report_code)
       values ($1, $2, 'invoice', 'base', 'AA', array['AA', 'BB'], $3)`,
      [tax.id, ownCompany, form],
    );

    const income = await one<{ code: string }>(
      own,
      `select code from accounts
        where company_id = $1 and account_type = 'income' order by code limit 1`,
      [ownCompany],
    );
    const customer = await newContact(own, ownCompany, {
      name: 'A Customer',
      country: host.manifest.country,
    });
    const document = await newDocument(own, ownCompany, {
      docType: 'sale_invoice',
      number: 'FIXTURE-1',
      contactId: customer,
      date: '2026-06-15',
      lines: [{ unitPrice: 100, taxCode: 'FIXTURE-TWO-BOX', accountCode: income.code }],
    });
    await own.query(`select post_document($1)`, [document]);
  }, 300_000);

  afterAll(async () => {
    await own.close();
  });

  it('writes one ledger line, carrying the box the posting is known by', async () => {
    const lines = await rows<{ declaration_box: string | null; box_amount: string | null }>(
      own,
      `select l.declaration_box, l.box_amount::text as box_amount
         from entry_lines l
        where l.company_id = $1 and l.declaration_box is not null`,
      [ownCompany],
    );
    // The expansion belongs to the return and not to the books: one amount is
    // booked once, whatever the form does with it afterwards.
    expect(lines).toEqual([{ declaration_box: 'AA', box_amount: '100.00' }]);
  });

  it('reports the amount in each box the posting names', async () => {
    const boxes = await rows<Box>(
      own,
      `select * from vat_return($1, date '2026-01-01', date '2026-12-31', $2)`,
      [ownCompany, form],
    );
    const byBox = Object.fromEntries(boxes.map((b) => [`${b.box}:${b.kind}`, n(b.amount)]));
    expect(byBox['AA:base']).toBeCloseTo(100, 2);
    expect(byBox['BB:base']).toBeCloseTo(100, 2);
  });

  it('gives a total above one of them that amount once, not once per box', async () => {
    const boxes = await rows<Box>(
      own,
      `select * from vat_return($1, date '2026-01-01', date '2026-12-31', $2)`,
      [ownCompany, form],
    );
    const parent = boxes.find((b) => b.box === 'PP');
    expect(parent?.computed).toBe(true);
    expect(n(parent?.amount)).toBeCloseTo(100, 2);
  });

  it('hands the list to a writer that knows only the box, and takes it back', async () => {
    // Everything that wrote a posting before this existed names one column.
    // Rather than make each of them learn a second, the row fills the half it
    // was not given — and a writer that *clears* the box clears the list with
    // it, because a trigger that put the box back from the list would be a
    // write that does not take.
    const posting = await one<{ id: string }>(
      own,
      `select id from tax_postings
        where company_id = $1 and declaration_box is not null order by id limit 1`,
      [ownCompany],
    );
    await own.query(`update tax_postings set declaration_box = 'ZZ' where id = $1`, [posting.id]);
    const moved = await one<{ declaration_box: string; declaration_boxes: string[] }>(
      own,
      `select declaration_box, declaration_boxes from tax_postings where id = $1`,
      [posting.id],
    );
    expect(moved).toEqual({ declaration_box: 'ZZ', declaration_boxes: ['ZZ'] });

    await own.query(`update tax_postings set declaration_box = null where id = $1`, [posting.id]);
    const cleared = await one<{ declaration_box: string | null; declaration_boxes: string[] | null }>(
      own,
      `select declaration_box, declaration_boxes from tax_postings where id = $1`,
      [posting.id],
    );
    expect(cleared).toEqual({ declaration_box: null, declaration_boxes: null });

    await own.query(
      `update tax_postings set declaration_boxes = array['AA', 'BB'] where id = $1`,
      [posting.id],
    );
    const relisted = await one<{ declaration_box: string; declaration_boxes: string[] }>(
      own,
      `select declaration_box, declaration_boxes from tax_postings where id = $1`,
      [posting.id],
    );
    expect(relisted).toEqual({ declaration_box: 'AA', declaration_boxes: ['AA', 'BB'] });
  });

  it('refuses a list that does not start at the box the posting is known by', async () => {
    const message = await expectError(
      own,
      `update tax_postings set declaration_box = 'AA', declaration_boxes = array['BB', 'AA']
        where company_id = $1`,
      [ownCompany],
    );
    expect(message).toMatch(/tax_postings_boxes_start_at_the_box/);
  });
});

describe('what `ekwo pack check` refuses about the boxes a posting names', () => {
  const packs = packsRoot;
  const broken = packWhere('carries a periodic return', (pack) => pack.report !== null);

  /** A copy of that pack whose first base posting names `box` instead. */
  async function postingNaming(box: unknown): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'ekwo-pack-'));
    await cp(join(packs, 'schema'), join(dir, 'schema'), { recursive: true });
    await cp(join(packs, broken.slug), join(dir, broken.slug), { recursive: true });
    const path = join(dir, broken.slug, 'taxes.json');
    const taxes = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>[];
    let done = false;
    for (const tax of taxes) {
      const postings = (tax['postings'] ?? {}) as Record<string, Record<string, unknown>[]>;
      for (const posting of postings['invoice'] ?? []) {
        if (done || posting['type'] !== 'base' || posting['box'] === undefined) continue;
        posting['box'] = box;
        done = true;
      }
    }
    expect(done, `packs/${broken.slug} has no base posting naming a box`).toBe(true);
    await writeFile(path, JSON.stringify(taxes), 'utf8');
    const outcome = await readPack(broken.slug, dir).catch((e: unknown) => e as PackError);
    expect(outcome, 'the pack was accepted').toBeInstanceOf(Error);
    return (outcome as PackError).message;
  }

  it('accepts the packs of this repository as they are', async () => {
    for (const pack of allPacks) {
      for (const tax of pack.taxes) {
        for (const postings of Object.values(tax.postings)) {
          for (const posting of postings) {
            expect(posting.box, `${pack.slug} ${tax.code}`).toBe(posting.boxes[0] ?? null);
          }
        }
      }
    }
  });

  it('refuses a list with nothing in it', async () => {
    // The published schema says a list of boxes has at least one, so this is
    // refused before the structural checks run and the reader is told which
    // posting of which file it is.
    expect(await postingNaming([])).toMatch(/postings\.invoice\[0\]\.box: is neither/);
  });

  it('refuses the same box named twice by one posting', async () => {
    const box = broken.taxes
      .flatMap((tax) => tax.postings.invoice)
      .find((posting) => posting.type === 'base' && posting.box !== null)!.box!;
    expect(await postingNaming([box, box])).toMatch(
      new RegExp(`box ${box} is named twice by one posting`),
    );
  });

  it('refuses a box the form declares a total', async () => {
    // A total is added up from the boxes below it, so an amount written
    // straight into one would be counted twice: once by itself and once by
    // the sum that was already going to carry it.
    const total = broken.report!.boxes.find((b) => b.kind === 'total')!.box;
    expect(await postingNaming([total])).toMatch(
      new RegExp(`box ${total}:base is not a base box of this form`),
    );
  });

  it('refuses a box the form does not carry, wherever it stands in the list', async () => {
    const first = broken.taxes
      .flatMap((tax) => tax.postings.invoice)
      .find((posting) => posting.type === 'base' && posting.box !== null)!.box!;
    expect(await postingNaming([first, 'ZZZ'])).toMatch(
      /ZZZ:base is not a base box of this form/,
    );
  });
});

describe('the hidden boxes the packs still carry', () => {
  it('are intermediate totals, and never a box a posting writes into', () => {
    // A hidden box used to be two different things. One is a subtotal the
    // form works out and does not print, which is a fact about the form and
    // stays. The other was a leaf invented so that a posting reporting to one
    // box could feed a printed parent that is not a sum — the Estonian KMD
    // cost six of them and the British VAT Return three — and that reason is
    // gone: a posting names every box it prints in.
    for (const pack of allPacks) {
      const written = new Set(
        pack.taxes.flatMap((tax) => Object.values(tax.postings).flat()).flatMap((p) => p.boxes),
      );
      const wrong = (pack.report?.boxes ?? [])
        .filter((box) => box.hidden && (box.kind !== 'total' || written.has(box.box)))
        .map((box) => `${box.box}:${box.kind}`);
      expect(wrong, pack.slug).toEqual([]);
    }
  });

  it('are still exercised somewhere, so the flag is not a dead column', () => {
    const hidden = allPacks.flatMap((pack) => (pack.report?.boxes ?? []).filter((b) => b.hidden));
    expect(hidden.length, 'no pack carries a hidden box any more').toBeGreaterThan(0);
  });
});
