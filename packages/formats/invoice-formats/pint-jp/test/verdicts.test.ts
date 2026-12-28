import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PintJpError, generatePintJp } from '../src/index.js';
import { CASES } from './fixtures/cases.js';

/**
 * What this package says of a document, against what OpenPeppol's rules say:
 * for every case, the rules reported are exactly those the two published
 * Schematrons reported (`scripts/play-schematron.mjs`), no more and no fewer.
 */

const here = dirname(fileURLToPath(import.meta.url));
const recorded = JSON.parse(readFileSync(join(here, 'fixtures', 'verdicts.json'), 'utf8')) as { verdicts: Record<string, string[]> };
const codesOf = (violations: { code: string }[]): string[] => [...new Set(violations.map((each) => each.code))].sort();
const invoice = CASES[0] as (typeof CASES)[number];

describe('the verdict of the published Schematrons', () => {
  it('was recorded for every case, and for nothing else', () => {
    expect(Object.keys(recorded.verdicts).sort()).toEqual(CASES.map((each) => each.name).sort());
  });

  for (const each of CASES) {
    it(`${each.name}: ${each.why}`, () => {
      const mine = codesOf(generatePintJp(each.input, each.options).violations);
      expect(mine).toEqual(recorded.verdicts[each.name]);
      if (each.name.startsWith('broken-')) expect(mine).not.toEqual([]);
      else expect(mine).toEqual([]);
    });
  }

  it('is reached by every rule read beyond those of the standard', () => {
    const source = readFileSync(join(here, '..', 'src', 'rules.ts'), 'utf8');
    const shared = readFileSync(join(here, '..', '..', 'peppol-ubl', 'src', 'pint.ts'), 'utf8');
    const own = source.slice(source.indexOf('export function checkPintJp')) + shared.slice(shared.indexOf('export function sharedPintRules'));
    const named = [...new Set([...own.matchAll(/'((?:ibr|aligned-ibrp?)-[a-z0-9-]+)'/g)].map((match) => match[1] as string))];
    const said = new Set(Object.values(recorded.verdicts).flat());
    expect(named.length).toBeGreaterThan(7);
    expect(named.filter((code) => !said.has(code))).toEqual([]);
  });
});

describe('what no Schematron can be asked', () => {
  it('a tax in yen that is not an amount is refused', () => {
    const options = { accounting: { currency: 'JPY', taxes: { STANDARD: 'n/a' } } };
    expect(() => generatePintJp({ ...invoice.input, header: { ...invoice.input.header, currency_code: 'USD' } }, options)).toThrow(PintJpError);
  });

  it('a rate of eight percent was the standard one before there were two', () => {
    const header = { ...invoice.input.header, document_date: '2019-09-30', delivery_date: '2019-09-30' };
    const { file } = generatePintJp({ ...invoice.input, header });
    expect(file).not.toContain('<cbc:ID>AA</cbc:ID>');
  });

  it('an account given without a payment means is reported and not written', () => {
    const { file, violations } = generatePintJp({ ...invoice.input, header: { ...invoice.input.header, payment_means_code: null } });
    expect(codesOf(violations)).toEqual(['payment-means-missing']);
    expect(file).not.toContain('<cac:PaymentMeans>');
  });

  it('a document that is no sale is refused', () => {
    expect(() => generatePintJp({ ...invoice.input, header: { ...invoice.input.header, doc_type: 'purchase_invoice' } })).toThrow(PintJpError);
  });
});
