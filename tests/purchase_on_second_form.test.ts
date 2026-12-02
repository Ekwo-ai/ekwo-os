import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pack, PackTax } from '../packages/cli/src/index.js';
import { freshDatabase, rows } from './helpers/db.js';
import { newCompany } from './helpers/factory.js';
import { replayScenario } from './helpers/golden-scenario.js';
import { packWhere } from './helpers/packs.js';

/**
 * A purchase declared on a second form of its pack.
 *
 * A buyer registered in a state it is not established in owes that state's use
 * tax on what it uses there, and declares it on that state's return, beside
 * the tax of its sales: on New York's ST-100, the base is Column D, and
 * Column F is Columns C and D times the rate. The pack says it with data only
 * — a self-assessed purchase code whose postings name the second form in
 * `report` — and no migration. What is proved, on the pack's golden year
 * posted through `post_document()`:
 *
 *   1. the base of the purchase prints on the second form, in the box its
 *      base posting names;
 *   2. the tax box it shares with the sales is the sum of the form's bases
 *      times the rate;
 *   3. the liability is credited on the second form, and the tax is a cost.
 */

/** A self-assessed purchase whose base posting reports on a form other than the pack's first. */
function purchaseElsewhere(pack: Pack): PackTax | undefined {
  return pack.taxes.find(
    (tax) =>
      tax.scope === 'purchase' &&
      tax.treatment === 'self_assessed' &&
      (tax.postings['invoice'] ?? []).some(
        (p) => p.type === 'base' && p.report !== null && p.report !== pack.report?.code,
      ),
  );
}

const pack = packWhere('self-assesses a purchase on a second form of the pack', (p) =>
  purchaseElsewhere(p) !== undefined && p.golden !== null,
);
const tax = purchaseElsewhere(pack)!;
const base = tax.postings['invoice']!.find((p) => p.type === 'base')!;
const taxPosting = tax.postings['invoice']!.find((p) => p.type === 'tax' && p.box !== null)!;
const form = base.report!;

describe('a purchase on a second form, in the return', () => {
  let db: PGlite;
  let companyId: string;
  const golden = pack.golden!;
  const from = golden.fiscalYear.start;
  const to = golden.fiscalYear.end;

  beforeAll(async () => {
    db = await freshDatabase();
    ({ companyId } = await newCompany(db, {
      country: pack.manifest.country,
      name: `${golden.name} — a purchase on a second form`,
      chart: golden.chart,
      language: golden.language,
      fiscalYear: golden.fiscalYear,
    }));
    await replayScenario(db, companyId, golden);
  }, 300_000);

  afterAll(async () => {
    await db?.close();
  });

  async function printed(): Promise<{ box: string; kind: string; amount: string }[]> {
    return rows<{ box: string; kind: string; amount: string }>(
      db,
      `select box, kind, amount::text from vat_return($1, $2::date, $3::date, $4) where not computed`,
      [companyId, from, to, form],
    );
  }

  it('names the second form on its tax posting too', () => {
    expect(taxPosting.report).toBe(form);
    expect(taxPosting.factor).toBeLessThan(0);
  });

  it('prints the base of the purchase in the box its base posting names', async () => {
    const [row] = await rows<{ amount: string | null }>(
      db,
      `select sum(l.amount_untaxed) as amount
         from document_lines l
         join documents d on d.id = l.document_id
         join taxes t on t.id = l.tax_id
        where d.company_id = $1 and d.state = 'posted' and t.code = $2
          and d.document_date between $3::date and $4::date`,
      [companyId, tax.code, from, to],
    );
    const expected = Number(row?.amount ?? 0);
    expect(expected).not.toBe(0);
    const box = (await printed()).find((b) => b.box === base.box && b.kind === 'base');
    expect(Number(box?.amount)).toBeCloseTo(expected, 2);
  });

  it('makes the tax box the bases of the form times the rate', async () => {
    const boxes = await printed();
    const bases = boxes.filter((b) => b.kind === 'base').reduce((sum, b) => sum + Number(b.amount), 0);
    const owed = boxes.find((b) => b.box === taxPosting.box && b.kind === 'tax');
    expect(bases).not.toBe(0);
    expect(Number(owed?.amount)).toBeCloseTo((bases * tax.rate) / 100, 2);
  });

  it('credits the liability on the second form, and puts the tax on the line', async () => {
    const lines = await rows<{ posting_type: string; debit: string; credit: string; on_report: string | null }>(
      db,
      `select l.posting_type::text, l.debit::text, l.credit::text, l.report_code as on_report
         from entry_lines l
         join taxes t on t.id = l.tax_id
        where l.company_id = $1 and t.code = $2 and l.posting_type::text in ('tax', 'tax_on_base')`,
      [companyId, tax.code],
    );
    const credited = lines.filter((l) => l.posting_type === 'tax');
    const charged = lines.filter((l) => l.posting_type === 'tax_on_base');
    expect(credited.length).toBeGreaterThan(0);
    expect(credited.every((l) => l.on_report === form)).toBe(true);
    const sum = (ls: typeof lines, side: 'debit' | 'credit') => ls.reduce((s, l) => s + Number(l[side]), 0);
    expect(sum(credited, 'credit')).toBeCloseTo(sum(charged, 'debit'), 2);
    expect(sum(credited, 'credit')).toBeGreaterThan(0);
  });
});
