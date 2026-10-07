import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describePack, readPack } from '../packages/cli/src/index.js';
import { allPacks, packsRoot } from './helpers/packs.js';

// The `company_registry` section of a pack: where a company of the country is
// registered, how it is identified, whether its accounts are public and how
// the register is read by a machine.
//
// Every country from the start: the first test refuses a country pack of this
// checkout that leaves the section out. The refusals are tried on a copy of
// whichever pack carries a section of the zone european-union with an
// identifier pattern, broken one way at a time. Nothing here names a country.

type Section = Record<string, unknown> & {
  certification: { status: string; sources?: Record<string, unknown>[] };
  authority: Record<string, unknown> & { sources: string[] };
  identifier?: Record<string, unknown> & { sources: string[]; gleif_ra?: string[] };
  european_union?: Record<string, unknown>;
  unconfirmed?: string[];
};

const source = allPacks.find(
  (pack) =>
    pack.zones.includes('european-union') &&
    pack.companyRegistry?.identifier?.pattern != null &&
    (pack.companyRegistry?.identifier?.gleif_ra.length ?? 0) > 0,
);
if (source === undefined) throw new Error('no pack carries a company_registry section with everything the refusals are tried on');

const withSection = allPacks.filter((pack) => pack.companyRegistry !== null);

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ekwo-company-registry-'));
  await cp(join(packsRoot, 'schema'), join(dir, 'schema'), { recursive: true });
  await cp(source.dir, join(dir, source.slug), { recursive: true });
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const manifestPath = (): string => join(dir, source.slug, 'pack.json');

/** Reads the copy with its section changed, and gives back what the reader said. */
async function broken(change: (section: Section) => void): Promise<string> {
  const original = await readFile(manifestPath(), 'utf8');
  const manifest = JSON.parse(original) as { company_registry: Section };
  change(manifest.company_registry);
  await writeFile(manifestPath(), JSON.stringify(manifest), 'utf8');
  try {
    await readPack(source!.slug, dir);
    return 'accepted';
  } catch (error) {
    return (error as Error).message;
  } finally {
    await writeFile(manifestPath(), original, 'utf8');
  }
}

describe('a company_registry section', () => {
  it('names, in every block, register entries the pack carries', () => {
    for (const pack of withSection) {
      const section = pack.companyRegistry!;
      const keys = new Set(pack.sources.map((entry) => entry.key));
      const blocks = [
        section.authority,
        section.identifier,
        section.annual_accounts,
        section.access,
        section.european_union,
      ].filter((block) => block !== null);
      for (const block of blocks) {
        expect(block!.sources.length, `${pack.slug}`).toBeGreaterThan(0);
        for (const key of block!.sources) expect(keys.has(key), `${pack.slug} ${key}`).toBe(true);
      }
    }
  });

  it('carries an identifier pattern that matches nothing but a whole identifier', () => {
    for (const pack of withSection) {
      const pattern = pack.companyRegistry!.identifier?.pattern;
      if (pattern == null) continue;
      expect(pattern.startsWith('^') && pattern.endsWith('$'), pack.slug).toBe(true);
      expect(() => new RegExp(pattern, 'u')).not.toThrow();
    }
  });

  it('says, for a pack of the zone european-union, what the law of that zone adds to the register', () => {
    for (const pack of withSection.filter((p) => p.zones.includes('european-union'))) {
      expect(pack.companyRegistry!.european_union, pack.slug).not.toBeNull();
    }
  });

  it('reaches the description of the pack', () => {
    expect(describePack(source).companyRegistry).toEqual(source.companyRegistry);
  });

  it('refuses a block that names a source the register does not carry', async () => {
    const said = await broken((section) => {
      section.authority.sources = ['cr-nowhere'];
    });
    expect(said).toMatch(/company_registry\.authority: names the source cr-nowhere/);
  });

  it('refuses a pattern that is not anchored, and one that does not compile', async () => {
    expect(
      await broken((section) => {
        section.identifier!['pattern'] = '[0-9]+';
      }),
    ).toMatch(/identifier\.pattern: is not anchored/);
    expect(
      await broken((section) => {
        section.identifier!['pattern'] = '^([0-9]$';
      }),
    ).toMatch(/identifier\.pattern: does not compile/);
  });

  it('refuses a fact that is both filled and listed as unconfirmed', async () => {
    const said = await broken((section) => {
      section.unconfirmed = [...(section.unconfirmed ?? []), 'identifier.pattern'];
    });
    expect(said).toMatch(/identifier\.pattern is listed as unconfirmed and the section fills it/);
  });

  it('refuses a pack of the zone european-union that leaves its block out', async () => {
    const said = await broken((section) => {
      delete section.european_union;
    });
    expect(said).toMatch(/company_registry\.european_union: is absent from a pack of the zone european-union/);
  });

  it('refuses a registration authority named twice, and a code that is not one', async () => {
    expect(
      await broken((section) => {
        const first = section.identifier!.gleif_ra![0]!;
        section.identifier!.gleif_ra = [first, first];
      }),
    ).toMatch(/names one registration authority twice/);
    expect(
      await broken((section) => {
        section.identifier!.gleif_ra = ['RA25'];
      }),
    ).toMatch(/does not match/);
  });

  it('refuses a section with no authority', async () => {
    const said = await broken((section) => {
      delete (section as Record<string, unknown>)['authority'];
    });
    expect(said).toMatch(/company_registry/);
  });
});
