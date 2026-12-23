import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { validateXML } from 'xmllint-wasm';
import { KSEF_FA3, type KsefFa3Input } from '../src/index.js';
import {
  correction,
  domestic,
  exempt,
  exportOfGoods,
  foreignCurrency,
  intraCommunityGoods,
  intraCommunityServices,
  notSubject,
  threeRates,
} from './fixtures.js';

/**
 * The published schema, and what it says of every file this module writes.
 *
 * `test/xsd/` keeps the schema of FA(3) and the three schemas of shared types
 * it imports, unmodified — see the README there for where they came from and
 * when. The package ships none of them.
 */

const xsd = join(dirname(fileURLToPath(import.meta.url)), 'xsd');
const SCHEMA = 'schemat.xsd';
/** Where the schema imports its shared types from, which the validator is handed instead of fetching them. */
const TYPES = 'http://crd.gov.pl/xml/schematy/dziedzinowe/mf/2022/01/05/eD/DefinicjeTypy/';
const IMPORTED = ['StrukturyDanych_v10-0E.xsd', 'ElementarneTypyDanych_v10-0E.xsd', 'KodyKrajow_v10-0E.xsd'];

async function validate(xml: string): Promise<{ valid: boolean; errors: string[] }> {
  const result = await validateXML({
    xml: [{ fileName: 'faktura.xml', contents: xml }],
    schema: [{ fileName: SCHEMA, contents: readFileSync(join(xsd, SCHEMA), 'utf8') }],
    preload: IMPORTED.map((name) => ({ fileName: `${TYPES}${name}`, contents: readFileSync(join(xsd, name), 'utf8') })),
  });
  return { valid: result.valid, errors: result.errors.map((error) => error.message) };
}

const CASES: [string, KsefFa3Input][] = [
  ['a domestic invoice at the standard rate', domestic()],
  ['an invoice at the three rates', threeRates()],
  ['an intra-Community supply of goods of the European Union', intraCommunityGoods()],
  ['an export of goods', exportOfGoods()],
  ['intra-Community services of the European Union', intraCommunityServices()],
  ['services outside the territory', notSubject()],
  ['an exempt supply', exempt()],
  ['a correction of an invoice the system numbered', correction()],
  ['an invoice in another currency', foreignCurrency()],
];

describe.runIf(existsSync(join(xsd, SCHEMA)))('against the FA(3) schema the Ministry of Finance publishes', () => {
  for (const [name, input] of CASES) {
    it(`${name} is an FA(3) file`, async () => {
      const written = KSEF_FA3.write(input);
      expect(written.violations).toEqual([]);
      expect(await validate(written.content)).toEqual({ valid: true, errors: [] });
    });
  }

  it('is a validator that refuses an element out of order', async () => {
    // Without this, every test above could pass against a validator that checks nothing.
    const { content } = KSEF_FA3.write(domestic());
    const swapped = content.replace(/(<P_1>[^<]*<\/P_1>)\s*(<P_2>[^<]*<\/P_2>)/, '$2$1');
    expect(swapped).not.toBe(content);
    expect((await validate(swapped)).valid).toBe(false);
  });

  it('refuses a NIP the pattern refuses, as the module reports it', async () => {
    const input = domestic();
    const written = KSEF_FA3.write({ ...input, header: { ...input.header, seller_vat_number: 'PL0123456789' } });
    expect(written.violations.map((each) => each.code)).toEqual(['NIP']);
    expect((await validate(written.content)).valid).toBe(false);
  });

  it('writes a correction of an invoice the system never numbered with NrKSeFN', async () => {
    const input = correction();
    const written = KSEF_FA3.write({ ...input, preceding: { number: 'FV/0001/2026', issueDate: '2026-02-15' } });
    expect(written.violations).toEqual([]);
    expect(written.content).toContain('<NrKSeFN>1</NrKSeFN>');
    expect(await validate(written.content)).toEqual({ valid: true, errors: [] });
  });
});
