import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { generateSelfBilling } from '../src/index.js';
import { LIST_CHANGES } from '../src/rules.js';
import { CASES } from './fixtures/cases.js';

/**
 * What this package says of a document, against what the network says: for
 * every case, the rules reported are exactly the fatal rules the two published
 * Schematrons reported (`scripts/play-schematron.mjs`), no more and no fewer.
 * A code in lower case is this package's own and is left out.
 */

const recorded = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'verdicts.json'), 'utf8'),
) as { lists: Record<string, string[]>; verdicts: Record<string, { fatal: string[]; warning: string[] }> };

const published = (code: string): boolean => /^[A-Z]/.test(code);

describe('the verdict of the published Schematrons', () => {
  it('was recorded for every case, and for nothing else', () => {
    expect(Object.keys(recorded.verdicts).sort()).toEqual(CASES.map((each) => each.name).sort());
  });

  for (const each of CASES) {
    it(`${each.name}: ${each.why}`, () => {
      const { violations } = generateSelfBilling(each.input, each.options);
      const mine = [...new Set(violations.map((v) => v.code).filter(published))].sort();
      expect(mine).toEqual(recorded.verdicts[each.name]?.fatal);
      if (each.name.startsWith('broken-')) expect(mine).not.toEqual([]);
      else expect(recorded.verdicts[each.name]).toEqual({ fatal: [], warning: [] });
    });
  }

  it('was given with the code lists this package reads', () => {
    expect(recorded.lists).toEqual(LIST_CHANGES);
  });
});
