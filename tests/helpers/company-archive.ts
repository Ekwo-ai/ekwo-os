/**
 * What the tests about a company leaving an installation share: the furniture
 * a company is given before it leaves, and the two ends of the journey.
 *
 * Two files use it — `tests/company_archive.test.ts`, which is the journey, and
 * `tests/company_archive_refusals.test.ts`, which is every archive that lies.
 * They are two files because each runs in a worker of its own: PGlite answers
 * on the thread that asked, a long file leaves the runner's own messages
 * waiting, and the continuous integration runner is a third of the speed of a
 * laptop.
 */

import type { PGlite } from '@electric-sql/pglite';
import type { Pack, PackGolden } from '../../packages/cli/src/index.js';
import { asUser, one, rows, withoutTrigger } from './db.js';
import { newCompany, newUser } from './factory.js';
import { replayScenario, type Replayed } from './golden-scenario.js';
import { allPacks, monthsOf } from './packs.js';

/** Lets the runner's timers and messages through between two long stretches of database work. */
export const breathe = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** The packs with a year of books and a form to file it on. */
export const filers = allPacks.filter((pack) => pack.report !== null && pack.golden !== null);

/** Written on everything the company that stays owns a name for. */
export const STAYS = 'ZZSTAYS';

export const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

export interface Manifest {
  format: string;
  format_version: number;
  socle_version: string;
  company: { id: string; name: string };
  packs: { country: string; version: string }[];
  modules: { code: string; version: string }[];
  tables: { name: string; file: string; rows: number; sha256: string; values_sha256: string }[];
  excluded: { name: string; reason: string }[];
  files: { transported: boolean; list: { storage_path: string; checksum: string | null }[] };
}

export interface Archive {
  manifest: Manifest;
  tables: Record<string, Record<string, unknown>[]>;
}

export interface Furnished {
  companyId: string;
  ownerId: string;
  replayed: Replayed;
  filingId: string;
  draftFilingId: string;
  period: { from: string; to: string };
  lockDate: string;
  closedYearId: string;
}

export const iso = (date: Date): string => date.toISOString().slice(0, 10);
export const day = (text: string): Date => new Date(`${text}T00:00:00Z`);

/**
 * The period of the pack's own cadence that books the most, among those that
 * end before the year does — so that there is a day left, after the lock, to
 * post the document that proves the numbering.
 */
export function filedPeriod(pack: Pack): { from: string; to: string } {
  const golden = pack.golden as PackGolden;
  const cadence = pack.report?.period_default ?? 'month';
  const span = monthsOf(cadence);
  const start = day(golden.fiscalYear.start);
  const counts = new Map<number, number>();
  for (const document of golden.documents) {
    const at = day(document.date);
    const months =
      (at.getUTCFullYear() - start.getUTCFullYear()) * 12 + (at.getUTCMonth() - start.getUTCMonth());
    if (months < 0) continue;
    const index = Math.floor(months / span);
    counts.set(index, (counts.get(index) ?? 0) + 1);
  }
  const ranked = [...counts.entries()].sort((x, y) => y[1] - x[1] || x[0] - y[0]);
  const bounds = (index: number): { from: string; to: string } => {
    const from = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + index * span, 1));
    const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + span, 0));
    return { from: iso(from), to: iso(to) };
  };
  const early = ranked.find(([index]) => bounds(index).to < golden.fiscalYear.end);
  return bounds((early ?? ranked[0] ?? [0])[0]);
}

/**
 * A year of books and everything around it: a bank and a statement, a product,
 * an analytic split, a learned counterparty, a budget, pieces, a declaration
 * that went with its proof, a draft of the next one, a closed year and a lock.
 */
export async function furnish(db: PGlite, pack: Pack, name: string, tag: string): Promise<Furnished> {
  await breathe();
  const golden = pack.golden as PackGolden;
  const ownerId = await newUser(db);
  // country-literal: every filing pack of the checkout is walked, each on its
  // own companies, and the country is the pack's own.
  const { companyId } = await newCompany(db, {
    country: pack.manifest.country,
    name,
    ownerId,
    chart: golden.chart,
    language: golden.language,
    fiscalYear: golden.fiscalYear,
  });
  const replayed = await replayScenario(db, companyId, golden);
  await db.query(`update contacts set notes = $2 where company_id = $1`, [companyId, tag]);
  // A certificate a buyer handed over, on the first party of the scenario:
  // the scenarios of most packs sell under no tax that asks for one.
  await db.query(
    `insert into contact_tax_certificates (company_id, contact_id, reference, valid_from, note)
     values ($1, $2, 'EXAMPLE-0001', $3::date, $4)`,
    [companyId, replayed.contacts.get(golden.contacts[0]!.ref), golden.fiscalYear.start, tag],
  );

  // The rate the company would close another currency at on the last day of
  // its year, which travels with it.
  await db.query(
    `insert into currency_rates (company_id, currency_code, rate_date, rate, source)
     select c.id, (select k.code from currencies k where k.code <> c.currency_code order by k.code limit 1),
            $2::date, 1.25, $3
       from companies c where c.id = $1`,
    [companyId, golden.fiscalYear.end, tag],
  );

  // The bank, a statement and two lines of it.
  const journal = await one<{ id: string; default_account_id: string | null }>(
    db,
    `select id, default_account_id from journals
      where company_id = $1 and journal_type = 'bank' order by code limit 1`,
    [companyId],
  );
  const bank = await one<{ id: string }>(
    db,
    `insert into bank_accounts (company_id, name, iban, account_id, journal_id)
     values ($1, $2, 'XX00 0000 0000 0000', $3, $4) returning id`,
    [companyId, `Current account ${tag}`, journal.default_account_id, journal.id],
  );
  await db.query(`update companies set default_bank_account_id = $2 where id = $1`, [companyId, bank.id]);
  const statement = await one<{ id: string }>(
    db,
    `insert into bank_statements (company_id, bank_account_id, name, statement_date,
                                  balance_start, balance_end_declared)
     values ($1, $2, $3, $4::date, 0, 150.25) returning id`,
    [companyId, bank.id, `Statement ${tag}`, golden.fiscalYear.end],
  );
  await db.query(
    `insert into bank_transactions (company_id, statement_id, bank_account_id, sequence,
                                    transaction_date, amount, description, raw)
     values ($1, $2, $3, 1, $4::date, 200.50, $5, '{"fee": 1.50}'::jsonb),
            ($1, $2, $3, 2, $4::date, -50.25, $5, null)`,
    [companyId, statement.id, bank.id, golden.fiscalYear.end, `Line ${tag}`],
  );
  // A second statement that overlaps the first: it lists the second line
  // instead of storing it again, and proves its closing balance over the list.
  const overlap = await one<{ id: string }>(
    db,
    `insert into bank_statements (company_id, bank_account_id, name, statement_date,
                                  balance_start, balance_end_declared)
     values ($1, $2, $3, $4::date, 200.50, 150.25) returning id`,
    [companyId, bank.id, `Overlap ${tag}`, golden.fiscalYear.end],
  );
  await db.query(
    `insert into bank_statement_lines (company_id, statement_id, transaction_id, position)
     select $1, $2, t.id, 1 from bank_transactions t
      where t.company_id = $1 and t.statement_id = $3 and t.sequence = 2`,
    [companyId, overlap.id, statement.id],
  );

  // A product, an analytic split, a learned counterparty, settings of its own.
  await db.query(
    `insert into products (company_id, code, name, sale_price) values ($1, 'P-1', $2, 12.345678)`,
    [companyId, `Product ${tag}`],
  );
  const axis = await one<{ id: string }>(
    db,
    `insert into analytic_axes (company_id, code, name) values ($1, 'AX', $2) returning id`,
    [companyId, `Axis ${tag}`],
  );
  const value = await one<{ id: string }>(
    db,
    `insert into analytic_values (company_id, axis_id, code, name) values ($1, $2, 'V1', $3) returning id`,
    [companyId, axis.id, `Value ${tag}`],
  );
  // A split goes on a line of the income statement, and nowhere else.
  await db.query(
    `insert into entry_line_analytics (company_id, entry_line_id, analytic_value_id, percentage)
     select $1, l.id, $2, 100
       from entry_lines l join accounts a on a.id = l.account_id
      where l.company_id = $1 and a.internal_group in ('income', 'expense')
      order by l.created_at, l.id limit 1`,
    [companyId, value.id],
  );
  // And on the line of a document it was keyed on. The documents of the
  // golden year are posted, and a posted document's split is frozen: the
  // guard is switched off for this one row, because that the row travels is
  // the subject, not how it was keyed.
  await withoutTrigger(db, 'document_line_analytics', 'document_line_analytics_guard', () =>
    db.query(
      `insert into document_line_analytics (company_id, document_line_id, analytic_value_id, percentage)
       select $1, l.id, $2, 100
         from document_lines l join accounts a on a.id = l.account_id
        where l.company_id = $1 and a.internal_group in ('income', 'expense')
        order by l.created_at, l.id limit 1`,
      [companyId, value.id],
    ),
  );
  await db.query(
    `insert into contact_patterns (company_id, contact_id, kind, value, source)
     select $1, c.id, 'name_variation', $2, 'declared'
       from contacts c where c.company_id = $1 order by c.name limit 1`,
    [companyId, `Variation ${tag}`],
  );
  // A contact taken over twice, merged into the first: the record of the merge
  // travels, and the retired contact with it.
  const kept = await one<{ id: string }>(
    db,
    `select id from contacts where company_id = $1 order by name limit 1`,
    [companyId],
  );
  const twin = await one<{ id: string }>(
    db,
    `insert into contacts (company_id, name, notes) values ($1, $2, $3) returning id`,
    [companyId, `Twin ${tag}`, tag],
  );
  await asUser(db, ownerId, async () => {
    await db.query(`select merge_contacts($1, $2)`, [kept.id, twin.id]);
  });
  await db.query(`insert into matching_settings (company_id, date_window_days) values ($1, 9)`, [companyId]);

  // A module with rows of its own.
  await asUser(db, ownerId, async () => {
    await db.query(`select enable_module($1, 'budgets')`, [companyId]);
  });
  const budget = await one<{ id: string }>(
    db,
    `insert into budgets.budgets (company_id, fiscal_year_id, code, name)
     values ($1, (select id from fiscal_years where company_id = $1 limit 1), 'B1', $2) returning id`,
    [companyId, `Budget ${tag}`],
  );
  await db.query(
    `insert into budgets.lines (budget_id, company_id, account_id, period_start, period_end, amount)
     select $1, $2, l.account_id, $3::date, $4::date, 1234.56
       from entry_lines l where l.company_id = $2 order by l.created_at, l.id limit 1`,
    [budget.id, companyId, golden.fiscalYear.start, golden.fiscalYear.end],
  );

  // A second module: a fixed asset on the register with the first line of its
  // schedule. Written by hand — what a country says about depreciation is not
  // the subject, that the rows travel is.
  await asUser(db, ownerId, async () => {
    await db.query(`select enable_module($1, 'assets')`, [companyId]);
  });
  const asset = await one<{ id: string }>(
    db,
    `insert into fixed_assets.fixed_assets (company_id, code, name, acquisition_date, cost, method, duration_months,
                                asset_account_id, depreciation_account_id, expense_account_id)
     select $1, 'A-1', $2, $3::date, 6000, 'straight_line', 60, x.ids[1], x.ids[2], x.ids[3]
       from (select array_agg(id order by code) as ids from accounts where company_id = $1) x
     returning id`,
    [companyId, `Asset ${tag}`, golden.fiscalYear.start],
  );
  await db.query(
    `insert into fixed_assets.depreciation_lines (asset_id, company_id, sequence, period_start, period_end,
                                            amount, accumulated, net_book_value)
     values ($1, $2, 1, $3::date, $4::date, 1200, 1200, 4800)`,
    [asset.id, companyId, golden.fiscalYear.start, golden.fiscalYear.end],
  );

  // A third module: what a company declared for its corporate income tax, a
  // computation that was called final and the loss it used. Written by hand,
  // with the guard that holds a declaration to the codes of its country pack
  // switched off for the length of it — which rules a country carries is not
  // the subject, that the rows travel is.
  await asUser(db, ownerId, async () => {
    await db.query(`select enable_module($1, 'tax')`, [companyId]);
  });
  for (const [table, trigger, columns, values] of [
    ['tax.company_parameters', 'tax_company_parameters_guard', 'code, value_boolean', `'declared-${tag}', true`],
    ['tax.adjustments', 'tax_adjustments_guard', 'rule_code, amount', `'rule-${tag}', 321.09`],
    ['tax.credits', 'tax_credits_guard', 'credit_code, amount', `'credit-${tag}', 12.34`],
  ] as const) {
    await withoutTrigger(db, table, trigger, () =>
      db.query(
        `insert into ${table} (company_id, fiscal_year_id, ${columns})
         select $1, f.id, ${values} from fiscal_years f where f.company_id = $1 order by f.start_date limit 1`,
        [companyId],
      ),
    );
  }
  const computation = await one<{ id: string }>(
    db,
    `insert into tax.computations (company_id, fiscal_year_id, version, status, computed_at, tax_code,
                                   currency_code, accounting_result, taxable_base, tax, finalised_at)
     select c.id, f.id, 1, 'final', f.end_date, $2, c.currency_code, 5000, 4000, 1000, now()
       from companies c join fiscal_years f on f.company_id = c.id
      where c.id = $1 order by f.start_date limit 1
     returning id`,
    [companyId, `TAX-${tag}`],
  );
  await db.query(
    `insert into tax.computation_lines (computation_id, company_id, sequence, kind, code, base, rate, amount)
     values ($1, $2, 1, 'tax_due', $3, 4000, 25, 1000)`,
    [computation.id, companyId, `TAX-${tag}`],
  );
  const loss = await one<{ id: string }>(
    db,
    `insert into tax.losses (company_id, origin_period_end, amount)
     values ($1, ($2::date - 1), 1000) returning id`,
    [companyId, golden.fiscalYear.start],
  );
  await db.query(
    `insert into tax.loss_uses (company_id, loss_id, computation_id, amount) values ($1, $2, $3, 1000)`,
    [companyId, loss.id, computation.id],
  );
  await db.query(
    `insert into tax.prepayments (company_id, fiscal_year_id, paid_on, amount)
     select $1, f.id, f.start_date, 250 from fiscal_years f where f.company_id = $1 order by f.start_date limit 1`,
    [companyId],
  );

  // A fourth module: the electronic invoice of a posted sale and its one
  // sending, delivered. Written by hand — which profile a pack declares is not
  // the subject, that the file, the sending and the words that came back
  // travel is. The checksum is the file's own, as the module's guard demands.
  await asUser(db, ownerId, async () => {
    await db.query(`select enable_module($1, 'einvoicing')`, [companyId]);
  });
  const issue = await one<{ id: string; document_id: string }>(
    db,
    `insert into einvoicing.issues (company_id, document_id, sequence, profile, brick, filename, media_type,
                                    content, byte_size, checksum, violations, sendable)
     select $1, d.id, 1, 'some-profile', 'some-brick', 'invoice.xml', 'application/xml',
            $2, octet_length($2), encode(sha256(convert_to($2, 'UTF8')), 'hex'), '[]'::jsonb, true
       from documents d where d.company_id = $1 and d.state = 'posted' order by d.document_date, d.id limit 1
     returning id, document_id`,
    [companyId, `<Invoice>${tag}</Invoice>`],
  );
  const transmission = await one<{ id: string }>(
    db,
    `insert into einvoicing.transmissions (company_id, document_id, issue_id, sequence, channel, reference, state, message)
     values ($1, $2, $3, 1, 'self', $4, 'delivered', 'received') returning id`,
    [companyId, issue.document_id, issue.id, `outbox/invoice-${tag}.xml`],
  );
  await db.query(
    `insert into einvoicing.transmission_events (company_id, transmission_id, sequence, state, reference, message)
     values ($1, $2, 1, 'delivered', $3, 'received')`,
    [companyId, transmission.id, `outbox/invoice-${tag}.xml`],
  );

  // And the chained record of that sale, with one event of the system that
  // keeps the chain: the first record of its chain, its file an issue of its
  // own artefact. By hand too — which regime a pack declares is not the
  // subject; that a chain travels with its hashes as they were is.
  const record = await one<{ id: string }>(
    db,
    `insert into einvoicing.issues (company_id, document_id, artefact, sequence, profile, brick, filename, media_type,
                                    content, byte_size, checksum, violations, sendable)
     values ($1, $2, 'fiscal_record', 1, 'some-format', 'some-brick', 'record.xml', 'application/xml',
             $3, octet_length($3), encode(sha256(convert_to($3, 'UTF8')), 'hex'), '[]'::jsonb, true)
     returning id`,
    [companyId, issue.document_id, `<Record>${tag}</Record>`],
  );
  await db.query(
    `insert into einvoicing.fiscal_chain (company_id, system_id, seq, document_id, kind, format, issuer_tax_id, number,
                                          issued_on, record, hash_input, hash_algorithm, hash_encoding, hash,
                                          previous_hash, is_first, generated_at, generated_instant, mode, issue_id)
     select $1, 'system:1', 1, d.id, 'alta', 'some-format', 'TAX-1', coalesce(d.number, 'N-1'), d.document_date,
            jsonb_build_object('number', $3::text), 'number=' || $3::text, 'SHA-256', 'hex-lower',
            encode(sha256(convert_to('number=' || $3::text, 'UTF8')), 'hex'), null, true,
            '2026-01-05T10:00:00+01:00', '2026-01-05T10:00:00+01:00'::timestamptz, 'none', $4
       from documents d where d.id = $2`,
    [companyId, issue.document_id, tag, record.id],
  );
  await db.query(
    `insert into einvoicing.fiscal_events (company_id, system_id, seq, kind, detail) values ($1, 'system:1', 1, 'summary', '{"records": 1}')`,
    [companyId],
  );
  // And the same document as a clearance regime would have seen it: submitted, validated.
  await db.query(
    `insert into einvoicing.clearances (company_id, document_id, attempt, format, state, issue_id, reference, submitted_at,
                                        identifier, validated_at, verification_url)
     values ($1, $2, 1, 'some-format', 'validated', $3, 'SUB-1', '2026-01-05T10:00:00+01:00',
             $4, '2026-01-05T10:01:00+01:00', 'https://verify.invalid/' || $4)`,
    [companyId, issue.document_id, issue.id, `UIN-${tag}`],
  );

  // A fifth module: the relationship with a contact of the books — a card, a
  // segment under a parent, a deal at a stage of a pipeline, and an activity
  // about it. Written by hand: what travels is the subject.
  await asUser(db, ownerId, async () => {
    await db.query(`select enable_module($1, 'crm')`, [companyId]);
  });
  const party = await one<{ id: string }>(
    db,
    `select id from contacts where company_id = $1 and merged_into is null order by name, id limit 1`,
    [companyId],
  );
  await db.query(`insert into crm.cards (company_id, contact_id, status, tags) values ($1, $2, 'client', '{archive}')`, [
    companyId,
    party.id,
  ]);
  const parentSegment = await one<{ id: string }>(
    db,
    `insert into crm.segments (company_id, kind, name, slug) values ($1, 'taxonomy', 'Industry', 'industry') returning id`,
    [companyId],
  );
  const segment = await one<{ id: string }>(
    db,
    `insert into crm.segments (company_id, parent_id, kind, name, slug)
     values ($1, $2, 'segment', $3, 'retail') returning id`,
    [companyId, parentSegment.id, `Retail ${tag}`],
  );
  await db.query(`insert into crm.segment_members (company_id, segment_id, contact_id) values ($1, $2, $3)`, [
    companyId,
    segment.id,
    party.id,
  ]);
  const pipeline = await one<{ id: string }>(
    db,
    `insert into crm.pipelines (company_id, name, slug) values ($1, 'Sales', 'sales') returning id`,
    [companyId],
  );
  const stage = await one<{ id: string }>(
    db,
    `insert into crm.stages (company_id, pipeline_id, name, position, outcome) values ($1, $2, 'Won', 1, 'won') returning id`,
    [companyId, pipeline.id],
  );
  const deal = await one<{ id: string }>(
    db,
    `insert into crm.deals (company_id, pipeline_id, stage_id, contact_id, title, amount, currency_code, closed_at, closed_outcome)
     select $1, $2, $3, $4, $5, 1000, c.currency_code, now(), 'won' from companies c where c.id = $1 returning id`,
    [companyId, pipeline.id, stage.id, party.id, `Deal ${tag}`],
  );
  await db.query(
    `insert into crm.activities (company_id, contact_id, deal_id, kind, subject, source, source_ref)
     values ($1, $2, $3, 'note', 'Signed', 'archive-test', $4)`,
    [companyId, party.id, deal.id, `note-${tag}`],
  );
  // The quote the deal carries, accepted: the link travels with the deal and
  // the document, and the answer with the document.
  const quote = await one<{ id: string }>(
    db,
    `insert into documents (company_id, doc_type, contact_id, document_date, accepted_at, accepted_by)
     values ($1, 'sale_quote', $2, '2026-03-01', '2026-03-05', 'The buyer') returning id`,
    [companyId, party.id],
  );
  await db.query(`insert into crm.deal_documents (company_id, deal_id, document_id) values ($1, $2, $3)`, [
    companyId,
    deal.id,
    quote.id,
  ]);
  // A generic e-mail domain the company added for itself travels with it.
  await db.query(
    `insert into crm.generic_email_domains (company_id, domain, kind) values ($1, $2, 'provider')`,
    [companyId, `coworking-${tag}.example`.toLowerCase().replace(/[^a-z0-9.-]/g, '-')],
  );
  // A sales team, its conversation and one agent of it travel with the company.
  const team = await one<{ id: string }>(
    db,
    `insert into crm.teams (company_id, slug, name, channel_kind, channel_ref)
     values ($1, 'sales-desk', $2, 'chat', $3) returning id`,
    [companyId, `Sales desk ${tag}`, `group-${tag}`],
  );
  await db.query(`insert into crm.team_members (company_id, team_id, handle, is_agent) values ($1, $2, 'prospect-agent', true)`, [
    companyId,
    team.id,
  ]);

  // A sixth module: what the company agreed with the same party — a template,
  // a contract made from it, a schedule, an amendment, and the document one
  // period issued. Written by hand: what issue_due() writes is
  // `contracts.test.ts`, that every row of it travels is this.
  await asUser(db, ownerId, async () => {
    await db.query(`select enable_module($1, 'contracts')`, [companyId]);
  });
  const template = await one<{ id: string }>(
    db,
    `insert into contracts.templates (company_id, name, category, format, html, variables)
     values ($1, $2, 'services', 'html', '<p>{{buyer}}</p>', '[{"key": "buyer", "label": "Buyer", "required": true}]')
     returning id`,
    [companyId, `Template ${tag}`],
  );
  const contract = await one<{ id: string }>(
    db,
    `insert into contracts.contracts (company_id, contact_id, number, name, kind, direction, state, starts_on,
                                      template_id, currency_code)
     select $1, $2, $3, 'Support', 'service', 'sale', 'active', $4::date, $5, c.currency_code
       from companies c where c.id = $1 returning id`,
    [companyId, party.id, `CTR-${tag}`, golden.fiscalYear.start, template.id],
  );
  const schedule = await one<{ id: string }>(
    db,
    `insert into contracts.schedules (company_id, contract_id, name, unit_price, frequency, next_on)
     values ($1, $2, 'Support', 100, 'monthly', $3::date) returning id`,
    [companyId, contract.id, golden.fiscalYear.start],
  );
  await db.query(
    `insert into contracts.amendments (company_id, contract_id, number, kind, summary, effective_on)
     values ($1, $2, 1, 'version', 'As signed', $3::date)`,
    [companyId, contract.id, golden.fiscalYear.start],
  );
  await db.query(
    `insert into contracts.issues (company_id, contract_id, schedule_id, document_id, period_start, period_end)
     values ($1, $2, $3, $4, $5::date, $5::date)`,
    [companyId, contract.id, schedule.id, [...replayed.documents.values()][0], golden.fiscalYear.start],
  );
  // A seventh module: a group the company consolidates. Its members name
  // other companies of the installation and stay behind; the group travels.
  await asUser(db, ownerId, async () => {
    await db.query(`select enable_module($1, 'consolidation')`, [companyId]);
  });
  await db.query(`insert into consolidation.groups (company_id, code, name, currency_code)
                  select $1, 'main', $2, c.currency_code from companies c where c.id = $1`, [companyId, `Group ${tag}`]);
  // And a rate it translates another currency at, which travels with it.
  await db.query(
    `insert into consolidation.rates (group_id, company_id, currency_code, period_from, period_to, closing_rate, average_rate)
     select g.id, g.company_id, (select k.code from currencies k where k.code <> g.currency_code order by k.code limit 1),
            $2::date, $3::date, 1.25, 1.2
       from consolidation.groups g where g.company_id = $1`,
    [companyId, golden.fiscalYear.start, golden.fiscalYear.end],
  );

  // A piece on a document.
  const someDocument = [...replayed.documents.values()][0] as string;
  await db.query(
    `insert into attachments (company_id, entity_type, entity_id, file_name, mime_type, byte_size,
                              storage_path, checksum, uploaded_by)
     values ($1, 'document', $2, $3, 'application/pdf', 48213, $4, $5, $6)`,
    [companyId, someDocument, `invoice-${tag}.pdf`, `${companyId}/documents/${someDocument}.pdf`,
     'sha256:0f343b0931126a20f133d67c2b018a3b', ownerId],
  );

  // A document that went back to draft, as unpost_document() records it.
  // Written by hand: which country allows it is not the subject, that the
  // record of an entry that no longer exists travels is.
  await db.query(
    `insert into document_unpostings (company_id, document_id, doc_type, entry_id, entry_number,
                                      journal_id, entry_date, number_returned, unposted_by)
     select $1, d.id, d.doc_type, gen_random_uuid(), $3, e.journal_id, e.entry_date, true, $4
       from documents d join entries e on e.id = d.entry_id where d.id = $2`,
    [companyId, someDocument, `UNPOSTED-${tag}`, ownerId],
  );

  // The record of books taken over from another system, as import_books()
  // writes it. Written by hand: what an import posts is `import_books.test.ts`,
  // that its record travels is this.
  await db.query(
    `insert into book_imports (company_id, source, checksum, file_names, entry_count, line_count, created_by)
     values ($1, 'fec', 'sha256:' || encode(sha256(convert_to($2, 'UTF8')), 'hex'), array[$2], 0, 0, $3)`,
    [companyId, `books-${tag}.txt`, ownerId],
  );

  // A line somebody decided to leave without a contact, as
  // leave_line_unnamed() records it. Written by hand: which lines may be left
  // is `line_unnamed.test.ts`, that the decision travels is this.
  await db.query(
    `insert into lines_left_unnamed (line_id, company_id, reason, created_by)
     select l.id, $1, $2, $3 from entry_lines l where l.company_id = $1 order by l.created_at, l.id limit 1`,
    [companyId, `Left unnamed ${tag}`, ownerId],
  );

  // A gesture several matchings were made in, as reconcile_batch() records
  // it, named on a matching of the journey. Written by hand: what a batch
  // matches is `sure_pairs.test.ts`, that it travels is this.
  await db.query(
    `with batch as (
       insert into reconciliation_batches (company_id, pair_count, amount, created_by)
       values ($1, 1, 1, $2) returning id
     )
     update reconciliations r set batch_id = (select id from batch)
      where r.id = (select x.id from reconciliations x where x.company_id = $1 order by x.created_at, x.id limit 1)`,
    [companyId, ownerId],
  );

  // A declaration that went, with its proof, and the draft of the next one.
  const period = filedPeriod(pack);
  const filing = await one<{ id: string }>(db, `select id from prepare_filing($1, $2::date, $3::date)`, [
    companyId, period.from, period.to,
  ]);
  await asUser(db, ownerId, async () => {
    await db.query(`select file_filing($1, $2)`, [filing.id, `REF-${tag}`]);
  });
  const attach = async (file: string): Promise<string> =>
    (
      await one<{ id: string }>(
        db,
        `insert into attachments (company_id, entity_type, entity_id, file_name, storage_path, byte_size, checksum)
         values ($1, 'tax_filing', $2, $3, $4, 2048, 'sha256:aa11') returning id`,
        [companyId, filing.id, `${file}-${tag}`, `${companyId}/filings/${filing.id}/${file}`],
      )
    ).id;
  await db.query(
    `update tax_filing_deposits set sent_file_id = $2, acknowledgement_id = $3 where filing_id = $1`,
    [filing.id, await attach('declaration.xml'), await attach('acknowledgement.pdf')],
  );
  await db.query(`select record_filing_outcome($1, 'accepted', null, $2)`, [filing.id, `Accepted ${tag}`]);
  // The hash of the file that went, committed to a public ledger. The proof
  // bytes are opaque here; what travels is that they are the same bytes.
  await asUser(db, ownerId, async () => {
    await db.query(
      `select record_filing_proof('tax_filing', $1, encode(sha256(convert_to($2, 'UTF8')), 'hex'),
                                  'opentimestamps', encode(convert_to($2, 'UTF8'), 'base64'))`,
      [filing.id, `declaration.xml-${tag}`],
    );
  });

  const next = day(period.to);
  next.setUTCDate(next.getUTCDate() + 1);
  const nextTo = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0));
  const draft = await one<{ id: string }>(db, `select id from prepare_filing($1, $2::date, $3::date)`, [
    companyId, iso(next), iso(nextTo),
  ]);

  // The year before, closed. Empty, which is enough to be a closed year: what
  // has to survive the journey is that nobody books in it.
  const before = day(golden.fiscalYear.start);
  const previousEnd = new Date(before.getTime() - 86_400_000);
  const previousStart = new Date(Date.UTC(before.getUTCFullYear() - 1, before.getUTCMonth(), before.getUTCDate()));
  const previous = await one<{ id: string }>(
    db,
    `insert into fiscal_years (company_id, name, start_date, end_date)
     values ($1, 'The year before', $2::date, $3::date) returning id`,
    [companyId, iso(previousStart), iso(previousEnd)],
  );
  await db.query(`select close_fiscal_year($1)`, [previous.id]);

  // The locks, last — the order the work has.
  const lock = period.to < golden.fiscalYear.end ? period.to : iso(new Date(day(period.to).getTime() - 86_400_000));
  await db.query(`update companies set lock_date = $2::date, tax_lock_date = $2::date where id = $1`, [
    companyId, lock,
  ]);

  return {
    companyId, ownerId, replayed, filingId: filing.id, draftFilingId: draft.id,
    period, lockDate: lock, closedYearId: previous.id,
  };
}

export async function exportAs(db: PGlite, userId: string, companyId: string, role = 'authenticated'): Promise<string> {
  await breathe();
  return asUser(
    db,
    userId,
    async () => (await one<{ archive: string }>(db, `select export_company($1)::text as archive`, [companyId])).archive,
    role,
  );
}

export async function importAs(db: PGlite, userId: string, archive: string, owner?: string): Promise<Record<string, unknown>> {
  await breathe();
  return asUser(db, userId, async () =>
    (await one<{ result: Record<string, unknown> }>(db, `select import_company($1::jsonb, $2) as result`, [
      archive, owner ?? null,
    ])).result,
  );
}

/** The figures a company is judged on, as text, so a cent is a cent. */
export async function figures(db: PGlite, reader: string, f: Furnished, golden: PackGolden): Promise<Record<string, unknown>> {
  await breathe();
  return asUser(db, reader, async () => ({
    trialBalance: await rows(
      db,
      `select to_jsonb(t)::text as row from trial_balance($1, $2::date, $3::date) t`,
      [f.companyId, golden.fiscalYear.start, golden.fiscalYear.end],
    ),
    generalLedger: await rows(
      db,
      `select to_jsonb(g)::text as row from general_ledger($1, $2::date, $3::date, null) g`,
      [f.companyId, golden.fiscalYear.start, golden.fiscalYear.end],
    ),
    taxReturn: await rows(
      db,
      `select box, kind, amount::text from vat_return($1, $2::date, $3::date) order by box, kind`,
      [f.companyId, f.period.from, f.period.to],
    ),
    drift: await rows(db, `select to_jsonb(d)::text as row from filing_drift($1) d`, [f.filingId]),
    agedReceivable: await rows(
      db,
      `select to_jsonb(x)::text as row from aged_balance($1, $2::date, 'receivable') x`,
      [f.companyId, golden.fiscalYear.end],
    ),
    agedPayable: await rows(
      db,
      `select to_jsonb(x)::text as row from aged_balance($1, $2::date, 'payable') x`,
      [f.companyId, golden.fiscalYear.end],
    ),
  }));
}

/** The manifest line of a table, recomputed by the database that will read it. */
export async function reseal(db: PGlite, archive: Archive, table: string): Promise<void> {
  // Both checksums, because the manifest carries both and `import_company()`
  // reads the one over the values. A test that tampered with a table and
  // resealed only its bytes would be stopped by the checksum it forgot,
  // never reaching the guard it is about.
  const sealed = await one<{ rows: number; sha256: string; values_sha256: string }>(
    db,
    `select count(*)::int as rows,
            encode(sha256(convert_to(coalesce(string_agg(x.r::text || E'\\n', '' order by x.n), ''), 'UTF8')), 'hex') as sha256,
            encode(sha256(convert_to(coalesce(string_agg(canonical_json(x.r)::text || E'\\n', '' order by x.n), ''), 'UTF8')), 'hex') as values_sha256
       from jsonb_array_elements($1::jsonb) with ordinality as x(r, n)`,
    [JSON.stringify(archive.tables[table] ?? [])],
  );
  let line = archive.manifest.tables.find((t) => t.name === table);
  if (line === undefined) {
    line = { name: table, file: `data/${table}.jsonl`, rows: 0, sha256: '', values_sha256: '' };
    archive.manifest.tables.push(line);
  }
  line.rows = sealed.rows;
  line.sha256 = sealed.sha256;
  line.values_sha256 = sealed.values_sha256;
}
