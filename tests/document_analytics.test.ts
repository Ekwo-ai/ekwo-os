import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, freshDatabase, one, rows } from './helpers/db.js';
import { newCompany, newContact, newDocument, type Fixture } from './helpers/factory.js';
import { newMember, plainSale, refusalAs } from './helpers/integrity.js';

// Decision 0076, amended: set_document_analytics() writes one split on every
// ledger line of a posted document's entry whose account carries a split,
// through entry_line_analytics and its guard, replacing the shares of the
// axes it names, and moves nothing else. The trail says it once.

let db: PGlite;
let fx: Fixture;
let accountant: string;
let viewer: string;
let sale: { taxCode: string; accountCode: string };
let customer: string;
let project: string;
let site: string;
const value = { alpha: '', beta: '', north: '', retired: '', foreign: '' };
let number = 0;

const NOWHERE = '7d0f0b4e-0000-4000-8000-00000000abcd';

const fresh = (): string => `DA-${(number += 1).toString().padStart(5, '0')}`;

/** A posted invoice of two lines on an income account, dated `date`; `state` leaves it a draft. */
async function issued(date = '2026-04-01', state: 'draft' | 'posted' = 'posted'): Promise<string> {
  const documentId = await newDocument(db, fx.companyId, {
    docType: 'sale_invoice',
    number: fresh(),
    contactId: customer,
    date,
    lines: [
      { name: 'Consulting', quantity: 3, unitPrice: 120, taxCode: sale.taxCode, accountCode: sale.accountCode },
      { name: 'Parts', quantity: 7, unitPrice: 13.37, discountPercent: 5, taxCode: sale.taxCode, accountCode: sale.accountCode },
    ],
  });
  if (state === 'posted') await db.query(`select post_document($1)`, [documentId]);
  return documentId;
}

/** The document, its lines, their own split, the entry and its lines, as text. */
async function snapshot(documentId: string): Promise<string> {
  const taken = await one<{ image: string }>(
    db,
    `select jsonb_build_object(
       'document', (select to_jsonb(d) from documents d where d.id = $1),
       'lines', (select jsonb_agg(to_jsonb(l) order by l.sequence) from document_lines l where l.document_id = $1),
       'line_splits', (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') from document_line_analytics x
                        join document_lines l on l.id = x.document_line_id where l.document_id = $1),
       'entry', (select to_jsonb(e) - 'updated_at' from entries e join documents d on d.entry_id = e.id where d.id = $1),
       'entry_lines', (select jsonb_agg(to_jsonb(el) - 'updated_at' order by el.sequence) from entry_lines el
                        join documents d on d.entry_id = el.entry_id where d.id = $1)
     )::text as image`,
    [documentId],
  );
  return taken.image;
}

interface Share {
  account: string;
  code: string;
  percentage: string;
  amount: string;
}

/** The shares of every line of the document's entry, with the account of the line. */
const sharesOf = (documentId: string): Promise<Share[]> =>
  rows<Share>(
    db,
    `select a.code as account, v.code, x.percentage::text, x.amount::text
       from documents d
       join entry_lines l on l.entry_id = d.entry_id
       join accounts a on a.id = l.account_id
       join entry_line_analytics x on x.entry_line_id = l.id
       join analytic_values v on v.id = x.analytic_value_id
      where d.id = $1
      order by l.sequence, v.code`,
    [documentId],
  );

const split = (documentId: string, shares: [string, number][], who = accountant): Promise<string> =>
  refusalAs(db, who, `select * from set_document_analytics($1, $2::jsonb)`, [
    documentId,
    JSON.stringify(shares.map(([id, percentage]) => ({ analytic_value_id: id, percentage }))),
  ]);

const splitNow = (documentId: string, shares: [string, number][]): Promise<unknown> =>
  asUser(db, accountant, () =>
    rows(db, `select * from set_document_analytics($1, $2::jsonb)`, [
      documentId,
      JSON.stringify(shares.map(([id, percentage]) => ({ analytic_value_id: id, percentage }))),
    ]),
  );

async function newValue(axis: string, code: string, companyId = fx.companyId): Promise<string> {
  return (
    await one<{ id: string }>(
      db,
      `insert into analytic_values (company_id, axis_id, code, name) values ($1, $2, $3, $3) returning id`,
      [companyId, axis, code],
    )
  ).id;
}

beforeAll(async () => {
  db = await freshDatabase();
  fx = await newCompany(db, { fiscalYear: { name: '2025', start: '2025-01-01', end: '2025-12-31' } });
  await db.query(`insert into fiscal_years (company_id, name, start_date, end_date) values ($1, '2026', '2026-01-01', '2026-12-31')`, [
    fx.companyId,
  ]);
  await db.query(`insert into auth.users (id, email) values ($1, 'owner@document-analytics.test') on conflict do nothing`, [
    fx.ownerId,
  ]);
  accountant = await newMember(db, fx.companyId, 'accountant');
  viewer = await newMember(db, fx.companyId, 'viewer');
  sale = await plainSale(db, fx.companyId);
  customer = await newContact(db, fx.companyId, { name: 'Northwind Traders' });

  const axis = async (code: string, companyId = fx.companyId): Promise<string> =>
    (
      await one<{ id: string }>(db, `insert into analytic_axes (company_id, code, name) values ($1, $2, $2) returning id`, [
        companyId,
        code,
      ])
    ).id;
  project = await axis('PROJECT');
  site = await axis('SITE');
  value.alpha = await newValue(project, 'ALPHA');
  value.beta = await newValue(project, 'BETA');
  value.north = await newValue(site, 'NORTH');
  value.retired = await newValue(project, 'OLD');
  await db.query(`update analytic_values set active = false where id = $1`, [value.retired]);
  const elsewhere = await newCompany(db, { name: 'Elsewhere' });
  value.foreign = await newValue(await axis('PROJECT', elsewhere.companyId), 'ALPHA', elsewhere.companyId);
}, 300_000);

afterAll(async () => {
  await db?.close();
});

describe('set_document_analytics()', () => {
  it('splits the income lines of the entry, which analytic_report() then reads, and moves nothing else', async () => {
    const documentId = await issued('2026-05-10');
    const before = await snapshot(documentId);
    const untaxed = Number(
      (await one<{ amount: string }>(db, `select amount_untaxed::text as amount from documents where id = $1`, [documentId])).amount,
    );

    await splitNow(documentId, [
      [value.alpha, 60],
      [value.beta, 40],
    ]);

    // Only the lines on the income account carry a share; the receivable and
    // the tax lines carry none.
    const shares = await sharesOf(documentId);
    expect(new Set(shares.map((s) => s.account))).toEqual(new Set([sale.accountCode]));
    const carried = await one<{ split: number; other: number }>(
      db,
      `select count(*) filter (where account_carries_analytics(l.account_id))::int as split,
              count(*) filter (where not account_carries_analytics(l.account_id)
                                 and exists (select 1 from entry_line_analytics x where x.entry_line_id = l.id))::int as other
         from documents d join entry_lines l on l.entry_id = d.entry_id where d.id = $1`,
      [documentId],
    );
    expect(carried.other).toBe(0);
    expect(shares).toHaveLength(carried.split * 2);

    const report = await rows<{ analytic_value_id: string | null; direct_income: string }>(
      db,
      `select analytic_value_id, direct_income::text from analytic_report($1, $2, '2026-05-01', '2026-05-31') where row_kind = 'value'`,
      [fx.companyId, project],
    );
    const income = Object.fromEntries(report.map((r) => [r.analytic_value_id, Number(r.direct_income)]));
    expect((income[value.alpha] ?? 0) + (income[value.beta] ?? 0)).toBeCloseTo(untaxed, 2);
    expect(income[value.alpha]).toBeCloseTo(Math.round(untaxed * 60) / 100, 1);

    expect(await snapshot(documentId)).toBe(before);
  });

  it('replaces the shares of the axes it names on a second call, and keeps the other axes', async () => {
    const documentId = await issued('2026-05-11');
    await splitNow(documentId, [
      [value.alpha, 60],
      [value.beta, 40],
    ]);
    await splitNow(documentId, [[value.north, 100]]);
    await splitNow(documentId, [[value.beta, 100]]);
    const codes = (await sharesOf(documentId)).map((s) => `${s.code} ${s.percentage}`);
    expect(new Set(codes)).toEqual(new Set(['BETA 100.000', 'NORTH 100.000']));
  });

  it('writes the trail once for the document', async () => {
    const documentId = await issued('2026-05-12');
    await splitNow(documentId, [[value.alpha, 100]]);
    const trail = await rows<{ action: string; actor_id: string; new_values: { split: unknown } }>(
      db,
      `select action, actor_id, new_values from audit_log where table_name = 'documents' and record_id = $1 and action = 'document_analytics_set'`,
      [documentId],
    );
    expect(trail).toHaveLength(1);
    expect(trail[0]?.actor_id).toBe(accountant);
    expect(trail[0]?.new_values.split).toEqual([{ analytic_value_id: value.alpha, percentage: 100 }]);
  });

  it('refuses each case by its name, before any share is written', async () => {
    const documentId = await issued('2026-05-13');
    const draft = await issued('2026-05-13', 'draft');

    expect(await split(NOWHERE, [[value.alpha, 100]])).toMatch(/^unknown_document\b/);
    expect(await split(documentId, [[value.alpha, 100]], viewer)).toMatch(/^not_allowed\b.*entries\.write/);
    expect(await split(draft, [[value.alpha, 100]])).toMatch(/^document_not_posted\b.*Split the lines of the draft/);
    expect(await split(documentId, [])).toMatch(/^analytic_split_empty\b/);
    expect(await split(documentId, [[value.alpha, 0]])).toMatch(/^analytic_split_malformed\b/);
    expect(await split(documentId, [[value.alpha, 101]])).toMatch(/^analytic_split_malformed\b/);
    expect(
      await refusalAs(db, accountant, `select * from set_document_analytics($1, $2::jsonb)`, [
        documentId,
        JSON.stringify([{ analytic_value_id: 'not an id', percentage: 10 }]),
      ]),
    ).toMatch(/^analytic_split_malformed\b/);
    expect(
      await split(documentId, [
        [value.alpha, 50],
        [value.alpha, 50],
      ]),
    ).toMatch(/^analytic_value_repeated\b/);
    expect(await split(documentId, [[NOWHERE, 100]])).toMatch(/^unknown_analytic_value\b/);
    expect(await split(documentId, [[value.foreign, 100]])).toMatch(/^unknown_analytic_value\b/);
    expect(await split(documentId, [[value.retired, 100]])).toMatch(/^analytic_value_retired\b.*OLD/);
    expect(
      await split(documentId, [
        [value.alpha, 70],
        [value.beta, 40],
      ]),
    ).toMatch(/^analytic_split_over_100\b.*PROJECT/);
    expect(await sharesOf(documentId)).toEqual([]);
    expect(await split(documentId, [[value.alpha, 100]])).toBe('accepted');
  });

  it('refuses a caller whose entries.write was taken back', async () => {
    const documentId = await issued('2026-05-14');
    const limited = await newMember(db, fx.companyId, 'accountant');
    await db.query(`update company_members set capabilities_revoked = '{entries.write}' where user_id = $1`, [limited]);
    expect(await split(documentId, [[value.alpha, 100]], limited)).toMatch(/^not_allowed\b.*entries\.write/);
  });

  it('refuses a document whose entry has no line that carries a split', async () => {
    const balanceSheet = await one<{ code: string }>(
      db,
      `select code from accounts where company_id = $1 and not account_carries_analytics(id) and account_type <> 'income' order by code limit 1`,
      [fx.companyId],
    );
    const documentId = await newDocument(db, fx.companyId, {
      docType: 'sale_invoice',
      number: fresh(),
      contactId: customer,
      date: '2026-05-15',
      lines: [{ name: 'Deposit', quantity: 1, unitPrice: 100, taxCode: sale.taxCode, accountCode: balanceSheet.code }],
    });
    await db.query(`select post_document($1)`, [documentId]);
    expect(await split(documentId, [[value.alpha, 100]])).toMatch(/^no_line_carries_analytics\b/);
  });

  it('is refused in a locked period, by name, and writes nothing', async () => {
    const documentId = await issued('2026-04-02');
    await db.query(`update companies set lock_date = date '2026-04-30' where id = $1`, [fx.companyId]);
    try {
      expect(await split(documentId, [[value.alpha, 100]])).toMatch(/^period_locked\b/);
    } finally {
      await db.query(`update companies set lock_date = null where id = $1`, [fx.companyId]);
    }
    expect(await sharesOf(documentId)).toEqual([]);
  });

  it('is refused in a closed fiscal year, by name, and writes nothing', async () => {
    const documentId = await issued('2025-06-30');
    const year = await one<{ id: string }>(db, `select id from fiscal_years where company_id = $1 and name = '2025'`, [fx.companyId]);
    await asUser(db, fx.ownerId, () => db.query(`select close_fiscal_year($1)`, [year.id]));
    expect(await split(documentId, [[value.alpha, 100]])).toMatch(/^fiscal_year_closed\b/);
    expect(await sharesOf(documentId)).toEqual([]);
  });
});
