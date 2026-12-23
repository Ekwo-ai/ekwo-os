import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// The exact decimals are the same file as the VERI*FACTU brick's: a brick
// depends on no other, so it holds a copy, and this keeps the copy honest.
const here = dirname(fileURLToPath(import.meta.url));

it('decimal.ts is the same as the one of @ekwo-ai/invoice-formats/verifactu, byte for byte', () => {
  const own = readFileSync(join(here, '..', 'src', 'decimal.ts'), 'utf8');
  const theirs = readFileSync(join(here, '..', '..', 'verifactu', 'src', 'decimal.ts'), 'utf8');
  expect(own).toBe(theirs);
});
