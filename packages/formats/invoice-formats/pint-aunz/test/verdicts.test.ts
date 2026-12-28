import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PintAunzError, generatePintAunz } from '../src/index.js';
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
      const mine = codesOf(generatePintAunz(each.input, each.options).violations);
      expect(mine).toEqual(recorded.verdicts[each.name]);
      if (each.name.startsWith('broken-')) expect(mine).not.toEqual([]);
      else expect(mine).toEqual([]);
    });
  }

  it('is reached by every rule read beyond those of the standard', () => {
    const source = readFileSync(join(here, '..', 'src', 'rules.ts'), 'utf8');
    const shared = readFileSync(join(here, '..', '..', 'peppol-ubl', 'src', 'pint.ts'), 'utf8');
    const own = source.slice(source.indexOf('export function checkPintAunz')) + shared.slice(shared.indexOf('export function sharedPintRules'));
    const named = [...new Set([...own.matchAll(/'((?:ibr|aligned-ibrp?)-[a-z0-9-]+)'/g)].map((match) => match[1] as string))];
    const said = new Set(Object.values(recorded.verdicts).flat());
    expect(named.length).toBeGreaterThan(9);
    expect(named.filter((code) => !said.has(code))).toEqual([]);
  });
});

describe('what no Schematron can be asked', () => {
  // The published rule of the line amount fails to run on a line without a price.
  it('a price keyed with its tax in it, and no net price in the books, is reported', () => {
    const lines = invoice.input.lines.map((line) => ({ ...line, unit_price_includes_tax: true, net_unit_price: null }));
    expect(codesOf(generatePintAunz({ ...invoice.input, lines }).violations)).toEqual(['aligned-ibrp-053', 'ibr-026', 'ibr-027']);
  });

  it('an account given without a payment means is reported and not written', () => {
    const { file, violations } = generatePintAunz({ ...invoice.input, header: { ...invoice.input.header, payment_means_code: null } });
    expect(codesOf(violations)).toEqual(['payment-means-missing']);
    expect(file).not.toContain('<cac:PaymentMeans>');
  });

  it('a document that is no sale is refused', () => {
    expect(() => generatePintAunz({ ...invoice.input, header: { ...invoice.input.header, doc_type: 'purchase_invoice' } })).toThrow(PintAunzError);
  });
});
