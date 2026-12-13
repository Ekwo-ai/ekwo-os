import type { PGlite } from '@electric-sql/pglite';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, expectError, freshDatabase, one } from '../../../tests/helpers/db.js';
import { newCompany, newContact } from '../../../tests/helpers/factory.js';

// What the `crm` module refuses, each refusal by the name it gives, so that a
// change that lets one through, or renames it, fails here. The other tests of
// the module name the refusals of the paths they walk; this file holds the
// rest.

let db: PGlite;
let companyId: string;
let ownerId: string;
let contactId: string;
let pipelineId: string;

/** The refusal of one statement, run as the owner. */
const refusal = (sql: string, params: unknown[]): Promise<string> => asUser(db, ownerId, () => expectError(db, sql, params));

beforeAll(async () => {
  db = await freshDatabase();
  ({ companyId, ownerId } = await newCompany(db, { name: 'Refused Relations' }));
  contactId = await newContact(db, companyId, { name: 'Customer' });
  await asUser(db, ownerId, () => db.query(`select enable_module($1, 'crm')`, [companyId]));
  pipelineId = (
    await one<{ id: string }>(db, `insert into crm.pipelines (company_id, name, slug) values ($1, 'Sales', 'sales') returning id`, [
      companyId,
    ])
  ).id;
  await db.query(`insert into crm.stages (company_id, pipeline_id, name, position, outcome) values ($1, $2, 'Lead', 1, 'open')`, [
    companyId,
    pipelineId,
  ]);
}, 120_000);

afterAll(async () => {
  await db?.close();
});

describe('the crm module', () => {
  it('refuses the fields of a card that are not a JSON object', async () => {
    expect(await refusal(`select crm.upsert_card($1, $2, '["status"]')`, [companyId, contactId])).toMatch(/^crm_bad_patch:/);
  });

  it('refuses a deal with no title', async () => {
    expect(await refusal(`select crm.open_deal($1, $2, $3, '  ')`, [companyId, pipelineId, contactId])).toMatch(/^crm_bad_deal:/);
  });

  it('refuses a deal in a pipeline with no open stage to start at', async () => {
    const closed = (
      await one<{ id: string }>(db, `insert into crm.pipelines (company_id, name, slug) values ($1, 'Closed', 'closed') returning id`, [
        companyId,
      ])
    ).id;
    await db.query(`insert into crm.stages (company_id, pipeline_id, name, position, outcome) values ($1, $2, 'Won', 1, 'won')`, [
      companyId,
      closed,
    ]);
    expect(await refusal(`select crm.open_deal($1, $2, $3, 'A deal')`, [companyId, closed, contactId])).toMatch(
      /^crm_pipeline_without_open_stage:/,
    );
  });

  it('refuses to put a contact in a segment that is not the company\'s, and writes nothing', async () => {
    const other = await newCompany(db, { name: 'Other Relations' });
    await asUser(db, other.ownerId, () => db.query(`select enable_module($1, 'crm')`, [other.companyId]));
    const foreign = (
      await one<{ id: string }>(
        db,
        `insert into crm.segments (company_id, kind, name, slug) values ($1, 'taxonomy', 'Theirs', 'theirs') returning id`,
        [other.companyId],
      )
    ).id;
    expect(await refusal(`select crm.join_segment($1, $2, $3)`, [companyId, foreign, contactId])).toMatch(/^crm_unknown_segment:/);
    expect(await refusal(`select crm.join_segment($1, $2, $3)`, [companyId, randomUUID(), contactId])).toMatch(
      /^crm_unknown_segment:/,
    );
    expect(
      (await one<{ n: number }>(db, `select count(*)::int as n from crm.segment_members where contact_id = $1`, [contactId])).n,
    ).toBe(0);
  });

  it('refuses a segment more than 32 levels down', async () => {
    let parent: string | null = null;
    for (let level = 0; level <= 32; level += 1) {
      parent = (
        await one<{ id: string }>(
          db,
          `insert into crm.segments (company_id, parent_id, kind, name, slug) values ($1, $2, 'taxonomy', $3, $3) returning id`,
          [companyId, parent, `level-${level}`],
        )
      ).id;
    }
    // level-32 sits 32 levels down; one more is refused.
    expect(
      await expectError(
        db,
        `insert into crm.segments (company_id, parent_id, kind, name, slug) values ($1, $2, 'taxonomy', 'level-33', 'level-33')`,
        [companyId, parent],
      ),
    ).toMatch(/^crm_segment_too_deep: segment level-33/);
  });
});
