import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { generateSelfBilling } from '../src/index.js';
import { CASES } from './fixtures/cases.js';

/**
 * The files, pinned: a verdict of `fixtures/verdicts.json` is a verdict on what
 * this package writes only for as long as the two are the same file.
 *
 * `UPDATE_FIXTURES=1 npx vitest run peppol-self-billing` rewrites them — after
 * which the verdicts are stale and `scripts/play-schematron.mjs` has to be run
 * again.
 */

const here = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const update = process.env['UPDATE_FIXTURES'] === '1';

describe('the committed files are what the generator writes', () => {
  for (const each of CASES) {
    it(each.name, () => {
      const { file } = generateSelfBilling(each.input, each.options);
      const path = join(here, `${each.name}.xml`);
      if (update) writeFileSync(path, file);
      expect(existsSync(path)).toBe(true);
      expect(file).toBe(readFileSync(path, 'utf8'));
    });
  }

  it('has a case for every file, and a file for every case', () => {
    const files = readdirSync(here).filter((name) => name.endsWith('.xml')).map((name) => name.replace(/\.xml$/, ''));
    expect(files.sort()).toEqual(CASES.map((each) => each.name).sort());
  });
});
