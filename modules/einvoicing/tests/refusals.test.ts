import type { PGlite } from '@electric-sql/pglite';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { einvoiceChecksum } from '@ekwo-ai/core';
import { asUser, expectError, freshDatabase, one } from '../../../tests/helpers/db.js';
import { packIssuing, sale, seller, type Seller } from './helpers.js';

// What the `einvoicing` module refuses when a file is issued and sent, each
// refusal by the name it gives, so that a change that lets one through, or
// renames it, fails here. The other tests of the module name the refusals of
// the paths they walk; this file holds the rest of issuing and sending. The
// refusals of a chained fiscal record need a regime, and are the
// fiscalisation tests' to name.

const PEPPOL = 'peppol-bis-3';

let db: PGlite;
let s: Seller;

/** The refusal of one statement, run as the seller's accountant. */
const refusal = (sql: string, params: unknown[]): Promise<string> => asUser(db, s.accountantId, () => expectError(db, sql, params));

/** One electronic invoice of a posted sale, recorded with the text given. */
async function issue(documentId: string, content: string): Promise<string> {
  return asUser(db, s.accountantId, async () =>
    (
      await one<{ id: string }>(
        db,
        `select (einvoicing.record_issue($1, $2, 'brick', null, 'f.xml', 'application/xml', $3, $4)).id as id`,
        [documentId, PEPPOL, content, einvoiceChecksum(content)],
      )
    ).id,
  );
}

async function send(issueId: string): Promise<string> {
  return asUser(db, s.accountantId, async () =>
    (await one<{ id: string }>(db, `select (einvoicing.record_transmission($1, 'self')).id as id`, [issueId])).id,
  );
}

beforeAll(async () => {
  db = await freshDatabase();
  s = await seller(db, packIssuing(PEPPOL), 'Refused Seller');
}, 300_000);

afterAll(async () => {
  await db?.close();
});

describe('issuing a file', () => {
  it('refuses a file with no text', async () => {
    const documentId = await sale(db, s);
    expect(
      await refusal(`select einvoicing.record_issue($1, $2, 'brick', null, 'f.xml', 'application/xml', '', $3)`, [
        documentId,
        PEPPOL,
        einvoiceChecksum(''),
      ]),
    ).toMatch(/^bad_einvoice:/);
  });

  it('refuses broken rules that are not objects with a code and a message', async () => {
    const documentId = await sale(db, s);
    expect(
      await refusal(`select einvoicing.record_issue($1, $2, 'brick', null, 'f.xml', 'application/xml', 'x', $3, $4)`, [
        documentId,
        PEPPOL,
        einvoiceChecksum('x'),
        JSON.stringify([{ rule: 'R-1' }]),
      ]),
    ).toMatch(/^bad_violations:/);
  });
});

describe('sending a file', () => {
  it('refuses a file that was never issued', async () => {
    expect(await refusal(`select einvoicing.record_transmission($1, 'self')`, [randomUUID()])).toMatch(/^unknown_einvoice:/);
  });

  it('refuses a sending through a service that names none', async () => {
    const issueId = await issue(await sale(db, s), 'first');
    expect(await refusal(`select einvoicing.record_transmission($1, 'service')`, [issueId])).toMatch(/^service_not_named:/);
  });

  it('refuses to send a file issued again since', async () => {
    const documentId = await sale(db, s);
    const first = await issue(documentId, 'first');
    await issue(documentId, 'second');
    expect(await refusal(`select einvoicing.record_transmission($1, 'self')`, [first])).toMatch(/^einvoice_superseded:/);
  });
});

describe('the outcome of a sending', () => {
  it('refuses the outcome of a sending never recorded', async () => {
    expect(await refusal(`select einvoicing.record_transmission_outcome($1, 'delivered', 'REF-1')`, [randomUUID()])).toMatch(
      /^unknown_transmission:/,
    );
  });

  it('refuses a sending taken by somebody without the reference they gave it', async () => {
    const transmission = await send(await issue(await sale(db, s), 'sent'));
    expect(await refusal(`select einvoicing.record_transmission_outcome($1, 'delivered')`, [transmission])).toMatch(
      /^transmission_reference_missing:/,
    );
  });
});
