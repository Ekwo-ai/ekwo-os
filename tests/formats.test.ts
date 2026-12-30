import { readFile, readdir } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from './helpers/db.js';

// A format library is a brick: MIT, alone, and readable by somebody who has
// never heard of this core. The rules below are what "alone" means, and they
// are checked rather than trusted — a format that grows an import of the core
// stops being publishable under MIT the day it does, and nobody notices.
//
// The formats are released in three family packages under `packages/formats/`
// — `@ekwo-ai/invoice-formats`, `@ekwo-ai/bank-statement-formats` and
// `@ekwo-ai/ledger-formats` — and each format is a folder of its family,
// imported on its own as `@ekwo-ai/<family>/<format>`. So the rules are held
// twice: by the family (licence, manifest, tests) and by each format (what its
// sources may import, and its export line). The former one-package-per-format
// names live on as thin re-exports under `packages/formats/deprecated/`.
//
// What is *not* checked here: the absence of a country. A format names the
// country whose format it implements, because a format is code and the NBB
// scheme is Belgian by nature. The repo-wide country guard in
// `tax_report.test.ts` reads `packages/{cli,mcp,core}/src` for that reason.

const formatsDir = join(repoRoot, 'packages', 'formats');
const deprecatedDir = join(formatsDir, 'deprecated');

/**
 * What a format may import beyond its own folder, by format folder name:
 * packages from npm, and the folder of another format of its family that it
 * extends. A format takes what its format needs and nothing else: `pdf-lib` to
 * put an XML inside a PDF/A-3, and for a text or XML format, nothing at all.
 *
 * A format missing from this list fails too. Adding one is a decision, and
 * this is where it is written down.
 *
 * A format may build on another where its format is an extension of the
 * other's: the Spanish invoice of the AEAT is EN 16931 in UBL with what annex
 * I of Orden HAC/1028/2026 adds, and everything it shares with Peppol BIS
 * Billing 3.0 is `peppol-ubl`'s rather than a second copy of it. It imports
 * that folder by a relative path, which the family compiles as one program.
 */
const ALLOWED_IMPORTS: Record<string, readonly string[]> = {
  'aeat-ubl': ['peppol-ubl'],
  xrechnung: ['peppol-ubl'],
  'peppol-self-billing': ['peppol-ubl'],
  'pint-ae': ['peppol-ubl'],
  'pint-aunz': ['peppol-ubl'],
  'pint-jp': ['peppol-ubl'],
  'pint-sg': ['peppol-ubl'],
  eslog: ['peppol-ubl'],
  'xbrl-cbso': [],
  fec: [],
  'factur-x': ['pdf-lib'],
  // A visual invoice draws text in every script a customer's name may be
  // written in: pdf-lib to draw it, and its own fork of fontkit to read the
  // embedded Noto Sans and shape what it draws.
  'invoice-pdf': ['pdf-lib', '@pdf-lib/fontkit'],
  'intra-consignment': [],
  des: [],
  ecdf: [],
  vd: [],
  'vat-consignment': [],
  'peppol-ubl': [],
  verifactu: [],
  'fr-ereporting': [],
  myinvois: [],
  fatturapa: [],
  'ksef-fa3': [],
  suenlace: [],
  camt053: [],
  coda: [],
  cfonb120: [],
  'csv-statement': [],
  'ponto-transactions': [],
  'qonto-transactions': [],
  'trial-balance': [],
  'journal-items': [],
  'journal-report': [],
  'transaction-journal': [],
  xaf: [],
};

interface Format {
  family: Family;
  name: string;
  dir: string;
  files: string[];
}

interface Family {
  dir: string;
  name: string;
  manifest: Record<string, unknown>;
  formats: Format[];
}

async function tsFilesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await tsFilesUnder(path)));
    else if (entry.name.endsWith('.ts')) out.push(path);
  }
  return out.sort();
}

async function manifestOf(dir: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}

async function subdirectories(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory() && entry.name !== 'node_modules' && entry.name !== 'dist')
    .map((entry) => entry.name)
    .sort();
}

async function families(): Promise<Family[]> {
  const out: Family[] = [];
  for (const name of await subdirectories(formatsDir)) {
    const dir = join(formatsDir, name);
    if (dir === deprecatedDir) continue;
    const manifest = await manifestOf(dir);
    if (manifest === null) continue;
    const family: Family = { dir, name: String(manifest['name']), manifest, formats: [] };
    for (const folder of await subdirectories(dir)) {
      const files = await tsFilesUnder(join(dir, folder, 'src'));
      if (files.length > 0) family.formats.push({ family, name: folder, dir: join(dir, folder), files });
    }
    out.push(family);
  }
  return out;
}

async function allFormats(): Promise<Format[]> {
  return (await families()).flatMap((family) => family.formats);
}

/** Every `from '…'`, `import '…'` and `import('…')` of a source file. */
function importsOf(source: string): string[] {
  const out: string[] = [];
  const patterns = [
    /\bfrom\s+['"]([^'"]+)['"]/g,
    /\bimport\s+['"]([^'"]+)['"]/g,
    /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) out.push(match[1] as string);
  }
  return out;
}

/** The npm package a bare specifier names: `pdf-lib`, `@pdf-lib/fontkit`. */
function packageOf(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] as string);
}

describe('the format families are bricks, not parts of the core', () => {
  it('are the three families, holding every format of ALLOWED_IMPORTS once', async () => {
    const found = await families();
    expect(found.map((family) => family.name).sort()).toEqual([
      '@ekwo-ai/bank-statement-formats',
      '@ekwo-ai/invoice-formats',
      '@ekwo-ai/ledger-formats',
    ]);
    const names = found.flatMap((family) => family.formats.map((format) => format.name)).sort();
    expect(names).toEqual(Object.keys(ALLOWED_IMPORTS).sort());
  });

  it('gives every family the MIT licence, in the manifest and in a file', async () => {
    const guilty: string[] = [];
    for (const family of await families()) {
      if (family.manifest['license'] !== 'MIT') {
        guilty.push(`${family.name}: license is ${String(family.manifest['license'])}, not MIT`);
      }
      try {
        const text = await readFile(join(family.dir, 'LICENSE'), 'utf8');
        if (!/MIT License/i.test(text)) guilty.push(`${family.name}: LICENSE is not the MIT text`);
      } catch {
        guilty.push(`${family.name}: no LICENSE file`);
      }
    }
    expect(guilty).toEqual([]);
  });

  it('exports every format on its own subpath, and nothing that is not a format', async () => {
    const guilty: string[] = [];
    for (const family of await families()) {
      const exported = (family.manifest['exports'] as Record<string, { import?: string }> | undefined) ?? {};
      for (const format of family.formats) {
        const entry = exported[`./${format.name}`];
        if (entry?.import !== `./dist/${format.name}/src/index.js`) {
          guilty.push(`${family.name}: no export "./${format.name}" → ./dist/${format.name}/src/index.js`);
        }
        try {
          await readFile(join(format.dir, 'README.md'), 'utf8');
        } catch {
          guilty.push(`${family.name}/${format.name}: no README.md`);
        }
        if ((await tsFilesUnder(join(format.dir, 'test'))).every((file) => !file.endsWith('.test.ts'))) {
          guilty.push(`${family.name}/${format.name}: no test`);
        }
      }
      const formats = new Set(family.formats.map((format) => format.name));
      for (const subpath of Object.keys(exported)) {
        if (!formats.has(subpath.slice(2).split('/')[0] as string)) {
          guilty.push(`${family.name}: exports ${subpath}, which is no format of the family`);
        }
      }
    }
    expect(guilty).toEqual([]);
  });

  it('lets no format import the core, the schema or a format it does not extend', async () => {
    const guilty: string[] = [];
    for (const format of await allFormats()) {
      const allowed = ALLOWED_IMPORTS[format.name] ?? [];
      for (const file of format.files) {
        for (const specifier of importsOf(await readFile(file, 'utf8'))) {
          const where = `${format.family.name}/${relative(format.family.dir, file)}`;
          if (specifier.startsWith('node:')) continue;
          if (!specifier.startsWith('.')) {
            if (!allowed.includes(packageOf(specifier))) guilty.push(`${where}: imports ${specifier}`);
            continue;
          }
          const target = relative(format.family.dir, resolve(file, '..', specifier));
          const folder = target.split(sep)[0] as string;
          if (target.startsWith('..')) {
            guilty.push(`${where}: reaches outside its family with ${specifier}`);
          } else if (folder !== format.name && !allowed.includes(folder)) {
            guilty.push(`${where}: reaches into ${folder}, which it does not extend`);
          }
        }
      }
    }
    expect(guilty).toEqual([]);
  });

  it('keeps a heavy dependency optional, and out of the formats that do not import it', async () => {
    // A consumer of one format installs the family. A dependency only one
    // format needs (pdf-lib for a PDF) is therefore an optional peer of the
    // family: installed by whoever imports that format, never by the others,
    // and never loaded by a format that does not reach it — directly, or
    // through the format it extends.
    const guilty: string[] = [];
    for (const family of await families()) {
      const npm = (name: string) => (ALLOWED_IMPORTS[name] ?? []).filter((dep) => !(dep in ALLOWED_IMPORTS));
      const needed = new Set(family.formats.flatMap((format) => npm(format.name)));
      const dependencies = Object.keys((family.manifest['dependencies'] as Record<string, string> | undefined) ?? {});
      for (const dependency of dependencies) guilty.push(`${family.name}: dependencies ${dependency}, which every consumer would install`);
      const peers = Object.keys((family.manifest['peerDependencies'] as Record<string, string> | undefined) ?? {});
      const meta = (family.manifest['peerDependenciesMeta'] as Record<string, { optional?: boolean }> | undefined) ?? {};
      expect(new Set(peers), family.name).toEqual(needed);
      for (const peer of peers) if (meta[peer]?.optional !== true) guilty.push(`${family.name}: peer ${peer} is not optional`);
    }
    // The closure: a format that extends another reaches what the other imports.
    const reach = (name: string, seen = new Set<string>()): Set<string> => {
      for (const dep of ALLOWED_IMPORTS[name] ?? []) {
        if (seen.has(dep)) continue;
        seen.add(dep);
        if (dep in ALLOWED_IMPORTS) reach(dep, seen);
      }
      return seen;
    };
    // What this proves for the light formats: peppol-ubl, and aeat-ubl
    // through it, never reach pdf-lib.
    expect(reach('aeat-ubl').has('pdf-lib')).toBe(false);
    expect(reach('peppol-ubl').size).toBe(0);
    expect(guilty).toEqual([]);
  });

  it('lets every family run its own tests, from its own directory', async () => {
    // A family is meant to be read, and run, outside this repository. `npm
    // test` in its directory has to run its tests and nothing else, which it
    // does only if the package carries a vitest configuration of its own:
    // without one the root configuration is found, whose patterns are written
    // from the repository root, and vitest exits non-zero having run no test.
    const guilty: string[] = [];
    for (const family of await families()) {
      const scripts = (family.manifest['scripts'] as Record<string, string> | undefined) ?? {};
      if (!scripts['test']) guilty.push(`${family.name}: no test script`);
      try {
        const config = await readFile(join(family.dir, 'vitest.config.ts'), 'utf8');
        if (!/include:\s*\[\s*'\*\/test\/\*\*\/\*\.test\.ts'/.test(config)) {
          guilty.push(`${family.name}: vitest.config.ts does not include the tests of its formats`);
        }
      } catch {
        guilty.push(`${family.name}: no vitest.config.ts of its own`);
      }
    }
    expect(guilty).toEqual([]);
  });

  it('declares no schema_min: the contract is the shape of the rows', async () => {
    const guilty: string[] = [];
    for (const family of await families()) {
      if ('schema_min' in family.manifest || 'schemaMin' in family.manifest) guilty.push(family.name);
    }
    expect(guilty).toEqual([]);
  });
});

describe('a former package name of a format', () => {
  it('only re-exports the subpath of its family, under the MIT licence', async () => {
    const exported = new Map<string, Set<string>>();
    for (const family of await families()) {
      exported.set(family.name, new Set(Object.keys((family.manifest['exports'] as Record<string, unknown>) ?? {})));
    }
    const guilty: string[] = [];
    for (const name of await subdirectories(deprecatedDir)) {
      const dir = join(deprecatedDir, name);
      const manifest = (await manifestOf(dir)) ?? {};
      if (manifest['name'] !== `@ekwo-ai/${name}`) guilty.push(`deprecated/${name}: named ${String(manifest['name'])}`);
      if (manifest['license'] !== 'MIT') guilty.push(`deprecated/${name}: not MIT`);
      if (!/MIT License/i.test(await readFile(join(dir, 'LICENSE'), 'utf8').catch(() => ''))) {
        guilty.push(`deprecated/${name}: no MIT LICENSE file`);
      }
      const dependencies = (manifest['dependencies'] as Record<string, string> | undefined) ?? {};
      const files = await tsFilesUnder(join(dir, 'src'));
      if (files.length === 0) guilty.push(`deprecated/${name}: no source`);
      for (const file of files) {
        const code = (await readFile(file, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').trim();
        const match = /^export \* from '(@ekwo-ai\/[a-z-]+)\/([a-z0-9/-]+)';$/.exec(code);
        if (match === null) {
          guilty.push(`deprecated/${name}/${relative(dir, file)}: does more than re-export one subpath`);
          continue;
        }
        const [, family, subpath] = match as unknown as [string, string, string];
        if (!subpath.startsWith(name) || !exported.get(family)?.has(`./${subpath}`)) {
          guilty.push(`deprecated/${name}: re-exports ${family}/${subpath}, which its family does not export`);
        }
        if (!(family in dependencies)) guilty.push(`deprecated/${name}: does not depend on ${family}`);
      }
    }
    expect(guilty).toEqual([]);
  });
});
