import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { generatePintAe } from '../src/index.js';
import { CASES } from './fixtures/cases.js';

/**
 * What this package says of a document, against what OpenPeppol's rules say:
 * for every case, the rules reported are exactly those the two published
 * Schematrons reported (`scripts/play-schematron.mjs`), no more and no fewer —
 * but for the two of {@link UNPLAYED}.
 */

const here = dirname(fileURLToPath(import.meta.url));
const recorded = JSON.parse(readFileSync(join(here, 'fixtures', 'verdicts.json'), 'utf8')) as { verdicts: Record<string, string[]> };

/**
 * What the specification says and its Schematrons let through, by the case that
 * shows it. The rule of the emirates stands after those of the addresses of the
 * seller and the buyer in one pattern, where only the first rule that matches
 * plays; and the rule of the payment means holds the whole of UNTDID 4461, of
 * which the code list of the specification keeps nine.
 */
const UNPLAYED: Record<string, string[]> = {
  'broken-addresses': ['ibr-128-ae'],
  'broken-seller-address': ['ibr-128-ae'],
  'broken-payment-means': ['ibr-cl-16'],
};

describe('the verdict of the published Schematrons', () => {
  it('was recorded for every case, and for nothing else', () => {
    expect(Object.keys(recorded.verdicts).sort()).toEqual(CASES.map((each) => each.name).sort());
  });

  for (const each of CASES) {
    it(`${each.name}: ${each.why}`, () => {
      const { violations } = generatePintAe(each.input, each.options);
      const mine = [...new Set(violations.map((v) => v.code))].sort();
      expect(mine).toEqual([...(recorded.verdicts[each.name] ?? []), ...(UNPLAYED[each.name] ?? [])].sort());
      if (each.name.startsWith('broken-')) expect(mine).not.toEqual([]);
      else expect(mine).toEqual([]);
    });
  }

  it('is reached by every rule of the Emirates this package names', () => {
    const source = readFileSync(join(here, '..', 'src', 'rules.ts'), 'utf8');
    const own = source.slice(source.indexOf('export function checkPintAe'));
    const named = [...new Set([...own.matchAll(/'((?:ibr|aligned-ibrp)-[a-z0-9-]+)'/g)].map((match) => match[1] as string))];
    const said = new Set(Object.values(recorded.verdicts).flat());
    expect(named.length).toBeGreaterThan(30);
    expect(named.filter((code) => !said.has(code)).sort()).toEqual([...new Set(Object.values(UNPLAYED).flat())].sort());
  });
});
