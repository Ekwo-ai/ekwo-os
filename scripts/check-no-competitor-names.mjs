#!/usr/bin/env node
/**
 * Refuses a commit that names another accounting product the project has
 * decided never to name.
 *
 * Ekwo describes itself by what it does and by the standards it follows —
 * EN 16931, the FEC, the texts of each country — and not against a named
 * product. On 21 September 2026 every such mention was taken out of the code,
 * the documentation, the pack READMEs and the site; this guard keeps it that
 * way, because a comparison is the easiest sentence to write and the hardest
 * to notice in review.
 *
 * Run with `npm run check:no-competitor-names`; the CI's *hygiene* job runs it
 * on every push and every pull request.
 *
 * **Only files git tracks are read**, from `git ls-files`, as the conflict
 * marker guard does: a scratch file or a build output is outside the question
 * by construction.
 *
 * **The names are built from pieces rather than written out**, so this file
 * does not contain the word it refuses and needs no exemption for itself. A
 * guard with an exception for its own directory stops covering the day
 * somebody puts a real mention there.
 *
 * **Published migrations are the one exception, and the list is frozen.** A
 * migration that has been released has run on databases this project does not
 * control; the CI refuses any edit to it, and a comment is not worth a new
 * migration. The files below carried a mention before the rule existed and
 * keep it. Nothing is ever added to this list: a new file with a mention is
 * written without it.
 *
 * **Compatibility is not comparison, and has its own list.** Saying that Ekwo
 * reads the export of a named product is a fact a user needs to find the
 * command; saying Ekwo is better than it, or an alternative to it, is what
 * this guard exists to refuse. So the handful of files that declare which
 * exports are read, and nothing else, may name the product: listed below by
 * their exact path, never by a pattern, so that a new file is refused until
 * somebody adds it here on purpose. What they say is factual — "reads the
 * export of" — and a reviewer reads any change to this list.
 */

import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The names refused, matched without regard to case. A name that is also a
 * common word stays off this list: the guard would refuse ordinary prose.
 */
const NAMES = [
  ['o', 'd', 'o', 'o'],
  ['x', 'e', 'r', 'o'],
  ['q', 'u', 'i', 'c', 'k', 'b', 'o', 'o', 'k', 's'],
  ['p', 'e', 'n', 'n', 'y', 'l', 'a', 'n', 'e'],
].map((letters) => letters.join(''));

/**
 * Names refused only as a whole word, because as a part of one they are
 * everywhere: this one sits inside "usage" and "message".
 */
const WORDS = [['s', 'a', 'g', 'e']].map((letters) => letters.join(''));

/**
 * Names made of two common words, refused only together — each word alone is
 * ordinary prose. Written with a space, a hyphen or nothing between them.
 */
const PAIRS = [[['e', 'x', 'a', 'c', 't'], ['o', 'n', 'l', 'i', 'n', 'e']]].map(([first, second]) => [
  first.join(''),
  second.join(''),
]);

/** Published migrations that carried a mention before the rule; frozen. */
const PUBLISHED_BEFORE_THE_RULE = new Set(['supabase/migrations/20260912074712_country_packs.sql']);

/**
 * The files that say which exports of which products are read, by exact path.
 * Never a directory, never a glob: `tests/competitor_names.test.ts` proves the
 * name is still refused next to each of them.
 */
const COMPATIBILITY = new Set([
  'docs/compatibility.md',
  'packages/cli/src/commands/import.ts',
  'packages/mcp/src/tools/import-books.ts',
  'packages/formats/ledger-formats/journal-items/README.md',
  'packages/formats/ledger-formats/journal-report/README.md',
  'packages/formats/ledger-formats/transaction-journal/README.md',
  'packages/formats/ledger-formats/xaf/README.md',
]);

const pattern = new RegExp(
  [
    ...NAMES,
    ...WORDS.map((word) => `\\b${word}\\b`),
    ...PAIRS.map(([first, second]) => `\\b${first}[ _-]?${second}\\b`),
  ].join('|'),
  'i',
);

/** Every path git tracks, relative to the root of the working tree. */
async function trackedFiles() {
  const { stdout } = await run('git', ['ls-files', '-z'], {
    cwd: root,
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout.split('\0').filter((path) => path !== '');
}

const found = [];

for (const path of await trackedFiles()) {
  if (PUBLISHED_BEFORE_THE_RULE.has(path) || COMPATIBILITY.has(path)) continue;
  // A file git cannot hand back as UTF-8 is an image, a font or an archive.
  const text = await readFile(join(root, path), 'utf8').catch(() => null);
  if (text === null) continue;

  // The path is read as well as the text: a file named after the product is
  // a mention too.
  if (pattern.test(path)) found.push(`${path}  (the path itself)`);
  const lines = text.split('\n');
  for (const [index, line] of lines.entries()) {
    if (pattern.test(line)) found.push(`${path}:${index + 1}  ${line.trim().slice(0, 120)}`);
  }
}

if (found.length > 0) {
  console.error('Another product is named in files this repository tracks:\n');
  for (const hit of found) console.error(`  ${hit}`);
  console.error(
    `\n${found.length} line(s). Say what Ekwo does, or which standard it follows,\n` +
      '  without naming another product.',
  );
  process.exit(1);
}

console.log('No refused product name in any tracked file.');
