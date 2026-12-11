import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FR_EREPORTING } from '../src/index.js';
import { PAYMENTS, TRANSACTIONS } from './period.js';

/**
 * The files of one fictitious period, byte for byte. A change to what this
 * package writes shows here as a diff to read. `UPDATE_GOLDEN=1` rewrites
 * them, after the diff has been read.
 */

const here = join(dirname(fileURLToPath(import.meta.url)), 'golden');
const files = [...FR_EREPORTING.report(TRANSACTIONS).files, ...FR_EREPORTING.report(PAYMENTS).files];

describe('the golden files', () => {
  it.each(files.map((f) => [f.filename, f.content] as const))('%s', (filename, content) => {
    const path = join(here, filename);
    if (process.env['UPDATE_GOLDEN'] === '1') writeFileSync(path, content);
    expect(content).toBe(readFileSync(path, 'utf8'));
  });

  it('says which documents were left out, and why', () => {
    expect(FR_EREPORTING.report(TRANSACTIONS).skipped).toEqual([]);
    expect(FR_EREPORTING.report(PAYMENTS).skipped).toEqual([]);
  });
});
