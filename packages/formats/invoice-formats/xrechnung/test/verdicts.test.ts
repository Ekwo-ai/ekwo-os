import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { generateXRechnung } from '../src/index.js';
import { CASES } from './fixtures/cases.js';

/**
 * What this package says of a document, against what the XRechnung validator
 * says: for every case, the rules reported are exactly the fatal rules the two
 * published Schematrons reported (`scripts/play-schematron.mjs`), no more and
 * no fewer. A code in lower case is this package's own and is left out.
 */

const recorded = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'verdicts.json'), 'utf8'),
) as { verdicts: Record<string, { fatal: string[]; warning: string[]; information: string[] }> };

const published = (code: string): boolean => /^[A-Z]/.test(code);

describe('the verdict of the published Schematrons', () => {
  it('was recorded for every case, and for nothing else', () => {
    expect(Object.keys(recorded.verdicts).sort()).toEqual(CASES.map((each) => each.name).sort());
  });

  for (const each of CASES) {
    it(`${each.name}: ${each.why}`, () => {
      const { violations } = generateXRechnung(each.input, each.options);
      const mine = [...new Set(violations.map((v) => v.code).filter(published))].sort();
      expect(mine).toEqual(recorded.verdicts[each.name]?.fatal);
      if (each.name.startsWith('broken-')) expect(mine).not.toEqual([]);
      else expect(recorded.verdicts[each.name]).toEqual({ fatal: [], warning: [], information: [] });
    });
  }

  it('is reached by every rule of XRechnung this package names', () => {
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'rules.ts'), 'utf8');
    const named = [...new Set([...source.matchAll(/'((?:BR-DE|PEPPOL-EN16931)-[A-Z0-9a-b-]+)'/g)].map((match) => match[1] as string))];
    const said = new Set(Object.values(recorded.verdicts).flatMap((each) => each.fatal));
    // BR-DE-5 is out of reach of a file with a contact: the contact takes the name of the seller.
    expect(named.filter((code) => !said.has(code))).toEqual(['BR-DE-5']);
  });
});
