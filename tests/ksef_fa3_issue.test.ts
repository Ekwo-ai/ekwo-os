import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EINVOICE_FORMATS, issueEinvoice, validateEinvoice, type Backend } from '@ekwo-ai/core';
import type { Pack, PackGolden } from '../packages/cli/src/index.js';
import { asUser, freshDatabase } from './helpers/db.js';
import { newCompany } from './helpers/factory.js';
import { replayScenario, type Replayed } from './helpers/golden-scenario.js';
import { packWhere } from './helpers/packs.js';
import { backendFor } from './mcp/helpers.js';

// The FA(3) structured invoice of every sale of a golden year, from the books
// and the pack.
//
// The pack is found by the profile it issues in, `ksef-fa3`, which is a
// format and not a country. The rate code of each line is read from the
// treatment the pack gives its tax, so every rate code asserted below comes
// from the pack's own taxes. The company replays the pack's golden year, so
// every sale written is a sale the pack's own scenario booked — under each of
// its sale taxes.
//
// Every name, identifier and address here is invented; the tax identifiers
// of the company and of its domestic customers are ten digits whose check
// digit is right.

const PROFILE = 'ksef-fa3';

const pack: Pack = packWhere(
  `issues in ${PROFILE}, with a golden year`,
  (candidate) => candidate.documents.einvoice_profile === PROFILE && candidate.golden !== null,
);
const golden = pack.golden as PackGolden;
const sales = golden.documents.filter((document) => document.type === 'sale_invoice' || document.type === 'sale_credit_note');

/** The rate code a line of each treatment carries, as the module writes it. */
const CODE_OF_TREATMENT: Record<string, string> = {
  intracom_goods: '0 WDT',
  export: '0 EX',
  exempt: 'zw',
  intracom_services: 'np II',
  not_subject: 'np I',
};

let db: PGlite;
let backend: Backend;
let replayed: Replayed;

const SELLER_ID = '9876543210';
const CUSTOMER_IDS = ['1111111111', '2222222222', '5555555555'];

beforeAll(async () => {
  db = await freshDatabase();
  const fixture = await newCompany(db, {
    country: pack.manifest.country,
    name: golden.name,
    chart: golden.chart,
    language: golden.language,
    fiscalYear: golden.fiscalYear,
  });
  const companyId = fixture.companyId;
  await db.query(
    `update companies
        set legal_name = 'Invented Company', tax_number = $2, address_line1 = 'Invented Street 1',
            postal_code = '00-001', city = 'Invented City'
      where id = $1`,
    [companyId, `${pack.manifest.country}${SELLER_ID}`],
  );
  await asUser(db, fixture.ownerId, () => db.query(`select enable_module($1, 'einvoicing')`, [companyId]));
  replayed = await replayScenario(db, companyId, golden);
  backend = backendFor(db, fixture.ownerId);

  // Every customer gets an address; one of the company's own country a tax
  // identifier of its own, one elsewhere its VAT number where the scenario
  // gives one.
  let domestic = 0;
  for (const contact of golden.contacts.filter((each) => each.type === 'customer')) {
    const own = contact.country === pack.manifest.country;
    await db.query(
      `update contacts
          set address_line1 = 'Invented Street 2', postal_code = '00-002', city = 'Invented Town',
              tax_number = coalesce($2::text, tax_number)
        where id = $1`,
      [replayed.contacts.get(contact.ref), own ? `${pack.manifest.country}${CUSTOMER_IDS[domestic++ % CUSTOMER_IDS.length]}` : null],
    );
  }
}, 300_000);

afterAll(async () => {
  await db.close();
});

describe(`every sale of the golden year of ${pack.slug}, written in ${PROFILE}`, () => {
  for (const sale of sales) {
    const taxCode = String(sale.lines[0]?.tax);
    it(`${sale.ref} (${taxCode}) breaks no rule, and carries the rate code of its tax's treatment`, async () => {
      const result = await validateEinvoice(backend, { document_id: replayed.documents.get(sale.ref) as string, include_file: true });
      const violations = (result['violations'] as { code: string }[]).map((v) => v.code);
      // A correction names the invoice it corrects, and a credit note of the
      // scenario is linked to none: the file says so, and nothing else.
      expect(violations).toEqual(sale.type === 'sale_credit_note' ? ['DaneFaKorygowanej'] : []);
      const file = String(result['file']);
      const tax = pack.taxes.find((each) => each.code === taxCode);
      const expected = tax?.treatment === 'domestic' ? String(tax.rate) : CODE_OF_TREATMENT[String(tax?.treatment)];
      expect(file).toContain(`<P_12>${expected}</P_12>`);
      expect(file).toContain(`<RodzajFaktury>${sale.type === 'sale_credit_note' ? 'KOR' : 'VAT'}</RodzajFaktury>`);
      expect(file).toContain(`<NIP>${SELLER_ID}</NIP>`);
      const contact = golden.contacts.find((each) => each.ref === sale.contact);
      if (contact?.country === pack.manifest.country) expect(file).not.toContain('<BrakID>');
    });
  }
});

describe('a sale issued in the profile', () => {
  const first = sales.find((sale) => sale.type === 'sale_invoice') as (typeof sales)[number];

  it('is kept by the module, under the brick that writes it', async () => {
    const result = await issueEinvoice(backend, { document_id: replayed.documents.get(first.ref) as string });
    expect(result['violations']).toEqual([]);
    expect(result['issue']).toMatchObject({ profile: PROFILE, brick: EINVOICE_FORMATS[PROFILE]?.brick, sendable: true });
  });

  it('a credit note issued from its invoice is a correction that names it', async () => {
    // The first invoice of the year that can still be credited in one gesture.
    let note: string | null = null;
    for (const sale of sales.filter((each) => each.type === 'sale_invoice')) {
      const id = replayed.documents.get(sale.ref) as string;
      try {
        const { rows } = await db.query<{ id: string }>(`select (cancel_document($1)).id as id`, [id]);
        note = rows[0]?.id ?? null;
        break;
      } catch {
        // Settled, or otherwise not creditable in one gesture: the next one.
      }
    }
    expect(note).not.toBeNull();
    const result = await validateEinvoice(backend, { document_id: note as string, include_file: true });
    expect(result['violations']).toEqual([]);
    const file = String(result['file']);
    expect(file).toContain('<RodzajFaktury>KOR</RodzajFaktury>');
    expect(file).toMatch(/<NrFaKorygowanej>[^<]+<\/NrFaKorygowanej>/);
    // Issued outside the system as far as the books know: no number of the system was kept for it.
    expect(file).toContain('<NrKSeFN>1</NrKSeFN>');
  });

  it('is written with the rule that names a company without a NIP', async () => {
    await db.query(`update companies set tax_number = null`);
    const result = await validateEinvoice(backend, { document_id: replayed.documents.get(first.ref) as string });
    expect((result['violations'] as { code: string }[]).map((v) => v.code)).toEqual(['NIP']);
  });
});
