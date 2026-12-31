/**
 * A reference that already crosses companies stops the migration before it
 * changes anything (decision 0065).
 *
 * `20261007113412` turns every reference by id alone between two tables that
 * hold a company's rows into a composite key with the company, and validates
 * it over every row. An installation whose rows were written before may hold
 * one that names a row of another company: the migration has to say so, by
 * table, column and count, with no value of the rows in its words — and
 * leave the database as it found it. These books are written by the schema as
 * it was, the reference is planted there, and the migration is run on them.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, one, readMigration, repoRoot } from './helpers/db.js';
import { newCompany, newContact } from './helpers/factory.js';

const MIGRATION = '20261007113412_a_tenant_measures_nothing_of_another.sql';
const LATER = [
  '20261007160000_a_person_joins_a_company_of_their_own_accord.sql',
  // Replaces the guard of a posted line with the body of MIGRATION, which
  // calls a function MIGRATION defines.
  '20261018180416_a_line_that_names_nobody_is_named_once.sql',
  // Both make their new references composite with scope_references_to_company(),
  // which MIGRATION defines.
  '20261018210000_several_lines_settle_together_and_a_difference_is_booked.sql',
  '20261018210500_a_line_is_left_unnamed_and_a_crowded_name_is_doubted.sql',
  // Reads open_items() as 20261018180416 left it, and makes its references
  // composite with scope_references_to_company().
  '20261018230000_sure_pairs_are_matched_in_one_gesture.sql',
  // Replaces the guards of a posted line and of an issued document with the
  // bodies of MIGRATION, and its record names contacts by composite keys.
  '20261019090000_two_contacts_of_one_company_are_merged.sql',
  // Replaces merge_contacts(), which answers a row of contact_merges, and
  // contact_candidates(), which the migration before it defined.
  '20261019104812_the_contacts_that_are_probably_one_party.sql',
  // Redefines merge_contacts(), which returns the record 20261019090000
  // creates.
  '20261019130000_an_analytic_value_is_entered_on_the_line.sql',
  // Replaces post_document() as 20261019130000 left it, which asks the
  // analytic axes that migration defines.
  '20261020072000_a_tax_computed_inside_its_own_base.sql',
  // Republishes entries_guard_posted() as this migration left it, which asks
  // assert_writes_into_known_company().
  '20261020160000_a_company_numbers_its_documents_its_own_way.sql',
  // Makes the reference of a payment on account to its entry composite with
  // scope_references_to_company(), which MIGRATION defines.
  '20261022110100_the_return_reads_the_vat_scheme.sql',
  // Replaces document_tax_summary as 20261020072000 left it, which reads the
  // column base_includes_tax that migration adds.
  '20261120100000_a_document_keeps_the_tax_its_source_states.sql',
  // Names contacts by a composite key, and attaches the guard of a merged
  // contact with refuse_merged_contacts_in(), which 20261019090000 defines.
  '20261121070200_a_buyer_certificate_is_held_on_the_contact.sql',
  // Guards companies.number_format and journals.number_prefix, which
  // 20261020160000 adds.
  '20261123070913_a_company_numbers_within_its_shape.sql',
  // Recreates the triggers and views over the amounts as the migrations
  // above leave them, so it comes after all of them.
  '20261123203000_an_amount_holds_the_decimals_of_its_currency.sql',
  // Guards document_lines.stated_tax_amount, which 20261120100000 adds.
  '20261124090000_an_amount_finer_than_its_currency_is_refused.sql',
  // Rewrites merge_contacts() from the catalogue, which 20261019090000
  // defines.
  '20261124091000_a_merge_carries_the_account_pair.sql',
  // Rewrites matchable_lines() over open_items(), which 20261018180416
  // defines.
  '20261129061742_matchable_lines_of_one_party.sql',
  // Redefines suggest_line_contacts(), which reads lines_left_unnamed that
  // 20261018210500 creates.
  '20261202201500_the_lines_that_name_nobody_are_weighed_together.sql',
  // Rewrites matchable_lines() over open_items(), which 20261018180416
  // defines, and suggest_sure_pairs(), which 20261018230000 defines.
  '20261203070000_sure_pairs_are_weighed_within_their_group.sql',
  // Replaces the guard of an issued line with the body of MIGRATION, which
  // calls a function MIGRATION defines, and derives the amounts of a line
  // from base_includes_tax, which 20261020072000 adds.
  '20261204124528_an_issued_line_names_its_product_once.sql',
  // Replaces set_line_product() and the guard of an issued line again, and
  // comments on set_line_products(), which 20261204124528 defines.
  '20261204141715_an_issued_line_is_not_named_in_a_closed_year.sql',
  // Rewrites merge_contacts() from the catalogue, which 20261019090000
  // defines.
  '20261213110000_a_merge_repoints_a_table_without_company.sql',
  // Adds a column to contact_tax_certificates, which 20261121070200 creates.
  '20261231070000_a_self_billing_agreement_is_held_on_the_contact.sql',
];

let db: PGlite;
let sql: string;
let mine: string;
let theirs: string;
let planted: { contact: string; account: string };

beforeAll(async () => {
  // The modules scope their own schemas after this migration, so they are
  // left out with it.
  db = await freshDatabase({ withoutMigrations: [MIGRATION, ...LATER], modules: false });
  sql = await readMigration(db, MIGRATION);
  const country = (await one<{ country: string }>(db, `select country from chart_templates where is_default order by country limit 1`)).country;
  mine = (await newCompany(db, { country, name: 'Mine' })).companyId;
  theirs = (await newCompany(db, { country, name: 'Theirs' })).companyId;
  const contact = await newContact(db, mine);
  const account = (await one<{ id: string }>(db, `select id from accounts where company_id = $1 order by code limit 1`, [theirs])).id;
  // A customer of mine and my company itself, each with a receivable account
  // of theirs: both accepted by the keys of the time.
  await db.query(`update contacts set receivable_account_id = $2 where id = $1`, [contact, account]);
  await db.query(`update companies set receivable_account_id = $2 where id = $1`, [mine, account]);
  planted = { contact, account };
}, 300_000);

afterAll(async () => {
  await db.close();
});

describe('a reference that crosses companies, written before the keys held the company', () => {
  it('stops the migration with one named error that lists every table and column, and how many rows', async () => {
    const said = await db.exec(sql).then(
      () => 'the migration ran',
      (error: Error) => error.message,
    );
    expect(said).toMatch(/^reference_across_companies: 2 rows of schema ekwo name a row of another company/);
    expect(said).toContain('ekwo.contacts.receivable_account_id names ekwo.accounts of another company in 1 row');
    expect(said).toContain('ekwo.companies.receivable_account_id names ekwo.accounts of another company in 1 row');
    expect(said).toContain('Nothing was changed');
    // No value of any row.
    for (const value of [mine, theirs, planted.contact, planted.account]) expect(said).not.toContain(value);
  });

  it('gives the remedy beside it', async () => {
    try {
      await db.exec(sql);
      throw new Error('the migration ran');
    } catch (error) {
      expect((error as Error & { hint?: string }).hint).toMatch(/^Point each of these columns at a row of its own row's company, or empty it/);
    }
  });

  it('leaves the database as it found it', async () => {
    const after = await one<{ sequence: boolean; single: boolean; composite: boolean }>(
      db,
      `select exists (select 1 from pg_attribute where attrelid = 'audit_log'::regclass and attname = 'sequence') as sequence,
              exists (select 1 from pg_constraint where conname = 'contacts_receivable_account_id_fkey') as single,
              exists (select 1 from pg_constraint where conname = 'contacts_receivable_account_id_company_id_fkey') as composite`,
    );
    expect(after).toEqual({ sequence: false, single: true, composite: false });
  });

  it('runs once the rows name their own company’s', async () => {
    const own = (await one<{ id: string }>(db, `select id from accounts where company_id = $1 order by code limit 1`, [mine])).id;
    await db.query(`update contacts set receivable_account_id = $2 where id = $1`, [planted.contact, own]);
    await db.query(`update companies set receivable_account_id = null where id = $1`, [mine]);
    await db.exec(sql);
    const keys = await one<{ contacts: boolean; companies: boolean }>(
      db,
      `select exists (select 1 from pg_constraint where conname = 'contacts_receivable_account_id_company_id_fkey') as contacts,
              exists (select 1 from pg_constraint where conname = 'companies_receivable_account_id_company_id_fkey') as companies`,
    );
    expect(keys).toEqual({ contacts: true, companies: true });
  });
});
