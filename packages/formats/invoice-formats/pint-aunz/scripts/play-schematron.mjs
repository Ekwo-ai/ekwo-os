#!/usr/bin/env node
/**
 * Plays the two Schematrons of PINT A-NZ against the committed files, and
 * records the rules they said are broken in `test/fixtures/verdicts.json`.
 *
 * As for `peppol-ubl/scripts/play-schematron.mjs`, it is played by hand, from
 * outside the repository: the rules take an XSLT 2.0 processor, which this
 * repository does not depend on. `test/verdicts.test.ts` holds the package to
 * the record on every run.
 *
 *   mkdir /tmp/schematron-tools && cd /tmp/schematron-tools
 *   npm init -y && npm install saxon-js xslt3
 *
 *   node scripts/play-schematron.mjs --tools /tmp/schematron-tools
 *
 * It downloads the resources OpenPeppol publishes with the specification,
 * checks their SHA-256, and plays the stylesheets they hold already compiled:
 * those of the invoice on an invoice, those of the credit note on a credit
 * note. It refuses to record a verdict if a committed file is not what the
 * generator writes.
 */
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const FAMILY = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURES = join(FAMILY, 'pint-aunz', 'test', 'fixtures');

// The address is the current version's: a later one changes the checksum, and is read before it is played.
const URL_ = 'https://docs.peppol.eu/poac/aunz/pint-aunz/resources.zip';
const RELEASE = 'PINT A-NZ Billing 1.1.3, 8 June 2026';
const SHA256 = '277206b650f22689b6f71de38e7e92619de315625910efb3fd89a4d1e039ea5d';
const STYLESHEETS = ['PINT-UBL-validation-preprocessed.xslt', 'PINT-jurisdiction-aligned-rules.xslt'];

const at = process.argv.indexOf('--tools');
const tools = at >= 0 ? resolve(process.argv[at + 1] ?? '') : undefined;
if (!tools || !existsSync(join(tools, 'node_modules', 'xslt3'))) {
  console.error('Pass --tools <dir>, a directory where `npm install saxon-js xslt3` was run. See the header of this file.');
  process.exit(2);
}
const work = join(tools, 'pint-aunz-work');
mkdirSync(work, { recursive: true });

const archive = join(work, 'resources.zip');
if (!existsSync(archive)) {
  const response = await fetch(URL_);
  if (!response.ok) throw new Error(`${URL_}: ${response.status}`);
  writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
}
const actual = createHash('sha256').update(readFileSync(archive)).digest('hex');
if (actual !== SHA256) throw new Error(`resources.zip: SHA-256 is ${actual}, expected ${SHA256}`);
execFileSync('unzip', ['-q', '-o', archive, '-d', join(work, 'resources')]);

const run = promisify(execFile);
const xslt3 = async (args) =>
  (
    await run(process.execPath, [join(tools, 'node_modules', 'xslt3', 'xslt3.js'), ...args], {
      cwd: work,
      maxBuffer: 256 * 1024 * 1024,
      encoding: 'utf8',
    })
  ).stdout;

const compile = (transaction) =>
  Promise.all(
    STYLESHEETS.map(async (name) => {
      const executable = join(work, `${transaction}-${name}.sef.json`);
      const source = join(work, 'resources', transaction, 'schematron', name);
      if (!existsSync(executable)) await xslt3([`-xsl:${source}`, `-export:${executable}`, '-nogo']);
      return executable;
    }),
  );
const compiled = { Invoice: await compile('trn-invoice'), CreditNote: await compile('trn-creditnote') };

execFileSync('npx', ['vitest', 'run', 'pint-aunz/test/fixtures.test.ts'], { cwd: FAMILY, stdio: 'inherit' });

async function verdictOf(file) {
  const said = new Set();
  const kind = readFileSync(join(FIXTURES, file), 'utf8').includes('<CreditNote ') ? 'CreditNote' : 'Invoice';
  for (const stylesheet of compiled[kind]) {
    const svrl = await xslt3([`-xsl:${stylesheet}`, `-s:${join(FIXTURES, file)}`]);
    if (!/<svrl:fired-rule\b/.test(svrl)) throw new Error(`${file}: no rule fired at all, so nothing was validated`);
    // Every rule of the two is fatal: there is no other flag to keep apart.
    for (const [, attributes] of svrl.matchAll(/<svrl:failed-assert\b([^>]*)>/g)) {
      const id = /\bid="([^"]+)"/.exec(attributes)?.[1];
      if (id) said.add(id);
    }
  }
  console.log(`${file}: ${[...said].sort().join(' ') || 'valid'}`);
  return [...said].sort();
}

// Four at a time: each play is a process of its own.
const files = readdirSync(FIXTURES).filter((name) => name.endsWith('.xml')).sort();
const played = new Map();
const queue = [...files];
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) played.set(file, await verdictOf(file));
  }),
);

writeFileSync(
  join(FIXTURES, 'verdicts.json'),
  `${JSON.stringify(
    {
      $comment:
        'Written by scripts/play-schematron.mjs: the rules the published Schematrons said each file beside this one breaks. Not edited by hand.',
      played_on: new Date().toISOString().slice(0, 10),
      release: RELEASE,
      sources: { 'resources.zip': SHA256 },
      processor: JSON.parse(readFileSync(join(tools, 'node_modules', 'saxon-js', 'package.json'), 'utf8')).version,
      verdicts: Object.fromEntries(files.map((file) => [file.replace(/\.xml$/, ''), played.get(file)])),
    },
    null,
    2,
  )}\n`,
);
console.log('Wrote pint-aunz/test/fixtures/verdicts.json');
