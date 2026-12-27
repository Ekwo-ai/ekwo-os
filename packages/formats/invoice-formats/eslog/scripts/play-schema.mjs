#!/usr/bin/env node
/**
 * Plays the schema of e-SLOG 2.0 against the committed files, and records in
 * `test/fixtures/verdicts.json` the elements it refused.
 *
 * It is played by hand, because the schema is not in this repository: the
 * Chamber of Commerce and Industry of Slovenia lets anybody use it and says
 * nothing of republishing it. `test/verdicts.test.ts` holds the package to the
 * record on every run.
 *
 *   node eslog/scripts/play-schema.mjs
 *
 * It downloads the documentation the standard is published with, checks its
 * SHA-256, and refuses to record a verdict if a committed file is not what the
 * generator writes. It needs `unzip`.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateXML } from 'xmllint-wasm';

const FAMILY = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURES = join(FAMILY, 'eslog', 'test', 'fixtures');

const URL_ = 'https://epos.si/assets/docs/e-SLOG-2.0-08-2020-EN.zip';
const RELEASE = 'e-SLOG 2.0 electronic invoice, August 2020';
const SHA256 = '02094e3b114ccd0a130574f433357e82925c64d042d5ccade135d10fff6e1e47';
const SCHEMA = 'eSLOG20_INVOIC_v200.xsd';
const SIGNATURE = 'xmldsig-core-schema.xsd';

const response = await fetch(URL_);
if (!response.ok) throw new Error(`${URL_}: ${response.status}`);
const archive = Buffer.from(await response.arrayBuffer());
const actual = createHash('sha256').update(archive).digest('hex');
if (actual !== SHA256) throw new Error(`${URL_}: SHA-256 is ${actual}, expected ${SHA256}`);

const work = mkdtempSync(join(tmpdir(), 'eslog-'));
let schema;
let signature;
try {
  writeFileSync(join(work, 'eslog.zip'), archive);
  const read = (name) => execFileSync('unzip', ['-p', join(work, 'eslog.zip'), name], { encoding: 'utf8' });
  schema = [{ fileName: SCHEMA, contents: read(SCHEMA) }];
  signature = [{ fileName: SIGNATURE, contents: read(SIGNATURE) }];
} finally {
  rmSync(work, { recursive: true, force: true });
}

execFileSync('npx', ['vitest', 'run', 'eslog/test/fixtures.test.ts'], { cwd: FAMILY, stdio: 'inherit' });

const verdicts = {};
for (const file of readdirSync(FIXTURES).filter((name) => name.endsWith('.xml')).sort()) {
  const xml = [{ fileName: file, contents: readFileSync(join(FIXTURES, file), 'utf8') }];
  const { valid, errors } = await validateXML({ xml, schema, preload: signature });
  // One refusal is several messages; the element is what they have in common.
  const refused = [...new Set(errors.map((error) => /Element '(?:\{[^}]*\})?([^']+)'/.exec(error.message)?.[1] ?? error.message))].sort();
  if (valid !== (refused.length === 0)) throw new Error(`${file}: the validator says ${valid} and ${refused.join(', ')}`);
  verdicts[file.replace(/\.xml$/, '')] = refused;
  console.log(`${file}: ${refused.join(' ') || 'valid'}`);
}

writeFileSync(
  join(FIXTURES, 'verdicts.json'),
  `${JSON.stringify(
    {
      $comment: 'Written by scripts/play-schema.mjs: the elements the published schema refused in each file beside this one. Not edited by hand.',
      played_on: new Date().toISOString().slice(0, 10),
      release: RELEASE,
      sources: { [URL_.split('/').at(-1)]: SHA256 },
      verdicts,
    },
    null,
    2,
  )}\n`,
);
console.log('Wrote eslog/test/fixtures/verdicts.json');
