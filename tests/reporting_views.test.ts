/**
 * The reporting views a BI tool reads, and the role it reads them under
 * (`supabase/migrations/20261207160216_reporting_views.sql`, `docs/bi-tools.md`).
 *
 * What is guarded: each view gives the figure the reader of the same question
 * gives, for the same company and period — `trial_balance()` per account,
 * `journal_book()` per journal, `analytic_report()` per value, unassigned part
 * and total, `owed_on_documents()` per side and currency, `portfolio_lines()`
 * for the bank lines still to reconcile, each document's untaxed amount and
 * `trial_balance()` on the sales account for its lines, `aged_balance()` on
 * any day for what is open on a line — with a draft entry
 * or document left out exactly as they leave it out; a
 * line split nowhere on an axis is a row of that axis; and the role reads the
 * views and nothing else: no table, no write, no function of the books, and
 * no row of a company it was not given — with no key, with a key of another
 * company, or with a key that was withdrawn. A login's companies are those of
 * the live keys issued for it (`api_keys.database_role`), read by
 * `session_user` and never by `current_user`, and by nothing a session can
 * write: a login that writes `request.jwt.claims` or `ekwo.api_key` itself
 * reads what it read before. A person, or a key presented, reads nothing
 * through the views.
 */

import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, expectError, freshDatabase, one, rows } from './helpers/db.js';
import { newCompany, newContact, newDocument } from './helpers/factory.js';
import { packWhere, roleOf } from './helpers/packs.js';

const LOGIN = 'reporting_views_test_login';
const OTHER_LOGIN = 'reporting_views_other_company_login';
const KEYLESS = 'reporting_views_keyless_login';
const FROM = '2026-01-01';
const TO = '2026-12-31';

let db: PGlite;
let companyId: string;
let ownerId: string;
let otherCompanyId: string;
let otherOwnerId: string;
let sales: string;
let purchase: string;
let draftEntryId: string;
let draftDocumentId: string;
let projectAxis: string;
let siteAxis: string;
let keyId: string;
let bankAccountId: string;
let settledBankLine: string;
let unboundKeyHash: string;
let saleId: string;

const hashOf = async (secret: string): Promise<string> =>
  (await one<{ h: string }>(db, `select encode(sha256(convert_to($1, 'UTF8')), 'hex') as h`, [secret])).h;

const READING = '["entries.read", "settings.read", "contacts.read", "documents.read", "bank.read", "products.read"]';

/** A key on `company`, issued by `owner` for the login `login` (or for nobody). */
const issue = async (company: string, owner: string, login: string | null): Promise<{ api_key_id: string; secret: string }> =>
  asUser(db, owner, () =>
    one<{ api_key_id: string; secret: string }>(
      db,
      `select * from create_api_key($1, 'BI tool', $2::jsonb, null, 'review', $3)`,
      [company, READING, login],
    ),
  );

/**
 * What a BI tool connected as `login` runs: the session is that login
 * (`session_user`), nobody signed in and nothing presented, unless `claims`
 * or `hash` writes the settings a session may write itself. `then` runs inside
 * the session first, e.g. a `set role`.
 */
async function asSession<T>(
  login: string,
  fn: () => Promise<T>,
  opts: { claims?: string; hash?: string; then?: string } = {},
): Promise<T> {
  // Switched back by name: PGlite keeps the new identity on a
  // `reset session authorization`, and the superuser may set it back.
  const { me } = await one<{ me: string }>(db, `select session_user::text as me`);
  await db.exec(
    `select set_config('request.jwt.claims', '', false);
     select set_config('ekwo.installing', '', false);
     select set_config('ekwo.api_key', '', false);
     set session authorization ${login};
     select set_config('request.jwt.claims', '${opts.claims ?? ''}', false);
     select set_config('ekwo.api_key', '${opts.hash ?? ''}', false);
     ${opts.then ?? ''}`,
  );
  try {
    return await fn();
  } finally {
    await db.exec(
      `reset role;
       set session authorization ${me};
       select set_config('request.jwt.claims', '', false);
       select set_config('ekwo.api_key', '', false);
       select set_config('ekwo.installing', 'on', false);`,
    );
  }
}

const VIEWS = [
  'ekwo.reporting_entry_lines',
  'ekwo.reporting_analytic_shares',
  'ekwo.reporting_accounts',
  'ekwo.reporting_fiscal_years',
  'ekwo.reporting_analytic_axes',
  'ekwo.reporting_analytic_values',
  'ekwo.reporting_documents',
  'ekwo.reporting_bank_lines',
  'ekwo.reporting_document_lines',
];

/** The companies a session of `login` sees a row of, across every view. */
const companiesSeen = (login: string, opts: { claims?: string; hash?: string; then?: string } = {}) =>
  asSession(
    login,
    async () => {
      const seen = new Set<string>();
      for (const view of VIEWS) {
        for (const r of await rows<{ company_id: string }>(db, `select distinct company_id from ${view}`)) seen.add(r.company_id);
      }
      return [...seen].sort();
    },
    opts,
  );

const claimsOf = (userId: string): string => JSON.stringify({ sub: userId, role: 'authenticated' });

const n = (value: unknown): number => Number(value ?? 0);
const cents = (value: unknown): string => n(value).toFixed(2);

beforeAll(async () => {
  const pack = packWhere('names a sales and a purchase account', (p) => {
    const roles = p.manifest.defaults.roles;
    return ['sales', 'purchase'].every((role) => typeof roles[role] === 'string');
  });
  sales = roleOf(pack, 'sales');
  purchase = roleOf(pack, 'purchase');
  const country = pack.manifest.country;

  db = await freshDatabase();
  ({ companyId, ownerId } = await newCompany(db, { country, name: 'Reporting views' }));
  ({ companyId: otherCompanyId, ownerId: otherOwnerId } = await newCompany(db, { country, name: 'Not granted' }));
  for (const [id, email] of [
    [ownerId, 'owner@reporting.test'],
    [otherOwnerId, 'other@reporting.test'],
  ]) {
    await db.query(`insert into auth.users (id, email) values ($1, $2) on conflict do nothing`, [id, email]);
  }

  // Two axes: the project splits the sale, nothing splits on the site.
  projectAxis = (await one<{ id: string }>(db, `insert into analytic_axes (company_id, code, name) values ($1, 'PROJECT', 'Project') returning id`, [companyId])).id;
  siteAxis = (await one<{ id: string }>(db, `insert into analytic_axes (company_id, code, name) values ($1, 'SITE', 'Site') returning id`, [companyId])).id;
  const value = async (code: string): Promise<string> =>
    (await one<{ id: string }>(db, `insert into analytic_values (company_id, axis_id, code, name) values ($1, $2, $3, $3) returning id`, [companyId, projectAxis, code])).id;
  const alpha = await value('ALPHA');
  const beta = await value('BETA');

  const customer = await newContact(db, companyId, { country, name: 'A customer' });
  const supplier = await newContact(db, companyId, { country, name: 'A supplier', type: 'supplier' });

  const sale = await newDocument(db, companyId, {
    docType: 'sale_invoice',
    contactId: customer,
    date: '2026-03-10',
    lines: [
      { name: 'Split sale', unitPrice: 1000, accountCode: sales, taxCode: null },
      { name: 'Half split sale', unitPrice: 300, accountCode: sales, taxCode: null },
    ],
  });
  const line = async (doc: string, name: string): Promise<string> =>
    (await one<{ id: string }>(db, `select id from document_lines where document_id = $1 and name = $2`, [doc, name])).id;
  const split = await line(sale, 'Split sale');
  const half = await line(sale, 'Half split sale');
  // One line names a product; the other names none.
  const product = (
    await one<{ id: string }>(
      db,
      `insert into products (company_id, code, name, currency_code)
       select id, 'CONSULTING', 'Consulting', currency_code from companies where id = $1 returning id`,
      [companyId],
    )
  ).id;
  await db.query(`update document_lines set product_id = $1 where id = $2`, [product, split]);
  for (const [lineId, valueId, percentage] of [
    [split, alpha, 60],
    [split, beta, 40],
    [half, beta, 50],
  ] as const) {
    await db.query(
      `insert into document_line_analytics (company_id, document_line_id, analytic_value_id, percentage)
       values ($1, $2, $3, $4)`,
      [companyId, lineId, valueId, percentage],
    );
  }
  const bought = await newDocument(db, companyId, {
    docType: 'purchase_invoice',
    contactId: supplier,
    date: '2026-04-12',
    lines: [{ name: 'Unsplit purchase', unitPrice: 400, accountCode: purchase, taxCode: null }],
  });
  await db.query(`select post_document($1)`, [sale]);
  saleId = sale;
  await db.query(`select post_document($1)`, [bought]);

  // A part of the sale paid and matched, so what is left to pay is not the total.
  const payment = (
    await one<{ id: string }>(
      db,
      `insert into payments (company_id, direction, payment_date, amount, contact_id, journal_id)
       select d.company_id, 'inbound', date '2026-03-20', 500, d.contact_id,
              (select j.id from journals j where j.company_id = d.company_id and j.journal_type = 'bank' order by j.code limit 1)
         from documents d where d.id = $1
       returning id`,
      [sale],
    )
  ).id;
  await db.query(`select post_payment($1)`, [payment]);
  await db.query(
    `select reconcile(
       (select l.id from entry_lines l join documents d on d.entry_id = l.entry_id
          join accounts a on a.id = l.account_id where d.id = $1 and a.reconcilable),
       (select l.id from entry_lines l join payments p on p.entry_id = l.entry_id
          join accounts a on a.id = l.account_id where p.id = $2 and a.reconcilable))`,
    [sale, payment],
  );
  // Money the customer sent and nobody matched: the ledger counts it in what
  // they owe, and no invoice does.
  const advance = (
    await one<{ id: string }>(
      db,
      `insert into payments (company_id, direction, payment_date, amount, contact_id, journal_id)
       select company_id, direction, date '2026-06-01', 120, contact_id, journal_id from payments where id = $1
       returning id`,
      [payment],
    )
  ).id;
  await db.query(`select post_payment($1)`, [advance]);
  // A bank account with one statement: a customer's transfer still to
  // reconcile, bank charges settled on their own, a line set aside.
  const bankAccount = async (company: string): Promise<string> =>
    (
      await one<{ id: string }>(
        db,
        `insert into bank_accounts (company_id, name, currency_code, journal_id)
         select c.id, 'Current account', c.currency_code,
                (select j.id from journals j where j.company_id = c.id and j.journal_type = 'bank' order by j.code limit 1)
           from companies c where c.id = $1
         returning id`,
        [company],
      )
    ).id;
  const bankLine = async (company: string, account: string, statement: string | null, sequence: number, amount: number, opts: { contact?: string; state?: string } = {}): Promise<string> =>
    (
      await one<{ id: string }>(
        db,
        `insert into bank_transactions (company_id, bank_account_id, statement_id, sequence, transaction_date, amount, currency_code, contact_id, state, description)
         select $1, $2, $3, $4::int, date '2026-03-25', $5, c.currency_code, $6, $7::bank_transaction_state, 'Line ' || $4::text from companies c where c.id = $1
         returning id`,
        [company, account, statement, sequence, amount, opts.contact ?? null, opts.state ?? 'pending'],
      )
    ).id;
  bankAccountId = await bankAccount(companyId);
  const statement = (
    await one<{ id: string }>(
      db,
      `insert into bank_statements (company_id, bank_account_id, name, statement_date) values ($1, $2, 'March', date '2026-03-31') returning id`,
      [companyId, bankAccountId],
    )
  ).id;
  await bankLine(companyId, bankAccountId, statement, 1, 250, { contact: customer });
  const charges = await bankLine(companyId, bankAccountId, statement, 2, -15);
  await bankLine(companyId, bankAccountId, statement, 3, 40, { state: 'ignored' });
  settledBankLine = await asUser(db, ownerId, async () =>
    (
      await one<{ id: string }>(
        db,
        `select id from settle_from_bank_statement($1, null, null, jsonb_build_array(jsonb_build_object('account', $2::text, 'amount', 15)))`,
        [charges, purchase],
      )
    ).id,
  );

  // A draft invoice: no reader counts it.
  draftDocumentId = await newDocument(db, companyId, {
    docType: 'sale_invoice',
    contactId: customer,
    date: '2026-05-02',
    lines: [{ name: 'Draft sale', unitPrice: 9999, accountCode: sales, taxCode: null }],
  });

  // A draft entry, inside the period, on the sales account: no reader counts it.
  draftEntryId = (
    await one<{ id: string }>(
      db,
      `insert into entries (company_id, journal_id, entry_date, description, state)
       select $1, miscellaneous_journal_id, date '2026-05-01', 'A draft', 'draft' from companies where id = $1
       returning id`,
      [companyId],
    )
  ).id;
  await db.query(
    `insert into entry_lines (entry_id, company_id, account_id, sequence, debit, credit)
     values ($1, $2, account_id_by_code($2, $3), 10, 0, 9999)`,
    [draftEntryId, companyId, sales],
  );

  // The other company has books too, and nobody gives them to the login.
  const stranger = await newContact(db, otherCompanyId, { country, name: 'Their customer' });
  const theirs = await newDocument(db, otherCompanyId, {
    docType: 'sale_invoice',
    contactId: stranger,
    date: '2026-03-11',
    lines: [{ name: 'Their sale', unitPrice: 777, accountCode: sales, taxCode: null }],
  });
  await db.query(`select post_document($1)`, [theirs]);
  await bankLine(otherCompanyId, await bankAccount(otherCompanyId), null, 1, 777);

  await db.exec(`create role ${LOGIN} login in role ekwo_reporting;
                 create role ${OTHER_LOGIN} login in role ekwo_reporting;
                 create role ${KEYLESS} login in role ekwo_reporting;`);
  ({ api_key_id: keyId } = await issue(companyId, ownerId, LOGIN));
  await issue(otherCompanyId, otherOwnerId, OTHER_LOGIN);
  // A key of the other company issued for nobody, presented the usual way.
  unboundKeyHash = await hashOf((await issue(otherCompanyId, otherOwnerId, null)).secret);
}, 180_000);

afterAll(async () => {
  await db.close();
});

describe('one question, one answer', () => {
  it('gives the debit and the credit of trial_balance(), account by account', async () => {
    const balance = await rows<{ account_code: string; debit: string; credit: string }>(
      db,
      `select account_code, debit::text, credit::text from trial_balance($1, $2, $3)
        where debit <> 0 or credit <> 0 order by account_code`,
      [companyId, FROM, TO],
    );
    const viewed = await asSession(LOGIN, () =>
      rows<{ account_code: string; debit: string; credit: string }>(
        db,
        `select account_code, sum(debit)::text as debit, sum(credit)::text as credit
           from ekwo.reporting_entry_lines
          where company_id = $1 and entry_date between $2 and $3
          group by account_code order by account_code`,
        [companyId, FROM, TO],
      ),
    );
    expect(balance.length).toBeGreaterThan(0);
    expect(viewed.map((r) => [r.account_code, cents(r.debit), cents(r.credit)])).toEqual(
      balance.map((r) => [r.account_code, cents(r.debit), cents(r.credit)]),
    );
  });

  it('gives the lines of journal_book(), journal by journal, with the same labels and contacts', async () => {
    const book = await rows<{ entry_line_id: string; journal_code: string; line_name: string | null; contact_name: string | null; debit: string; credit: string }>(
      db,
      `select entry_line_id, journal_code, line_name, contact_name, debit::text, credit::text
         from journal_book($1, $2, $3, null) order by entry_line_id`,
      [companyId, FROM, TO],
    );
    const viewed = await asSession(LOGIN, () =>
      rows<{ entry_line_id: string; journal_code: string; line_label: string | null; contact_name: string | null; debit: string; credit: string; balance: string }>(
        db,
        `select entry_line_id, journal_code, line_label, contact_name, debit::text, credit::text, balance::text
           from ekwo.reporting_entry_lines
          where company_id = $1 and entry_date between $2 and $3 order by entry_line_id`,
        [companyId, FROM, TO],
      ),
    );
    expect(viewed.map((r) => [r.entry_line_id, r.journal_code, r.line_label, r.contact_name, cents(r.debit), cents(r.credit)])).toEqual(
      book.map((r) => [r.entry_line_id, r.journal_code, r.line_name, r.contact_name, cents(r.debit), cents(r.credit)]),
    );
    for (const r of viewed) expect(cents(r.balance)).toBe(cents(n(r.debit) - n(r.credit)));
  });

  it('leaves the draft out, as those readers do', async () => {
    const seen = await asSession(LOGIN, async () => [
      ...(await rows(db, `select 1 from ekwo.reporting_entry_lines where entry_id = $1`, [draftEntryId])),
      ...(await rows(
        db,
        `select 1 from ekwo.reporting_analytic_shares s
           join ekwo.reporting_entry_lines l using (entry_line_id) where l.entry_id = $1`,
        [draftEntryId],
      )),
    ]);
    expect(seen).toEqual([]);
    const drafted = await one<{ count: number }>(db, `select count(*)::int as count from entry_lines where entry_id = $1`, [draftEntryId]);
    expect(drafted.count).toBe(1);
  });

  for (const axis of ['PROJECT', 'SITE'] as const) {
    it(`gives analytic_report() on the ${axis.toLowerCase()} axis: each value, the unassigned part and the total`, async () => {
      const axisId = axis === 'PROJECT' ? projectAxis : siteAxis;
      const report = await rows<{ row_kind: string; code: string | null; direct_income: string; direct_expense: string; direct_fixed_assets: string }>(
        db,
        `select row_kind, code, direct_income::text, direct_expense::text, direct_fixed_assets::text
           from analytic_report($1, $2, $3, $4)`,
        [companyId, axisId, FROM, TO],
      );
      // The report's own sign: income is a credit, so its balance is flipped.
      const viewed = await asSession(LOGIN, () =>
        rows<{ row_kind: string; code: string | null; income: string; expense: string; fixed_assets: string }>(
          db,
          `with s as (select * from ekwo.reporting_analytic_shares where company_id = $1 and axis_id = $2
                        and entry_date between $3 and $4),
                 grouped as (
                   select case when is_assigned then 'value' else 'unassigned' end as row_kind, value_code as code,
                          -sum(amount) filter (where report_group = 'income') as income,
                          sum(amount) filter (where report_group = 'expense') as expense,
                          sum(amount) filter (where report_group = 'fixed_assets') as fixed_assets
                     from s group by 1, 2
                   union all
                   select 'total', null,
                          -sum(amount) filter (where report_group = 'income'),
                          sum(amount) filter (where report_group = 'expense'),
                          sum(amount) filter (where report_group = 'fixed_assets')
                     from s)
           select row_kind, code, coalesce(income, 0)::text as income, coalesce(expense, 0)::text as expense,
                  coalesce(fixed_assets, 0)::text as fixed_assets
             from grouped`,
          [companyId, axisId, FROM, TO],
        ),
      );
      const key = (kind: string, code: string | null): string => `${kind}:${code ?? ''}`;
      const expected = new Map(report.map((r) => [key(r.row_kind, r.code), [cents(r.direct_income), cents(r.direct_expense), cents(r.direct_fixed_assets)]]));
      const actual = new Map(viewed.map((r) => [key(r.row_kind, r.code), [cents(r.income), cents(r.expense), cents(r.fixed_assets)]]));
      // The report always has an unassigned row; the view has one only when a line is left unsplit.
      if (!actual.has('unassigned:')) actual.set('unassigned:', ['0.00', '0.00', '0.00']);
      expect(Object.fromEntries(actual)).toEqual(Object.fromEntries(expected));
      expect(n(expected.get('total:')?.[0])).toBeGreaterThan(0);
    });
  }

  it('counts a line split nowhere on an axis, as one row of that axis at 100 %', async () => {
    const unsplit = await asSession(LOGIN, () =>
      rows<{ axis_code: string; percentage: string; is_assigned: boolean; line_label: string | null }>(
        db,
        `select s.axis_code, s.percentage::text, s.is_assigned, l.line_label
           from ekwo.reporting_analytic_shares s
           join ekwo.reporting_entry_lines l using (entry_line_id)
          where s.company_id = $1 and s.value_id is null
          order by s.axis_code, l.line_label`,
        [companyId],
      ),
    );
    expect(unsplit.map((r) => [r.axis_code, r.line_label, n(r.percentage), r.is_assigned])).toEqual([
      ['PROJECT', 'Half split sale', 50, false],
      // The bank charges, settled from the statement line on their own.
      ['PROJECT', 'Line 2', 100, false],
      ['PROJECT', 'Unsplit purchase', 100, false],
      ['SITE', 'Half split sale', 100, false],
      ['SITE', 'Line 2', 100, false],
      ['SITE', 'Split sale', 100, false],
      ['SITE', 'Unsplit purchase', 100, false],
    ]);
  });

  it('gives owed_on_documents(): what is left to pay on the invoices, side by side', async () => {
    const owed = await rows<{ side: string; currency_code: string; invoices: number; owed: string }>(
      db,
      `select side, currency_code, invoices, owed::text from owed_on_documents($1, $2::date)`,
      [companyId, TO],
    );
    const viewed = await asSession(LOGIN, () =>
      rows<{ side: string; currency_code: string; invoices: number; owed: string }>(
        db,
        `select side, currency_code, count(*)::int as invoices, sum(amount_residual)::text as owed
           from ekwo.reporting_documents
          where company_id = $1 and document_type in ('sale_invoice', 'purchase_invoice')
            and payment_state in ('not_paid', 'partially_paid')
          group by 1, 2 order by 1 desc, 2`,
        [companyId],
      ),
    );
    expect(owed.map((r) => r.side)).toEqual(['sale', 'purchase']);
    expect(viewed.map((r) => [r.side, r.currency_code, r.invoices, cents(r.owed)])).toEqual(
      owed.map((r) => [r.side, r.currency_code, r.invoices, cents(r.owed)]),
    );
  });

  it('gives each invoice its total, what was paid and what is left, against the books', async () => {
    const docs = await asSession(LOGIN, () =>
      rows<{ document_id: string; side: string; contact_name: string | null; currency_code: string; company_currency_code: string;
             amount_total: string; amount_paid: string; amount_residual: string; payment_state: string; booked: string | null }>(
        db,
        `select d.document_id, d.side, d.contact_name, d.currency_code, d.company_currency_code,
                d.amount_total::text, d.amount_paid::text, d.amount_residual::text, d.payment_state,
                (select sum(abs(l.balance)) / 2 from ekwo.reporting_entry_lines l where l.entry_id = d.entry_id)::text as booked
           from ekwo.reporting_documents d
          where d.company_id = $1 order by d.side desc`,
        [companyId],
      ),
    );
    expect(docs.map((d) => [d.side, d.contact_name, cents(d.amount_total), cents(d.amount_paid), cents(d.amount_residual), d.payment_state])).toEqual([
      ['sale', 'A customer', '1300.00', '500.00', '800.00', 'partially_paid'],
      ['purchase', 'A supplier', '400.00', '0.00', '400.00', 'not_paid'],
    ]);
    // Untaxed, in the company's currency: the entry it booked moves the same amount.
    for (const d of docs) {
      expect(d.currency_code).toBe(d.company_currency_code);
      expect(cents(d.booked)).toBe(cents(d.amount_total));
    }
  });

  it('leaves a draft document out', async () => {
    const seen = await asSession(LOGIN, async () => [
      ...(await rows(db, `select 1 from ekwo.reporting_documents where document_id = $1`, [draftDocumentId])),
      ...(await rows(db, `select 1 from ekwo.reporting_document_lines where document_id = $1`, [draftDocumentId])),
    ]);
    expect(seen).toEqual([]);
    const drafted = await one<{ state: string }>(db, `select state::text from documents where id = $1`, [draftDocumentId]);
    expect(drafted.state).toBe('draft');
  });

  it('gives each document its untaxed amount, line by line', async () => {
    const viewed = await asSession(LOGIN, () =>
      rows<{ document_id: string; lines: number; untaxed: string; documented: string }>(
        db,
        `select d.document_id, count(l.*)::int as lines, coalesce(sum(l.amount_untaxed), 0)::text as untaxed,
                d.amount_untaxed::text as documented
           from ekwo.reporting_documents d
           left join ekwo.reporting_document_lines l using (document_id)
          where d.company_id = $1
          group by d.document_id, d.amount_untaxed order by d.document_id`,
        [companyId],
      ),
    );
    expect(viewed.length).toBe(2);
    for (const d of viewed) {
      expect(d.lines).toBeGreaterThan(0);
      expect(cents(d.untaxed)).toBe(cents(d.documented));
    }
    // And no line of a document that view leaves out.
    const orphans = await asSession(LOGIN, () =>
      one<{ count: number }>(
        db,
        `select count(*)::int as count from ekwo.reporting_document_lines l
          where l.company_id = $1 and not exists (select 1 from ekwo.reporting_documents d where d.document_id = l.document_id)`,
        [companyId],
      ),
    );
    expect(orphans.count).toBe(0);
  });

  it('gives the sales account what trial_balance() credits it with, from the lines of the sales', async () => {
    const balance = await one<{ net: string }>(
      db,
      `select (credit - debit)::text as net from trial_balance($1, $2, $3) where account_code = $4`,
      [companyId, FROM, TO, sales],
    );
    const viewed = await asSession(LOGIN, () =>
      one<{ net: string }>(
        db,
        `select sum(case when l.document_type = 'sale_credit_note' then -l.amount_untaxed else l.amount_untaxed end)::text as net
           from ekwo.reporting_document_lines l
           join ekwo.reporting_accounts a using (account_id)
          where l.company_id = $1 and l.side = 'sale' and a.account_code = $2
            and coalesce(l.accounting_date, l.document_date) between $3 and $4`,
        [companyId, sales, FROM, TO],
      ),
    );
    expect(n(balance.net)).toBeGreaterThan(0);
    expect(cents(viewed.net)).toBe(cents(balance.net));
  });

  it('gives each line its product, quantity, price, contact and document', async () => {
    const lines = await asSession(LOGIN, () =>
      rows<{ document_id: string; side: string; line_name: string; product_code: string | null; product_name: string | null;
             quantity: string; unit_price: string; amount_untaxed: string; contact_name: string | null; tax_code: string | null }>(
        db,
        `select document_id, side, line_name, product_code, product_name, quantity::text, unit_price::text,
                amount_untaxed::text, contact_name, tax_code
           from ekwo.reporting_document_lines where company_id = $1 order by side desc, line_sequence`,
        [companyId],
      ),
    );
    expect(lines.map((l) => [l.side, l.line_name, l.product_code, l.product_name, n(l.quantity), cents(l.unit_price), cents(l.amount_untaxed), l.contact_name, l.tax_code])).toEqual([
      ['sale', 'Split sale', 'CONSULTING', 'Consulting', 1, '1000.00', '1000.00', 'A customer', null],
      ['sale', 'Half split sale', null, null, 1, '300.00', '300.00', 'A customer', null],
      ['purchase', 'Unsplit purchase', null, null, 1, '400.00', '400.00', 'A supplier', null],
    ]);
    expect(lines.filter((l) => l.side === 'sale').every((l) => l.document_id === saleId)).toBe(true);
  });

  it('gives aged_balance() on any day, receivable and payable: what is open on each line, by how late it is', async () => {
    const buckets = ['not_due', 'days_1_30', 'days_31_60', 'days_61_90', 'days_over_90', 'total'] as const;
    const figures = (r: Record<string, string | null>): (string | null)[] => [r.contact_name ?? null, r.account_code ?? null, ...buckets.map((b) => cents(r[b]))];
    let compared = 0;
    // Before the advance, between it and today's lateness, and long after.
    for (const at of ['2026-03-31', '2026-04-30', '2026-06-15', '2026-12-31']) {
      for (const [group, type, sign] of [
        ['receivable', 'asset_receivable', 1],
        ['payable', 'liability_payable', -1],
      ] as const) {
        const aged = await rows<Record<string, string | null>>(
          db,
          `select contact_name, account_code, ${buckets.map((b) => `${b}::text`).join(', ')}
             from aged_balance($1, $2, $3) order by contact_name, account_code`,
          [companyId, at, group],
        );
        const viewed = await asSession(LOGIN, () =>
          rows<Record<string, string | null>>(
            db,
            `select contact_name, account_code,
                    sum(open) filter (where late <= 0)::text as not_due,
                    sum(open) filter (where late between 1 and 30)::text as days_1_30,
                    sum(open) filter (where late between 31 and 60)::text as days_31_60,
                    sum(open) filter (where late between 61 and 90)::text as days_61_90,
                    sum(open) filter (where late > 90)::text as days_over_90,
                    sum(open)::text as total
               from (select contact_name, account_code, amount_open * $4::int as open, $2::date - due_date as late
                       from ekwo.reporting_entry_lines
                      where company_id = $1 and entry_date <= $2 and account_type = $3 and amount_open <> 0) o
              group by contact_name, account_code order by contact_name, account_code`,
            [companyId, at, type, sign],
          ),
        );
        expect(viewed.map(figures), `${group} on ${at}`).toEqual(aged.map(figures));
        compared += aged.length;
      }
    }
    expect(compared).toBeGreaterThan(0);
  });

  it('leaves open what no matching settled, signed like the balance, and says nothing of an account never matched', async () => {
    const open = await asSession(LOGIN, () =>
      rows<{ balance: string; amount_open: string }>(
        db,
        `select balance::text, amount_open::text from ekwo.reporting_entry_lines
          where company_id = $1 and account_type = 'asset_receivable' order by entry_date, balance`,
        [companyId],
      ),
    );
    // The invoice, 500 of it paid; that payment, matched whole; the advance.
    expect(open.map((r) => [cents(r.balance), cents(r.amount_open)])).toEqual([
      ['1300.00', '800.00'],
      ['-500.00', '0.00'],
      ['-120.00', '-120.00'],
    ]);
    const never = await asSession(LOGIN, () =>
      rows<{ amount_open: string | null; due_date: string | null }>(
        db,
        `select distinct amount_open::text, due_date::text from ekwo.reporting_entry_lines where company_id = $1 and account_code = $2`,
        [companyId, sales],
      ),
    );
    expect(never).toEqual([{ amount_open: null, due_date: null }]);
  });

  it('gives the bank lines still to reconcile that portfolio_lines() counts', async () => {
    const counted = await asUser(db, ownerId, () =>
      one<{ pending_bank_lines: number }>(
        db,
        `select pending_bank_lines::int from portfolio_lines($1::date, $2::date, $2::date, array[$3::uuid])`,
        [FROM, TO, companyId],
      ),
    );
    const viewed = await asSession(LOGIN, () =>
      one<{ pending: number }>(db, `select count(*)::int as pending from ekwo.reporting_bank_lines where company_id = $1 and state = 'pending'`, [companyId]),
    );
    expect(counted.pending_bank_lines).toBe(1);
    expect(viewed.pending).toBe(counted.pending_bank_lines);
  });

  it('gives each bank line its account, statement, state and the entry that settled it', async () => {
    const lines = await asSession(LOGIN, () =>
      rows<{ bank_line_id: string; bank_account_id: string; statement_name: string | null; amount: string; contact_name: string | null;
             state: string; entry_id: string | null; booked: string | null; account_known: boolean }>(
        db,
        `select b.bank_line_id, b.bank_account_id, b.statement_name, b.amount::text, b.contact_name, b.state, b.entry_id,
                (select sum(abs(l.balance)) / 2 from ekwo.reporting_entry_lines l where l.entry_id = b.entry_id)::text as booked,
                b.account_id is null or exists (select 1 from ekwo.reporting_accounts a where a.account_id = b.account_id) as account_known
           from ekwo.reporting_bank_lines b
          where b.company_id = $1 order by b.line_sequence`,
        [companyId],
      ),
    );
    expect(lines.map((l) => [l.statement_name, cents(l.amount), l.contact_name, l.state, l.entry_id !== null])).toEqual([
      ['March', '250.00', 'A customer', 'pending', false],
      ['March', '-15.00', null, 'reconciled', true],
      ['March', '40.00', null, 'ignored', false],
    ]);
    const settled = lines.find((l) => l.state === 'reconciled');
    expect(settled?.bank_line_id).toBe(settledBankLine);
    expect(cents(settled?.booked)).toBe('15.00');
    expect(lines.every((l) => l.bank_account_id === bankAccountId && l.account_known)).toBe(true);
    // Summed over the account, the movement its lines hold, each counted once.
    const held = await one<{ total: string }>(db, `select sum(amount)::text as total from bank_transactions where bank_account_id = $1`, [bankAccountId]);
    expect(cents(lines.reduce((sum, l) => sum + n(l.amount), 0))).toBe(cents(held.total));
  });

  it('gives the dimensions the rows join on, for the same company', async () => {
    const counts = await asSession(LOGIN, () =>
      one<{ accounts: number; years: number; axes: number; values: number; unjoined: number }>(
        db,
        `select (select count(*) from ekwo.reporting_accounts where company_id = $1)::int as accounts,
                (select count(*) from ekwo.reporting_fiscal_years where company_id = $1)::int as years,
                (select count(*) from ekwo.reporting_analytic_axes where company_id = $1)::int as axes,
                (select count(*) from ekwo.reporting_analytic_values where company_id = $1)::int as values,
                (select count(*) from ekwo.reporting_entry_lines l
                  where l.company_id = $1
                    and (not exists (select 1 from ekwo.reporting_accounts a where a.account_id = l.account_id)
                         or not exists (select 1 from ekwo.reporting_fiscal_years f where f.fiscal_year_id = l.fiscal_year_id)))::int as unjoined`,
        [companyId],
      ),
    );
    const accounts = await one<{ count: number }>(db, `select count(*)::int as count from accounts where company_id = $1`, [companyId]);
    expect(counts).toEqual({ accounts: accounts.count, years: 1, axes: 2, values: 2, unjoined: 0 });
  });
});

describe('the role a BI tool logs in under', () => {
  it('reads no table of the books', async () => {
    for (const table of ['ekwo.entries', 'ekwo.entry_lines', 'ekwo.accounts', 'ekwo.companies', 'ekwo.documents', 'ekwo.document_lines', 'ekwo.products', 'ekwo.bank_transactions', 'ekwo.api_keys', 'budgets.lines']) {
      const message = await asSession(LOGIN, () => expectError(db, `select 1 from ${table} limit 1`));
      expect(message, table).toMatch(/permission denied/);
    }
  });

  it('writes nothing, through a view or a function of the books', async () => {
    for (const statement of [
      `delete from ekwo.reporting_entry_lines`,
      `update ekwo.reporting_documents set amount_residual = 0`,
      `update ekwo.reporting_bank_lines set state = 'reconciled'`,
      `update ekwo.reporting_document_lines set quantity = 0`,
      `update ekwo.reporting_accounts set account_name = 'x'`,
      `insert into ekwo.reporting_fiscal_years (fiscal_year_name) values ('x')`,
      `select ekwo.post_document(gen_random_uuid())`,
      `select ekwo.create_api_key(gen_random_uuid(), 'x', '[]'::jsonb, null)`,
    ]) {
      // A view over several tables cannot be written at all; one over a single
      // table could be, and the role is refused by the grant.
      const message = await asSession(LOGIN, () => expectError(db, statement));
      expect(message, statement).toMatch(/permission denied|cannot (delete from|update|insert into) view/);
    }
  });

  it('sees only the company of the key issued for it', async () => {
    expect(await companiesSeen(LOGIN)).toEqual([companyId]);
    expect(await companiesSeen(OTHER_LOGIN)).toEqual([otherCompanyId]);
    expect(await companiesSeen(KEYLESS)).toEqual([]);
  });

  it('cannot pass for a person by writing request.jwt.claims itself', async () => {
    // The owner of the other company, whose id a member of it may know.
    expect(await companiesSeen(LOGIN, { claims: claimsOf(otherOwnerId) })).toEqual([companyId]);
    expect(await companiesSeen(KEYLESS, { claims: claimsOf(otherOwnerId) })).toEqual([]);
  });

  it('cannot present a key by writing ekwo.api_key itself', async () => {
    expect(await companiesSeen(LOGIN, { hash: unboundKeyHash })).toEqual([companyId]);
    expect(await companiesSeen(KEYLESS, { hash: unboundKeyHash })).toEqual([]);
  });

  it('answers nobody but a reporting login: a person or a presented key reads nothing through the views', async () => {
    // A person over the API is not granted the views at all…
    const refused = await asUser(db, ownerId, () => expectError(db, `select 1 from ekwo.reporting_entry_lines limit 1`));
    expect(refused).toMatch(/permission denied/);
    // …and even a session that may read them — here the installer's — reads
    // no row for being a person or for presenting a key.
    await db.exec(
      `select set_config('request.jwt.claims', '${claimsOf(ownerId)}', false);
       select set_config('ekwo.api_key', '${unboundKeyHash}', false);`,
    );
    try {
      for (const view of VIEWS) expect(await rows(db, `select 1 from ${view}`), view).toEqual([]);
    } finally {
      await db.exec(
        `select set_config('request.jwt.claims', '', false);
         select set_config('ekwo.api_key', '', false);`,
      );
    }
  });

  it('sees nothing once the key is withdrawn', async () => {
    await asUser(db, ownerId, () => db.query(`select revoke_api_key($1)`, [keyId]));
    const seen = await asSession(LOGIN, () => rows(db, `select 1 from ekwo.reporting_entry_lines`));
    expect(seen).toEqual([]);
  });
});

describe('a login given its companies by the keys issued for it', () => {
  const BOUND = 'reporting_views_bound_login';
  const OTHER = 'reporting_views_other_login';
  let thirdCompanyId: string;
  let thirdOwnerId: string;
  let boundKeyId: string;
  let boundSecret: string;
  let otherBoundKeyId: string;
  let thirdKeyHash: string;

  beforeAll(async () => {
    ({ companyId: thirdCompanyId, ownerId: thirdOwnerId } = await newCompany(db, {
      country: (await one<{ country: string }>(db, `select country from companies where id = $1`, [companyId])).country,
      name: 'Not bound',
    }));
    await db.exec(`create role ${BOUND} login in role ekwo_reporting;
                   create role ${OTHER} login in role ekwo_reporting;
                   grant ${BOUND} to ${OTHER};
                   grant ${LOGIN} to ${BOUND};`);
    ({ api_key_id: boundKeyId, secret: boundSecret } = await issue(companyId, ownerId, BOUND));
    ({ api_key_id: otherBoundKeyId } = await issue(otherCompanyId, otherOwnerId, BOUND));
    // A key of the third company, issued for nobody: the login never holds it.
    thirdKeyHash = await hashOf((await issue(thirdCompanyId, thirdOwnerId, null)).secret);
  }, 180_000);

  it('reads every company it holds a key of, and nothing else', async () => {
    expect(await companiesSeen(BOUND)).toEqual([companyId, otherCompanyId].sort());
  });

  it('reads the figures trial_balance() gives, company by company', async () => {
    for (const company of [companyId, otherCompanyId]) {
      const balance = await one<{ debit: string; credit: string }>(
        db,
        `select sum(debit)::text as debit, sum(credit)::text as credit from trial_balance($1, $2, $3)`,
        [company, FROM, TO],
      );
      const viewed = await asSession(BOUND, () =>
        one<{ debit: string; credit: string }>(
          db,
          `select sum(debit)::text as debit, sum(credit)::text as credit from ekwo.reporting_entry_lines
            where company_id = $1 and entry_date between $2 and $3`,
          [company, FROM, TO],
        ),
      );
      expect([cents(viewed.debit), cents(viewed.credit)]).toEqual([cents(balance.debit), cents(balance.credit)]);
      expect(n(viewed.debit)).toBeGreaterThan(0);
    }
  });

  it('reads empty views as a login no key was issued for', async () => {
    expect(await companiesSeen(OTHER)).toEqual([]);
  });

  it('is read by session_user: a set role neither gives nor takes away a company', async () => {
    // The bound login stepping into another role still reads its own keys…
    expect(await companiesSeen(BOUND, { then: `set role ${LOGIN};` })).toEqual([companyId, otherCompanyId].sort());
    // …and another login stepping into the bound one reads none of them.
    expect(await companiesSeen(OTHER, { then: `set role ${BOUND};` })).toEqual([]);
  });

  it('reads what it read before, whatever it writes into request.jwt.claims or ekwo.api_key', async () => {
    const own = [companyId, otherCompanyId].sort();
    // A member of a company none of its keys names, by the id members see.
    expect(await companiesSeen(BOUND, { claims: claimsOf(thirdOwnerId) })).toEqual(own);
    // Another company's key issued for nobody, by its hash.
    expect(await companiesSeen(BOUND, { hash: thirdKeyHash })).toEqual(own);
    expect(await companiesSeen(BOUND, { claims: claimsOf(thirdOwnerId), hash: thirdKeyHash })).toEqual(own);
  });

  it('is never presented: not through use_api_key(), and its hash gives another login nothing', async () => {
    expect(await expectError(db, `select use_api_key($1)`, [boundSecret])).toMatch(/^api_key_bound_to_login:/);
    const hash = await hashOf(boundSecret);
    expect(await companiesSeen(OTHER, { hash })).toEqual([]);
    expect(await companiesSeen(OTHER_LOGIN, { hash })).toEqual([otherCompanyId]);
  });

  it('is issued only for a reporting login, by someone who may issue the key', async () => {
    expect(await asUser(db, ownerId, () => expectError(db, `select * from create_api_key($1, 'x', '["entries.read"]'::jsonb, null, 'review', 'no_such_login')`, [companyId]))).toMatch(
      /^unknown_database_role:/,
    );
    // The installer's login, and an API role: neither reads as a BI login.
    for (const role of ['postgres', 'authenticated']) {
      expect(await asUser(db, ownerId, () => expectError(db, `select * from create_api_key($1, 'x', '["entries.read"]'::jsonb, null, 'review', $2)`, [companyId, role])), role).toMatch(
        /^database_role_not_reporting:/,
      );
    }
    // The checks of any key come first: who may not issue it may not bind it.
    expect(await asUser(db, otherOwnerId, () => expectError(db, `select * from create_api_key($1, 'x', '["entries.read"]'::jsonb, null, 'review', $2)`, [companyId, BOUND]))).toMatch(
      /^not_allowed:/,
    );
  });

  it('leaves last_used_at as it was, and its issuing on the audit trail', async () => {
    await companiesSeen(BOUND);
    const key = await one<{ last_used_at: string | null; database_role: string; audited: number }>(
      db,
      `select k.last_used_at::text, k.database_role::text,
              (select count(*) from audit_log a where a.table_name = 'api_keys' and a.record_id = k.id and a.operation = 'insert')::int as audited
         from api_keys k where k.id = $1`,
      [boundKeyId],
    );
    expect(key).toEqual({ last_used_at: null, database_role: BOUND, audited: 1 });
  });

  it('loses a company the moment its key is withdrawn, and the other when it expires', async () => {
    await asUser(db, ownerId, () => db.query(`select revoke_api_key($1)`, [boundKeyId]));
    expect(await companiesSeen(BOUND)).toEqual([otherCompanyId]);
    await db.query(
      `update api_keys set created_at = now() - interval '2 days', expires_at = now() - interval '1 second' where id = $1`,
      [otherBoundKeyId],
    );
    expect(await companiesSeen(BOUND)).toEqual([]);
  });
});
