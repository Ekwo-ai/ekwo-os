import type { PGlite } from '@electric-sql/pglite';
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { otherFormOf, packsDir, readPack, type Pack, type PackPosting } from '../packages/cli/src/index.js';
import { freshDatabase, rows } from './helpers/db.js';
import { newCompany } from './helpers/factory.js';
import { replayScenario } from './helpers/golden-scenario.js';
import { packWhere } from './helpers/packs.js';

/**
 * A sale gives its base to two forms (`20261201070000`).
 *
 * A country with no national return files one per state, and one sale can be
 * reported on two of them: as an interstate sale on the seller's own return,
 * and as a taxable sale on the return of the state it was delivered in. A base
 * posting names a box of another form of its pack as `<form>/<box>`, beside
 * its own boxes. What is proved:
 *
 *   1. `ekwo pack check` holds such a box to the form it names, and refuses it
 *      on a tax posting, first in the list, on the posting's own form and on a
 *      form the pack does not carry;
 *   2. the pack's golden year, posted through `post_document()`, prints that
 *      base on the other form in that box — and only there — while every line
 *      is booked once.
 */

interface Named {
  tax: string;
  kind: string;
  posting: PackPosting;
  form: string;
  box: string;
}

/** Every box of another form a base posting of the pack names. */
function namedElsewhere(pack: Pack): Named[] {
  return pack.taxes.flatMap((tax) =>
    Object.entries(tax.postings).flatMap(([kind, postings]) =>
      postings.flatMap((posting) =>
        posting.boxes
          .map((b) => otherFormOf(b))
          .filter((o): o is { form: string; box: string } => o !== null)
          .map((o) => ({ tax: tax.code, kind, posting, form: o.form, box: o.box })),
      ),
    ),
  );
}

const pack = packWhere('prints the base of a sale on a second form of the pack', (p) =>
  namedElsewhere(p).some((n) => n.kind === 'invoice') && p.golden !== null,
);
const named = namedElsewhere(pack).find((n) => n.kind === 'invoice')!;

async function copyWith(change: (taxes: Record<string, unknown>[]) => void): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ekwo-two-forms-'));
  await cp(join(packsDir(), 'schema'), join(dir, 'schema'), { recursive: true });
  await cp(join(packsDir(), pack.slug), join(dir, pack.slug), { recursive: true });
  const file = join(dir, pack.slug, 'taxes.json');
  const raw = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>[] | Record<string, unknown>;
  change((Array.isArray(raw) ? raw : raw['taxes']) as Record<string, unknown>[]);
  await writeFile(file, JSON.stringify(raw), 'utf8');
  return dir;
}

/** The raw postings of the tax under test, of the kind under test. */
function postingsOf(taxes: Record<string, unknown>[]): Record<string, unknown>[] {
  const tax = taxes.find((t) => t['code'] === named.tax)!;
  return (tax['postings'] as Record<string, Record<string, unknown>[]>)[named.kind]!;
}

function baseOf(taxes: Record<string, unknown>[]): Record<string, unknown> {
  return postingsOf(taxes).find((p) => p['type'] === 'base')!;
}

const qualified = `${named.form}/${named.box}`;

describe('a box of another form, in the pack', () => {
  it('is read as named, after the posting\'s own boxes', () => {
    expect(named.posting.type).toBe('base');
    expect(named.posting.boxes.indexOf(qualified)).toBeGreaterThan(0);
    expect(named.posting.box).not.toContain('/');
    expect(named.form).not.toBe(named.posting.report);
  });

  it('is refused on a tax posting', async () => {
    const dir = await copyWith((taxes) => {
      const tax = postingsOf(taxes).find((p) => p['type'] === 'tax')!;
      const own = tax['box'];
      tax['box'] = [...(Array.isArray(own) ? own : [own]), qualified];
    });
    await expect(readPack(pack.slug, dir)).rejects.toThrow(/only a base posting prints on a second form/);
  });

  it('is refused first in the list', async () => {
    const dir = await copyWith((taxes) => {
      const base = baseOf(taxes);
      const boxes = base['box'] as string[];
      base['box'] = [qualified, ...boxes.filter((b) => b !== qualified)];
    });
    await expect(readPack(pack.slug, dir)).rejects.toThrow(/the first box is the one the posting is known by/);
  });

  it('is refused on the posting\'s own form, and on a form the pack does not carry', async () => {
    const own = await copyWith((taxes) => {
      const base = baseOf(taxes);
      base['report'] = named.form;
    });
    await expect(readPack(pack.slug, own)).rejects.toThrow(/names the posting's own form/);

    const stray = await copyWith((taxes) => {
      const base = baseOf(taxes);
      base['box'] = (base['box'] as string[]).map((b) => (b === qualified ? `NO-SUCH-FORM/${named.box}` : b));
    });
    await expect(readPack(pack.slug, stray)).rejects.toThrow(/names NO-SUCH-FORM, which is not a form/);
  });

  it('is held to the boxes of the form it names', async () => {
    const dir = await copyWith((taxes) => {
      const base = baseOf(taxes);
      base['box'] = (base['box'] as string[]).map((b) => (b === qualified ? `${named.form}/NOBOX` : b));
    });
    await expect(readPack(pack.slug, dir)).rejects.toThrow(/NOBOX:base is not a base box of this form/);
  });
});

describe('a box of another form, in the return', () => {
  let db: PGlite;
  let companyId: string;
  const golden = pack.golden!;
  const from = golden.fiscalYear.start;
  const to = golden.fiscalYear.end;

  beforeAll(async () => {
    db = await freshDatabase();
    ({ companyId } = await newCompany(db, {
      country: pack.manifest.country,
      name: `${golden.name} — two forms`,
      chart: golden.chart,
      language: golden.language,
      fiscalYear: golden.fiscalYear,
    }));
    await replayScenario(db, companyId, golden);
  }, 300_000);

  afterAll(async () => {
    await db?.close();
  });

  /** The untaxed amount of the posted documents' lines under the tax, signed as the posting reports it. */
  async function baseUnder(tax: string, kind: 'invoice' | 'credit_note'): Promise<number> {
    const [row] = await rows<{ amount: string | null }>(
      db,
      `select sum(l.amount_untaxed) as amount
         from document_lines l
         join documents d on d.id = l.document_id
         join taxes t on t.id = l.tax_id
        where d.company_id = $1 and d.state = 'posted' and t.code = $2
          and d.doc_type::text like case when $3 = 'invoice' then '%invoice' else '%credit_note' end
          and d.document_date between $4::date and $5::date`,
      [companyId, tax, kind, from, to],
    );
    return Number(row?.amount ?? 0);
  }

  it('prints the base on the other form, in that box', async () => {
    const boxes = await rows<{ box: string; kind: string; amount: string }>(
      db,
      `select box, kind, amount::text from vat_return($1, $2::date, $3::date, $4) where not computed`,
      [companyId, from, to, named.form],
    );
    const printed = boxes.find((b) => b.box === named.box && b.kind === 'base');
    const credit = namedElsewhere(pack).find((n) => n.tax === named.tax && n.kind === 'credit_note');
    const expected =
      ((await baseUnder(named.tax, 'invoice')) * named.posting.box_factor) / 100 +
      (credit ? ((await baseUnder(named.tax, 'credit_note')) * credit.posting.box_factor) / 100 : 0);
    expect(expected).not.toBe(0);
    expect(Number(printed?.amount)).toBeCloseTo(expected, 2);
    // No box of the form is named with a prefix, and no other form's box leaks in.
    expect(boxes.every((b) => !b.box.includes('/'))).toBe(true);
  });

  it('keeps the prefixed box off the posting\'s own form', async () => {
    const own = named.posting.report!;
    const boxes = await rows<{ box: string }>(
      db,
      `select box from vat_return($1, $2::date, $3::date, $4)`,
      [companyId, from, to, own],
    );
    expect(boxes.some((b) => b.box.includes('/'))).toBe(false);
  });

  it('books the line once', async () => {
    const [row] = await rows<{ lines: number }>(
      db,
      `select count(*)::int as lines
         from entry_lines l
         join taxes t on t.id = l.tax_id
        where l.company_id = $1 and t.code = $2 and l.posting_type = 'base'
          and $3 = any(l.declaration_boxes)`,
      [companyId, named.tax, qualified],
    );
    const [docs] = await rows<{ lines: number }>(
      db,
      `select count(*)::int as lines
         from document_lines l
         join documents d on d.id = l.document_id
         join taxes t on t.id = l.tax_id
        where d.company_id = $1 and d.state = 'posted' and t.code = $2`,
      [companyId, named.tax],
    );
    expect(row!.lines).toBeGreaterThan(0);
    expect(row!.lines).toBeLessThanOrEqual(docs!.lines);
  });
});
