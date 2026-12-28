import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EINVOICE_FORMATS, generateFec, issueEinvoice, type Row } from '@ekwo-ai/core';
import { freshDatabase, one } from '../../../tests/helpers/db.js';
import { packsWhere } from '../../../tests/helpers/packs.js';
import { decimal, profileOf, sale, seller, standardTaxOf } from './helpers.js';

// One invoice per country, from the books to the file an accountant takes.
//
// Every pack whose profile a brick writes is walked, so a pack that declares
// one is exercised the day it lands, and so is every pack of a profile the day
// its brick does. For each: a company of the country books an ordinary sale,
// issues it in the profile of its pack with no rule broken, and exports the
// period that holds it, balanced and to the amount of the invoice.
//
// What a format asks of the two parties beyond a name, an address, a tax
// number and an electronic address is given below by profile, which is a format
// and not a country. Every identifier is invented, in the shape the format
// checks.

interface Details {
  company: Record<string, unknown>;
  customer: Record<string, unknown>;
}

const ASKED_BY: Record<string, (country: string) => Details> = {
  'aeat-ubl': (country) => ({
    company: { region: 'Invented Province' },
    customer: { region: 'Invented Province', tax_number: `${country}B99999997` },
  }),
  fatturapa: () => ({
    company: { postal_code: '20121', identifiers: { CF: '12345678903' } },
    customer: { postal_code: '10101', identifiers: { CF: '12345678903', SDI: 'INVENT1' } },
  }),
  'eslog-2.0': () => ({
    company: {},
    customer: { identifiers: { AHP: '88888888' } },
  }),
  'ksef-fa3': (country) => ({
    company: { tax_number: `${country}9876543210` },
    customer: { tax_number: `${country}1111111111` },
  }),
  myinvois: () => ({
    company: {
      region: '14',
      phone: '+60312345678',
      activity_code: '46510',
      activity_scheme: 'MSIC',
      activity_description: 'Wholesale of invented goods',
      identifiers: { TIN: 'C12345678010', SST: 'W10-1808-32000001', TTX: 'NA' },
    },
    customer: {
      region: '10',
      phone: '+60123456789',
      registration_number: '202001234567',
      identifiers: { TIN: 'C98765432100' },
    },
  }),
  'pint-ae': () => ({
    company: { region: 'Dubai', tax_number: '199999999999903', identifiers: { TL_AUTHORITY: 'Invented Licensing Authority' } },
    customer: {
      region: 'Abu Dhabi',
      tax_number: '188888888888803',
      identifiers: { TL: 'INVENTED-1', TL_AUTHORITY: 'Invented Licensing Authority' },
    },
  }),
  'pint-aunz': () => ({
    company: { identifiers: { ABN: '98999999999', NZBN: '9429999999996' } },
    customer: { identifiers: { ABN: '19888888888', NZBN: '9429888888882' } },
  }),
  'pint-jp': () => ({
    company: { tax_number: 'T9999999999999' },
    customer: {},
  }),
  xrechnung: () => ({
    company: { email: 'billing@seller.example.test', phone: '+49 30 0000000' },
    customer: {},
  }),
};

/** After every rule of the formats has come into force, and inside the year the companies keep. */
const DATE = '2026-11-16';
const PERIOD = { from: '2026-11-01', to: '2026-11-30' };

const declared = packsWhere(
  'issues in a profile a brick writes',
  (pack) => EINVOICE_FORMATS[String(profileOf(pack))] !== undefined,
);

let db: PGlite;

beforeAll(async () => {
  db = await freshDatabase();
}, 300_000);

afterAll(async () => {
  await db.close();
});

async function complete(table: 'companies' | 'contacts', id: string, details: Record<string, unknown>): Promise<void> {
  const columns = Object.keys(details);
  if (columns.length === 0) return;
  await db.query(
    `update ${table} set ${columns.map((column, i) => `${column} = $${i + 2}`).join(', ')} where id = $1`,
    [id, ...Object.values(details)],
  );
}

describe('one invoice per country whose format is written here', () => {
  it('leaves out no format a brick writes', () => {
    expect(new Set(declared.map(profileOf))).toEqual(new Set(Object.keys(EINVOICE_FORMATS)));
  });

  for (const pack of declared) {
    const profile = profileOf(pack) as string;

    it(`${pack.slug}: issued in ${profile} with no rule broken, then exported with its period`, async () => {
      expect(standardTaxOf(pack), 'a standard rate to charge').toBeDefined();
      const s = await seller(db, pack, `Invented Seller ${pack.slug}`);
      const asked = ASKED_BY[profile]?.(pack.manifest.country);
      if (asked !== undefined) {
        await complete('companies', s.companyId, asked.company);
        await complete('contacts', s.customerId, asked.customer);
      }
      const id = await sale(db, s, { date: DATE, lines: [{ name: 'Invented goods', quantity: '2', price: '100.00' }] });
      const document = await one<{ number: string; amount_total: string; amount_tax: string }>(
        db,
        `select number, amount_total::text, amount_tax::text from documents where id = $1`,
        [id],
      );
      expect(Number(document.amount_tax)).toBeGreaterThan(0);

      const issued = await issueEinvoice(s.backend, {
        document_id: id,
        issued_at: `${DATE}T10:30:00Z`,
        include_file: true,
      });
      expect(issued['violations']).toEqual([]);
      expect(issued['issue']).toMatchObject({ profile, brick: EINVOICE_FORMATS[profile]?.brick, sendable: true });
      expect(String(issued['file'])).toContain(document.number);

      const exported = (await generateFec(s.backend, { company_id: s.companyId, ...PERIOD })) as Row;
      expect(exported['violations']).toEqual([]);
      expect(String(exported['file'])).toContain(document.number);
      const totals = await one<{ lines: number; debit: string; credit: string }>(
        db,
        `select count(*)::int as lines, sum(debit)::text as debit, sum(credit)::text as credit
           from fec_lines($1, $2, $3)`,
        [s.companyId, PERIOD.from, PERIOD.to],
      );
      expect(exported['lines']).toBe(totals.lines);
      expect(decimal(totals.debit)).toBe(decimal(document.amount_total));
      expect(decimal(totals.credit)).toBe(decimal(document.amount_total));
    });
  }
});
