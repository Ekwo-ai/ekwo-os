#!/usr/bin/env node
/**
 * Plays the two Schematrons of Peppol BIS Self-Billing 3.0 against the
 * committed files, and records what they said in `test/fixtures/verdicts.json`,
 * with what the code lists gained and lost since those of `peppol-ubl`.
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
 * It downloads the two Schematrons OpenPeppol publishes, those of the release
 * `peppol-ubl` follows, and SchXslt, which compiles them, and checks the
 * SHA-256 of each. It refuses to record a verdict if a committed file is not
 * what the generator writes.
 */
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const FAMILY = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURES = join(FAMILY, 'peppol-self-billing', 'test', 'fixtures');

// The address is the current version's: a later one changes the checksum, and is read before it is played.
const RELEASE = 'Peppol BIS Self-Billing 3.0.2, May 2026';
const PUBLISHED = 'https://docs.peppol.eu/poacc/self-billing/3.0/files';
const SOURCES = [
  { name: 'CEN-EN16931-UBL.sch', url: `${PUBLISHED}/CEN-EN16931-UBL.sch`, sha256: '268d4f7a2688676695e6c69cba6fba69a6802604fee12cb544a6b30ff09555a3' },
  { name: 'PEPPOL-EN16931-UBL-SB.sch', url: `${PUBLISHED}/PEPPOL-EN16931-UBL-SB.sch`, sha256: '4fb374958d365cf2567850222d7e4716821c56968737876ba863ecb7657c91a4' },
];
const BILLING = 'https://raw.githubusercontent.com/OpenPEPPOL/peppol-bis-invoice-3/v3.0.20/rules/sch/PEPPOL-EN16931-UBL.sch';
const BILLING_SHA256 = '5ddf3a2f6633147b20b7805df9902d825af1a984f10014fcee186d4170364b1d';
const SCHXSLT = {
  name: 'schxslt-1.10.1.jar',
  url: 'https://repo1.maven.org/maven2/name/dmaus/schxslt/schxslt/1.10.1/schxslt-1.10.1.jar',
  sha256: JSON.parse(readFileSync(join(FAMILY, 'peppol-ubl', 'test', 'fixtures', 'verdicts.json'), 'utf8')).compiler.sha256,
};

const at = process.argv.indexOf('--tools');
const tools = at >= 0 ? resolve(process.argv[at + 1] ?? '') : undefined;
if (!tools || !existsSync(join(tools, 'node_modules', 'xslt3'))) {
  console.error('Pass --tools <dir>, a directory where `npm install saxon-js xslt3` was run. See the header of this file.');
  process.exit(2);
}
const work = join(tools, 'peppol-self-billing-work');
mkdirSync(work, { recursive: true });

async function fetched({ name, url, sha256 }) {
  const path = join(work, name);
  if (!existsSync(path)) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    writeFileSync(path, Buffer.from(await response.arrayBuffer()));
  }
  const actual = createHash('sha256').update(readFileSync(path)).digest('hex');
  if (actual !== sha256) throw new Error(`${name}: SHA-256 is ${actual}, expected ${sha256}`);
  return path;
}

const run = promisify(execFile);
const xslt3 = async (args) =>
  (
    await run(process.execPath, [join(tools, 'node_modules', 'xslt3', 'xslt3.js'), ...args], {
      cwd: work,
      maxBuffer: 256 * 1024 * 1024,
      encoding: 'utf8',
    })
  ).stdout;

const compiler = await fetched(SCHXSLT);
const pipeline = join(work, 'schxslt', 'xslt', '2.0', 'pipeline-for-svrl.xsl');
if (!existsSync(pipeline)) execFileSync('unzip', ['-q', '-o', compiler, '-d', join(work, 'schxslt')]);

const compiled = [];
for (const source of SOURCES) {
  const path = await fetched(source);
  const stylesheet = path.replace(/\.sch$/, '.xsl');
  const executable = path.replace(/\.sch$/, '.sef.json');
  if (!existsSync(stylesheet)) await xslt3([`-xsl:${pipeline}`, `-s:${path}`, `-o:${stylesheet}`]);
  if (!existsSync(executable)) await xslt3([`-xsl:${stylesheet}`, `-export:${executable}`, '-nogo']);
  compiled.push(executable);
}

// What the lists gained and lost, from the four published files: `src/rules.ts` says the same, and a test compares.
const read = (path) => readFileSync(path, 'utf8');
const [cen, peppol] = SOURCES.map(({ name }) => read(join(work, name)));
const cenBefore = read(join(FAMILY, 'peppol-ubl', 'test', 'codelist', 'CEN-EN16931-UBL.sch'));
const peppolBefore = read(await fetched({ name: 'PEPPOL-EN16931-UBL.sch', url: BILLING, sha256: BILLING_SHA256 }));
const tokens = (found) => new Set(found[1].split(/\s+/).filter(Boolean));
const cenList = (text, rule) => tokens(new RegExp(`<assert id="${rule}"[^>]*test="[^"]*?contains\\(\\s*'([^']{3,})'`).exec(text));
const peppolList = (text, name) => tokens(new RegExp(`<let name="${name}"\\s+value="tokenize\\('([^']*)'`).exec(text));
const less = (a, b) => [...a].filter((code) => !b.has(code)).sort();
const lists = {
  addressSchemesAdded: less(cenList(cen, 'BR-CL-25'), cenList(cenBefore, 'BR-CL-25')),
  addressSchemesGoneFromPeppol: less(peppolList(peppolBefore, 'eaid'), peppolList(peppol, 'eaid')),
  identifierSchemesAdded: less(cenList(cen, 'BR-CL-11'), cenList(cenBefore, 'BR-CL-11')),
  currenciesAdded: less(cenList(cen, 'BR-CL-04'), cenList(cenBefore, 'BR-CL-04')),
  currenciesGone: less(cenList(cenBefore, 'BR-CL-04'), cenList(cen, 'BR-CL-04')),
};

execFileSync('npx', ['vitest', 'run', 'peppol-self-billing/test/fixtures.test.ts'], { cwd: FAMILY, stdio: 'inherit' });

async function verdictOf(file) {
  const said = { fatal: new Set(), warning: new Set() };
  for (const stylesheet of compiled) {
    const svrl = await xslt3([`-xsl:${stylesheet}`, `-s:${join(FIXTURES, file)}`]);
    if (!/<svrl:fired-rule\b/.test(svrl)) throw new Error(`${file}: no rule fired at all, so nothing was validated`);
    for (const [, attributes] of svrl.matchAll(/<svrl:failed-assert\b([^>]*)>/g)) {
      const id = /\bid="([^"]+)"/.exec(attributes)?.[1];
      if (id) said[/\bflag="warning"/.test(attributes) ? 'warning' : 'fatal'].add(id);
    }
  }
  console.log(`${file}: ${[...said.fatal].sort().join(' ') || 'valid'}${said.warning.size > 0 ? ` (${[...said.warning].join(' ')})` : ''}`);
  return { fatal: [...said.fatal].sort(), warning: [...said.warning].sort() };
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
        'Written by scripts/play-schematron.mjs: what the published Schematrons said of each file beside this one. Not edited by hand.',
      played_on: new Date().toISOString().slice(0, 10),
      release: RELEASE,
      sources: Object.fromEntries(SOURCES.map(({ name, sha256 }) => [name, sha256])),
      compiler: { name: SCHXSLT.name, sha256: SCHXSLT.sha256 },
      processor: JSON.parse(readFileSync(join(tools, 'node_modules', 'saxon-js', 'package.json'), 'utf8')).version,
      lists,
      verdicts: Object.fromEntries(files.map((file) => [file.replace(/\.xml$/, ''), played.get(file)])),
    },
    null,
    2,
  )}\n`,
);
console.log('Wrote peppol-self-billing/test/fixtures/verdicts.json');
