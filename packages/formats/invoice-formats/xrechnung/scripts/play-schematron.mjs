#!/usr/bin/env node
/**
 * Plays the two Schematrons of the XRechnung validator against the committed
 * files, and records what they said in `test/fixtures/verdicts.json`.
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
 * It downloads the validator configuration KoSIT releases, checks its SHA-256,
 * and plays the two stylesheets it holds already compiled. It refuses to
 * record a verdict if a committed file is not what the generator writes.
 */
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const FAMILY = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURES = join(FAMILY, 'xrechnung', 'test', 'fixtures');

const RELEASE = 'v2026-08-31';
const ARCHIVE = {
  name: 'xrechnung-3.0.2-validator-configuration-2026-08-31.zip',
  sha256: '2530cd107c414511c5d0462ec10f886910395abfca820db82e83d70bf01221a8',
};
const URL_ = `https://github.com/itplr-kosit/validator-configuration-xrechnung/releases/download/${RELEASE}/${ARCHIVE.name}`;
const STYLESHEETS = [
  'resources/ubl/2.1/xsl/EN16931-UBL-validation.xsl',
  'resources/xrechnung/3.0.2/xsl/XRechnung-UBL-validation.xsl',
];

const at = process.argv.indexOf('--tools');
const tools = at >= 0 ? resolve(process.argv[at + 1] ?? '') : undefined;
if (!tools || !existsSync(join(tools, 'node_modules', 'xslt3'))) {
  console.error('Pass --tools <dir>, a directory where `npm install saxon-js xslt3` was run. See the header of this file.');
  process.exit(2);
}
const work = join(tools, 'xrechnung-work');
mkdirSync(work, { recursive: true });

const archive = join(work, ARCHIVE.name);
if (!existsSync(archive)) {
  const response = await fetch(URL_);
  if (!response.ok) throw new Error(`${URL_}: ${response.status}`);
  writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
}
const actual = createHash('sha256').update(readFileSync(archive)).digest('hex');
if (actual !== ARCHIVE.sha256) throw new Error(`${ARCHIVE.name}: SHA-256 is ${actual}, expected ${ARCHIVE.sha256}`);
execFileSync('unzip', ['-q', '-o', archive, '-d', join(work, 'configuration')]);

const run = promisify(execFile);
const xslt3 = async (args) =>
  (
    await run(process.execPath, [join(tools, 'node_modules', 'xslt3', 'xslt3.js'), ...args], {
      cwd: work,
      maxBuffer: 256 * 1024 * 1024,
      encoding: 'utf8',
    })
  ).stdout;

const compiled = await Promise.all(
  STYLESHEETS.map(async (path, i) => {
    const executable = join(work, `${i}.sef.json`);
    if (!existsSync(executable)) await xslt3([`-xsl:${join(work, 'configuration', path)}`, `-export:${executable}`, '-nogo']);
    return executable;
  }),
);

execFileSync('npx', ['vitest', 'run', 'xrechnung/test/fixtures.test.ts'], { cwd: FAMILY, stdio: 'inherit' });

async function verdictOf(file) {
  const said = {};
  for (const stylesheet of compiled) {
    const svrl = await xslt3([`-xsl:${stylesheet}`, `-s:${join(FIXTURES, file)}`]);
    if (!/<svrl:fired-rule\b/.test(svrl)) throw new Error(`${file}: no rule fired at all, so nothing was validated`);
    for (const [, attributes] of svrl.matchAll(/<svrl:failed-assert\b([^>]*)>/g)) {
      const id = /\bid="([^"]+)"/.exec(attributes)?.[1];
      const flag = /\bflag="([^"]+)"/.exec(attributes)?.[1] ?? 'fatal';
      if (id) (said[flag] ??= new Set()).add(id);
    }
  }
  console.log(`${file}: ${[...(said.fatal ?? [])].sort().join(' ') || 'valid'}`);
  return Object.fromEntries(['fatal', 'warning', 'information'].map((flag) => [flag, [...(said[flag] ?? [])].sort()]));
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
const verdicts = Object.fromEntries(files.map((file) => [file.replace(/\.xml$/, ''), played.get(file)]));

writeFileSync(
  join(FIXTURES, 'verdicts.json'),
  `${JSON.stringify(
    {
      $comment:
        'Written by scripts/play-schematron.mjs: what the published Schematrons said of each file beside this one. Not edited by hand.',
      played_on: new Date().toISOString().slice(0, 10),
      release: `Validator configuration for XRechnung 3.0.2, ${RELEASE}`,
      sources: { [ARCHIVE.name]: ARCHIVE.sha256 },
      processor: JSON.parse(readFileSync(join(tools, 'node_modules', 'saxon-js', 'package.json'), 'utf8')).version,
      verdicts,
    },
    null,
    2,
  )}\n`,
);
console.log('Wrote xrechnung/test/fixtures/verdicts.json');
