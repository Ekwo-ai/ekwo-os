import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, freshDatabase, one, rows } from './helpers/db.js';
import { newCompany, newContact, newDocument, type Fixture } from './helpers/factory.js';
import { newMember, plainSale, refusalAs } from './helpers/integrity.js';

// Decision 0101: a product line of a posted document that names no product —
// the sales a connector brought in before it knew what they were for — is
// given its product once by set_line_product(), which the guard of an issued
// line lets through and the trail records, and nothing else of the line, the
// document or its entry moves. set_line_products() does it pair by pair.

let db: PGlite;
let fx: Fixture;
let accountant: string;
let viewer: string;
let sale: { taxCode: string; accountCode: string };
let customer: string;
let hours: string;
let widgets: string;
let foreignProduct: string;
let analyticValue: string;
let number = 0;

const NOWHERE = '7d0f0b4e-0000-4000-8000-00000000abcd';

const fresh = (): string => `LP-${(number += 1).toString().padStart(5, '0')}`;

/**
 * A posted invoice of two product lines that name no product, under a number
 * of its own, dated `date`. Returns the document and its lines, in order.
 * `state` leaves it a draft.
 */
async function issued(
  state: 'draft' | 'posted' = 'posted',
  date = '2026-04-01',
): Promise<{ documentId: string; lines: string[] }> {
  const documentId = await newDocument(db, fx.companyId, {
    docType: 'sale_invoice',
    number: fresh(),
    contactId: customer,
    date,
    lines: [
      { name: 'Consulting, March', quantity: 3, unitPrice: 120, taxCode: sale.taxCode, accountCode: sale.accountCode },
      { name: 'Parts', quantity: 7, unitPrice: 13.37, discountPercent: 5, taxCode: sale.taxCode, accountCode: sale.accountCode },
    ],
  });
  if (state === 'posted') await db.query(`select post_document($1)`, [documentId]);
  const lines = await rows<{ id: string }>(db, `select id from document_lines where document_id = $1 order by sequence`, [documentId]);
  return { documentId, lines: lines.map((l) => l.id) };
}

/**
 * Everything a naming must leave as it was, as text: the document, its tax
 * summary, its lines but for the product and the stamp of the update, their
 * splits, the entry, its lines and their splits.
 */
async function snapshot(documentId: string): Promise<string> {
  const taken = await one<{ image: string }>(
    db,
    `select jsonb_build_object(
       'document', (select to_jsonb(d) from documents d where d.id = $1),
       'tax', (select coalesce(jsonb_agg(to_jsonb(t) order by t::text), '[]') from document_tax_summary t where t.document_id = $1),
       'lines', (select jsonb_agg(to_jsonb(l) - 'product_id' - 'updated_at' order by l.sequence) from document_lines l where l.document_id = $1),
       'line_splits', (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') from document_line_analytics x
                        join document_lines l on l.id = x.document_line_id where l.document_id = $1),
       'entry', (select to_jsonb(e) from entries e join documents d on d.entry_id = e.id where d.id = $1),
       'entry_lines', (select jsonb_agg(to_jsonb(el) order by el.sequence) from entry_lines el
                        join documents d on d.entry_id = el.entry_id where d.id = $1),
       'entry_splits', (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') from entry_line_analytics x
                         join entry_lines el on el.id = x.entry_line_id
                         join documents d on d.entry_id = el.entry_id where d.id = $1)
     )::text as image`,
    [documentId],
  );
  return taken.image;
}

const name = (lineId: string, productId: string, who = accountant): Promise<string> =>
  refusalAs(db, who, `select set_line_product($1, $2)`, [lineId, productId]);

beforeAll(async () => {
  db = await freshDatabase();
  fx = await newCompany(db);
  // The year before, which a test closes and reopens.
  await db.query(`insert into fiscal_years (company_id, name, start_date, end_date) values ($1, '2025', '2025-01-01', '2025-12-31')`, [
    fx.companyId,
  ]);
  accountant = await newMember(db, fx.companyId, 'accountant');
  viewer = await newMember(db, fx.companyId, 'viewer');
  sale = await plainSale(db, fx.companyId);
  customer = await newContact(db, fx.companyId, { name: 'Northwind Traders' });

  // A product that would move the line if its triggers had their way: it
  // carries attributes and a default analytic value.
  const axis = await one<{ id: string }>(
    db,
    `insert into analytic_axes (company_id, code, name) values ($1, 'PROJECT', 'Project') returning id`,
    [fx.companyId],
  );
  analyticValue = (
    await one<{ id: string }>(
      db,
      `insert into analytic_values (company_id, axis_id, code, name) values ($1, $2, 'P1', 'P1') returning id`,
      [fx.companyId, axis.id],
    )
  ).id;
  hours = (
    await one<{ id: string }>(
      db,
      `insert into products (company_id, code, name, kind, attributes, analytic_value_id)
       values ($1, 'HOURS', 'Consulting hours', 'service', '{"origin": "catalogue"}', $2) returning id`,
      [fx.companyId, analyticValue],
    )
  ).id;
  widgets = (
    await one<{ id: string }>(
      db,
      `insert into products (company_id, code, name, kind) values ($1, 'WIDGET', 'Widgets', 'goods') returning id`,
      [fx.companyId],
    )
  ).id;
  const elsewhere = await newCompany(db, { name: 'Elsewhere' });
  foreignProduct = (
    await one<{ id: string }>(
      db,
      `insert into products (company_id, code, name, kind) values ($1, 'HOURS', 'Consulting hours', 'service') returning id`,
      [elsewhere.companyId],
    )
  ).id;
}, 300_000);

afterAll(async () => {
  await db?.close();
});

describe('set_line_product()', () => {
  it('names an issued line once, writes the trail, and moves nothing else', async () => {
    const { documentId, lines } = await issued();
    const [line] = lines as [string];
    const before = await snapshot(documentId);

    const named = await asUser(db, accountant, () =>
      one<{ id: string; product_id: string }>(db, `select id, product_id from set_line_product($1, $2)`, [line, hours]),
    );
    expect(named).toEqual({ id: line, product_id: hours });

    // The document, its tax, its lines, their splits, the entry and its lines
    // are byte for byte what they were: the product's attributes were not
    // merged and its analytic default was not added.
    expect(await snapshot(documentId)).toBe(before);

    const trail = await one<{ action: string; actor_id: string; record_key: string; old_values: unknown; new_values: unknown }>(
      db,
      `select action, actor_id, record_key, old_values, new_values from audit_log
        where table_name = 'document_lines' and record_id = $1`,
      [line],
    );
    const issuedNumber = (await one<{ number: string }>(db, `select number from documents where id = $1`, [documentId])).number;
    expect(trail).toEqual({
      action: 'line_product_named',
      actor_id: accountant,
      record_key: `${issuedNumber}/10`,
      old_values: { product_id: null },
      new_values: { product_id: hours },
    });
  });

  it('lets product_report() count the line, as it counts a line named before posting', async () => {
    const report = async (): Promise<{ document_count: number; quantity: string; amount: string } | undefined> =>
      (
        await rows<{ product_id: string; document_count: number; quantity: string; amount: string }>(
          db,
          `select product_id, document_count, quantity::text, amount::text from product_report($1, '2026-01-01', '2026-12-31')
            where side = 'sale'`,
          [fx.companyId],
        )
      ).find((r) => r.product_id === widgets);

    expect(await report()).toBeUndefined();
    const { lines } = await issued();
    const parts = lines[1] as string;
    await asUser(db, accountant, () => db.query(`select set_line_product($1, $2)`, [parts, widgets]));

    const amount = (await one<{ amount: string }>(db, `select amount_untaxed::text as amount from document_lines where id = $1`, [parts])).amount;
    const counted = await report();
    expect(counted?.document_count).toBe(1);
    expect(Number(counted?.quantity)).toBe(7);
    expect(Number(counted?.amount)).toBe(Number(amount));
  });

  it('is allowed in a locked period: it moves no amount, account, tax or date', async () => {
    const { lines } = await issued();
    await db.query(`update companies set lock_date = date '2026-04-30' where id = $1`, [fx.companyId]);
    try {
      expect(await name(lines[0] as string, widgets)).toBe('accepted');
    } finally {
      await db.query(`update companies set lock_date = null where id = $1`, [fx.companyId]);
    }
  });

  it('refuses each case by its name', async () => {
    const { lines } = await issued();
    const [line, named] = lines as [string, string];
    await asUser(db, accountant, () => db.query(`select set_line_product($1, $2)`, [named, hours]));
    const draft = await issued('draft');
    const section = await issued('draft');
    const sectionLine = (
      await one<{ id: string }>(
        db,
        `insert into document_lines (document_id, company_id, sequence, line_type, name, quantity, unit_price)
         values ($1, $2, 5, 'section', 'Services', 0, 0) returning id`,
        [section.documentId, fx.companyId],
      )
    ).id;
    await db.query(`select post_document($1)`, [section.documentId]);

    expect(await name(NOWHERE, hours)).toMatch(/^unknown_line\b/);
    expect(await name(named, widgets)).toMatch(/^line_has_product\b.*crediting the document/);
    expect(await name(draft.lines[0] as string, hours)).toMatch(/^line_not_posted\b.*draft.*update the line, or replace_document_lines\(\)/);
    expect(await name(sectionLine, hours)).toMatch(/^line_not_a_product\b.*section/);
    expect(await name(line, NOWHERE)).toMatch(/^unknown_product\b/);
    expect(await name(line, foreignProduct)).toMatch(/^unknown_product\b/);
    expect(await name(line, hours, viewer)).toMatch(/^not_allowed\b.*documents\.write/);
    expect(await name(line, hours)).toBe('accepted');
  });

  it('refuses a caller whose documents.write was taken back', async () => {
    const { lines } = await issued();
    const limited = await newMember(db, fx.companyId, 'accountant');
    await db.query(`update company_members set capabilities_revoked = '{documents.write}' where user_id = $1`, [limited]);
    expect(await name(lines[0] as string, hours, limited)).toMatch(/^not_allowed\b.*documents\.write/);
  });
});

describe('set_line_products()', () => {
  it('answers each pair on its own, and a refusal undoes its pair alone', async () => {
    const { lines } = await issued();
    const [first, second] = lines as [string, string];
    const draft = await issued('draft');

    const answered = await asUser(db, accountant, () =>
      rows<{ line_id: string; product_id: string; named: boolean; refusal: string | null }>(
        db,
        `select * from set_line_products($1, $2)`,
        [
          [first, draft.lines[0], second, first, NOWHERE],
          [hours, hours, foreignProduct, widgets, widgets],
        ],
      ),
    );
    expect(answered.map((a) => [a.line_id, a.named, a.refusal?.split(':')[0] ?? null])).toEqual([
      [first, true, null],
      [draft.lines[0], false, 'line_not_posted'],
      [second, false, 'unknown_product'],
      [first, false, 'line_has_product'],
      [NOWHERE, false, 'unknown_line'],
    ]);

    const now = await rows<{ id: string; product_id: string | null }>(
      db,
      `select id, product_id from document_lines where id = any($1) order by sequence`,
      [[first, second, draft.lines[0]]],
    );
    expect(Object.fromEntries(now.map((l) => [l.id, l.product_id]))).toEqual({
      [first]: hours,
      [second]: null,
      [draft.lines[0] as string]: null,
    });
  });

  it('refuses two lists of different lengths', async () => {
    expect(await refusalAs(db, accountant, `select * from set_line_products($1, $2)`, [[NOWHERE], []])).toMatch(
      /^pairs_unbalanced\b/,
    );
  });
});

describe('the guard of an issued line', () => {
  it('still refuses the product of an issued line written by hand', async () => {
    const { lines } = await issued();
    expect(await refusalAs(db, accountant, `update document_lines set product_id = $2 where id = $1`, [lines[0], hours])).toMatch(
      /^document_posted\b.*product_id/,
    );
  });

  it('honours the setting for the line it names, for that column alone, and for a caller who may write a line', async () => {
    const { lines } = await issued();
    const [line, other] = lines as [string, string];
    const raise = (id: string): string => `select set_config('ekwo.naming_line_product', '${id}', true)`;

    expect(await refusalAs(db, accountant, `update document_lines set product_id = $2 where id = $1`, [line, hours], raise(other))).toMatch(
      /^document_posted\b/,
    );
    expect(
      await refusalAs(db, accountant, `update document_lines set product_id = $2, name = 'Moved' where id = $1`, [line, hours], raise(line)),
    ).toMatch(/^document_posted\b.*name, product_id/);

    const limited = await newMember(db, fx.companyId, 'accountant');
    await db.query(`update company_members set capabilities_revoked = '{documents.write}' where user_id = $1`, [limited]);
    // A member without documents.write is not let through by the setting: the
    // policy of the table hides the line from their update, which changes
    // nothing, and the function says why.
    await refusalAs(db, limited, `update document_lines set product_id = $2 where id = $1`, [line, hours], raise(line));
    expect((await one<{ product_id: string | null }>(db, `select product_id from document_lines where id = $1`, [line])).product_id).toBeNull();
    expect(await refusalAs(db, limited, `select set_line_product($1, $2)`, [line, hours])).toMatch(/^not_allowed\b.*documents\.write/);
  });

  it('refuses every other column of an issued line, with or without the setting', async () => {
    const { lines } = await issued();
    const line = lines[0] as string;
    const other = await one<{ id: string }>(
      db,
      `select id from accounts where company_id = $1 and account_type = 'income' and id <> (select account_id from document_lines where id = $2) order by code limit 1`,
      [fx.companyId, line],
    );
    const changes: Array<[string, string, unknown[]]> = [
      ['name', `name = 'Another name'`, []],
      ['description', `description = 'Another description'`, []],
      ['quantity', `quantity = quantity + 1`, []],
      ['unit_price', `unit_price = unit_price + 1`, []],
      ['discount_percent', `discount_percent = 10`, []],
      ['unit_code', `unit_code = 'XYZ'`, []],
      ['tax_id', `tax_id = null`, []],
      ['account_id', `account_id = $2`, [other.id]],
      ['attributes', `attributes = '{"origin": "by hand"}'`, []],
      ['sequence', `sequence = 99`, []],
      ['stated_tax_amount', `stated_tax_amount = 1`, []],
    ];
    for (const raised of [undefined, `select set_config('ekwo.naming_line_product', '${line}', true)`]) {
      for (const [column, set, extra] of changes) {
        const said = await refusalAs(db, accountant, `update document_lines set ${set} where id = $1`, [line, ...extra], raised);
        expect(said, `${column}${raised === undefined ? '' : ', with the setting'}`).toMatch(new RegExp(`^document_posted\\b.*${column}`));
      }
    }
  });

  it('refuses a naming that a trigger would widen to another column', async () => {
    // A trigger written later that forgets the setting: the function compares
    // the line before and after its update, and the whole naming is undone.
    const { lines } = await issued();
    const line = lines[0] as string;
    await db.exec('begin');
    try {
      await db.exec(`
        create function ekwo.test_line_widens() returns trigger language plpgsql as $$
        begin new.description := 'widened'; return new; end $$;
        create trigger document_lines_zz_widens before update on ekwo.document_lines
          for each row execute function ekwo.test_line_widens();`);
      const said = await db.query(`select set_line_product($1, $2)`, [line, hours]).then(
        () => 'accepted',
        (error: Error) => error.message,
      );
      expect(said).toMatch(/^line_moved_with_its_product\b.*description/);
    } finally {
      await db.exec('rollback');
    }
  });
});

describe('a closed financial year', () => {
  // Decision 0101, as amended on 4 December 2026: product_report() of a
  // closed year does not change after its closing, so the product of a line
  // whose document is booked in it is refused by name until the year is
  // reopened. A lock date alone refuses nothing (the locked-period test above).
  it('refuses the naming by name, in the function, the batch and the guard, until the year is reopened', async () => {
    const closed = await issued('posted', '2025-06-30');
    const open = await issued();
    const [line] = closed.lines as [string];
    const year = await one<{ id: string }>(db, `select id from fiscal_years where company_id = $1 and name = '2025'`, [fx.companyId]);
    await asUser(db, fx.ownerId, () => db.query(`select close_fiscal_year($1)`, [year.id]));
    try {
      const before = await snapshot(closed.documentId);

      expect(await name(line, hours)).toMatch(/^fiscal_year_closed: 2025-06-30 falls in a closed fiscal year\b.*reopen_fiscal_year\(\)/);

      const answered = await asUser(db, accountant, () =>
        rows<{ line_id: string; named: boolean; refusal: string | null }>(db, `select * from set_line_products($1, $2)`, [
          [line, open.lines[0]],
          [hours, hours],
        ]),
      );
      expect(answered.map((a) => [a.line_id, a.named, a.refusal?.split(':')[0] ?? null])).toEqual([
        [line, false, 'fiscal_year_closed'],
        [open.lines[0], true, null],
      ]);

      expect(
        await refusalAs(
          db,
          accountant,
          `update document_lines set product_id = $2 where id = $1`,
          [line, hours],
          `select set_config('ekwo.naming_line_product', '${line}', true)`,
        ),
      ).toMatch(/^fiscal_year_closed\b/);

      expect((await one<{ product_id: string | null }>(db, `select product_id from document_lines where id = $1`, [line])).product_id).toBeNull();
      expect(await snapshot(closed.documentId)).toBe(before);
    } finally {
      await asUser(db, fx.ownerId, () => db.query(`select reopen_fiscal_year($1)`, [year.id]));
    }

    expect(await name(line, hours)).toBe('accepted');
  });
});
