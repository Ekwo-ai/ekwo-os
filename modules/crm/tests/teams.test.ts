import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, expectError, freshDatabase, one, rows } from '../../../tests/helpers/db.js';
import { newCompany } from '../../../tests/helpers/factory.js';

// A sales team: a handle with members — people and agents — and the
// conversation it keeps elsewhere. It owns cards and deals by its handle, as
// any owner does, and decides nothing about who may read or write.

let db: PGlite;
let companyId: string;
let ownerId: string;
let otherCompanyId: string;
let otherOwnerId: string;
let orgId: string;
let personId: string;
let pipelineId: string;

beforeAll(async () => {
  db = await freshDatabase();
  ({ companyId, ownerId } = await newCompany(db, { name: 'Prospecting SRL' }));
  ({ companyId: otherCompanyId, ownerId: otherOwnerId } = await newCompany(db, { name: 'Elsewhere SRL' }));

  orgId = (
    await one<{ id: string }>(
      db,
      `insert into contacts (company_id, name, is_company, contact_type) values ($1, 'Harbour Logistics', true, 'other') returning id`,
      [companyId],
    )
  ).id;
  personId = (
    await one<{ id: string }>(
      db,
      `insert into contacts (company_id, name, is_company, contact_type, parent_id, email)
       values ($1, 'Grace Hopper', false, 'other', $2, 'grace@harbour.example') returning id`,
      [companyId, orgId],
    )
  ).id;

  for (const [company, user] of [
    [companyId, ownerId],
    [otherCompanyId, otherOwnerId],
  ] as const) {
    await asUser(db, user, async () => {
      await db.query(`select enable_module($1, 'crm')`, [company]);
    });
  }
  await asUser(db, ownerId, async () => {
    pipelineId = (
      await one<{ id: string }>(
        db,
        `insert into crm.pipelines (company_id, name, slug) values ($1, 'Sales', 'sales') returning id`,
        [companyId],
      )
    ).id;
    await db.query(
      `insert into crm.stages (company_id, pipeline_id, name, position, outcome) values
         ($1, $2, 'Lead', 1, 'open'), ($1, $2, 'Won', 2, 'won')`,
      [companyId, pipelineId],
    );
  });
});

afterAll(async () => {
  await db.close();
});

describe('a team', () => {
  it('is created by its slug, keeps a conversation, and is changed field by field', async () => {
    await asUser(db, ownerId, async () => {
      const created = await one<Record<string, unknown>>(
        db,
        `select * from crm.upsert_team($1, 'benelux-desk', '{"name": "Benelux desk", "channel_kind": "nous", "channel_ref": "group-42"}')`,
        [companyId],
      );
      expect(created).toMatchObject({ slug: 'benelux-desk', name: 'Benelux desk', channel_kind: 'nous', channel_ref: 'group-42' });

      const changed = await one<Record<string, unknown>>(
        db,
        `select * from crm.upsert_team($1, 'benelux-desk', '{"description": "Prospects in Belgium and Luxembourg"}')`,
        [companyId],
      );
      expect(changed).toMatchObject({
        id: created['id'],
        name: 'Benelux desk',
        description: 'Prospects in Belgium and Luxembourg',
        channel_kind: 'nous',
        channel_ref: 'group-42',
      });

      const unnamed = await one<Record<string, unknown>>(db, `select * from crm.upsert_team($1, 'inbound', '{}')`, [companyId]);
      expect(unnamed).toMatchObject({ slug: 'inbound', name: 'inbound', channel_kind: null });
    });
  });

  it('refuses a field it does not have, a half-named conversation and a slug of the wrong shape, by name', async () => {
    await asUser(db, ownerId, async () => {
      expect(await expectError(db, `select crm.upsert_team($1, 'benelux-desk', '{"colour": "blue"}')`, [companyId])).toMatch(
        /^crm_unknown_field: a team has no field colour/,
      );
      expect(
        await expectError(db, `select crm.upsert_team($1, 'benelux-desk', '{"channel_ref": null}')`, [companyId]),
      ).toMatch(/^crm_bad_channel/);
      expect(await expectError(db, `select crm.upsert_team($1, 'Benelux Desk', '{}')`, [companyId])).toMatch(/^crm_bad_slug/);
    });
  });

  it('takes people and agents in, lets them leave and come back on the same row', async () => {
    await asUser(db, ownerId, async () => {
      const team = await one<{ id: string }>(db, `select id from crm.teams where company_id = $1 and slug = 'benelux-desk'`, [
        companyId,
      ]);
      const first = await one<{ id: string; is_agent: boolean }>(
        db,
        `select * from crm.join_team($1, $2, 'prospect-agent', true)`,
        [companyId, team.id],
      );
      expect(first.is_agent).toBe(true);
      await db.query(`select crm.join_team($1, $2, 'marie')`, [companyId, team.id]);

      const left = await one<{ id: string; left_at: string | null }>(
        db,
        `select * from crm.leave_team($1, $2, 'prospect-agent')`,
        [companyId, team.id],
      );
      expect(left.id).toBe(first.id);
      expect(left.left_at).not.toBeNull();

      const back = await one<{ id: string; left_at: string | null }>(
        db,
        `select * from crm.join_team($1, $2, 'prospect-agent', true)`,
        [companyId, team.id],
      );
      expect(back).toMatchObject({ id: first.id, left_at: null });

      expect(await expectError(db, `select crm.leave_team($1, $2, 'nobody')`, [companyId, team.id])).toMatch(
        /^crm_not_a_member/,
      );
    });
  });

  it('lists each team with its members now, its conversation and the work its handles own', async () => {
    await asUser(db, ownerId, async () => {
      await db.query(`select crm.upsert_card($1, $2, '{"owner": "benelux-desk"}')`, [companyId, orgId]);
      await db.query(`select crm.upsert_card($1, $2, '{"owner": "prospect-agent"}')`, [companyId, personId]);
      await db.query(`select crm.open_deal($1, $2, $3, 'First order', p_owner => 'marie')`, [companyId, pipelineId, orgId]);

      const all = await rows<Record<string, unknown>>(db, `select * from crm.team_list($1)`, [companyId]);
      expect(all.map((t) => t['slug'])).toEqual(['benelux-desk', 'inbound']);
      expect(all[0]).toMatchObject({ channel_kind: 'nous', channel_ref: 'group-42', cards: 2, open_deals: 1 });
      expect((all[0]?.['members'] as { handle: string; is_agent: boolean }[]).map((m) => [m.handle, m.is_agent])).toEqual([
        ['marie', false],
        ['prospect-agent', true],
      ]);
      expect(all[1]).toMatchObject({ members: [], cards: 0, open_deals: 0 });

      const mine = await rows<{ slug: string }>(db, `select slug from crm.team_list($1, 'prospect-agent')`, [companyId]);
      expect(mine.map((t) => t.slug)).toEqual(['benelux-desk']);
    });
  });
});

describe('the teams of another company', () => {
  it('are neither seen nor joined', async () => {
    const team = await asUser(db, ownerId, () =>
      one<{ id: string }>(db, `select id from crm.teams where company_id = $1 and slug = 'benelux-desk'`, [companyId]),
    );
    await asUser(db, otherOwnerId, async () => {
      expect(await rows(db, `select * from crm.teams`)).toEqual([]);
      expect(await rows(db, `select * from crm.team_list($1)`, [otherCompanyId])).toEqual([]);
      expect(await expectError(db, `select crm.join_team($1, $2, 'intruder')`, [otherCompanyId, team.id])).toMatch(
        /^crm_unknown_team/,
      );
      expect(await expectError(db, `select * from crm.team_list($1)`, [companyId])).toMatch(/^crm_module_not_enabled/);
    });
  });
});
