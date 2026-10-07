/**
 * `company_registry` in `pack.json` — where a company of the country is
 * registered, how it is identified, whether its annual accounts are public
 * and how the register can be read by a machine.
 *
 * It is reference data. Nothing in the ledger posts from it, nothing in the
 * seed is written from it, and a pack that omits it compiles as before. What
 * it gives a reader is the answer to "which number identifies this company,
 * and where do I check it" for every country, from the same file that says
 * how that country's taxes are booked.
 *
 * The discipline is the one every other part of a pack keeps, with one more
 * field to keep it honest: **a fact nobody confirmed is left out, and its
 * path is written in `unconfirmed`**. A field that is absent and listed is
 * unknown; a field that is absent and not listed does not apply. Every block
 * names the register entries its facts were read in.
 *
 * The shape is the published schema's job (`packs/schema/pack.1.json`). What
 * the schema cannot say is checked here: a pattern that compiles, a path that
 * is not both filled and unconfirmed, a register key that resolves (in
 * `read.ts`, with every other reference), and a pack of the European Union
 * that says what the law of the European Union adds to its register.
 */

import type { Issue } from './schema.js';
import type { PackCertification } from './read.js';

/** One block of the section: its facts, and the register keys they were read in. */
interface Sourced {
  note: string | null;
  sources: string[];
}

export interface PackRegistryAuthority extends Sourced {
  name: string;
  name_en: string | null;
  level: 'national' | 'subnational' | 'national_and_subnational' | null;
  website: string | null;
}

export interface PackRegistryIdentifier extends Sourced {
  name: string;
  name_en: string | null;
  pattern: string | null;
  check_digit: string | null;
  iso6523_icd: string | null;
  peppol_eas: string | null;
  gleif_ra: string[];
}

export interface PackRegistryAccounts extends Sourced {
  filed: boolean;
  filed_with: string | null;
  who_files: string | null;
  public_access: 'free' | 'paid' | 'restricted' | 'not_public' | null;
}

export interface PackRegistryAccess extends Sourced {
  open_data: boolean | null;
  open_data_url: string | null;
  api: 'none' | 'free' | 'key' | 'paid' | null;
  api_url: string | null;
  licence: string | null;
}

export interface PackRegistryEuropeanUnion extends Sourced {
  bris: boolean | null;
  high_value_datasets: boolean | null;
}

export interface PackCompanyRegistry {
  certification: PackCertification;
  authority: PackRegistryAuthority;
  identifier: PackRegistryIdentifier | null;
  annual_accounts: PackRegistryAccounts | null;
  access: PackRegistryAccess | null;
  european_union: PackRegistryEuropeanUnion | null;
  /** Paths somebody looked for and could not confirm. */
  unconfirmed: string[];
}

type Raw = Record<string, unknown>;

const text = (raw: Raw, key: string): string | null => (typeof raw[key] === 'string' ? (raw[key] as string) : null);
const flag = (raw: Raw, key: string): boolean | null => (typeof raw[key] === 'boolean' ? (raw[key] as boolean) : null);
const sourced = (raw: Raw): Sourced => ({
  note: text(raw, 'note'),
  sources: Array.isArray(raw['sources']) ? (raw['sources'] as string[]) : [],
});
const block = (raw: Raw, key: string): Raw | null =>
  raw[key] !== null && typeof raw[key] === 'object' ? (raw[key] as Raw) : null;

/** The section as the manifest writes it, with every optional field made explicit. */
export function normaliseCompanyRegistry(raw: Raw): PackCompanyRegistry {
  const authority = block(raw, 'authority') ?? {};
  const identifier = block(raw, 'identifier');
  const accounts = block(raw, 'annual_accounts');
  const access = block(raw, 'access');
  const union = block(raw, 'european_union');
  return {
    certification: (block(raw, 'certification') as PackCertification | null) ?? { status: 'community' },
    authority: {
      ...sourced(authority),
      name: text(authority, 'name') ?? '',
      name_en: text(authority, 'name_en'),
      level: text(authority, 'level') as PackRegistryAuthority['level'],
      website: text(authority, 'website'),
    },
    identifier:
      identifier === null
        ? null
        : {
            ...sourced(identifier),
            name: text(identifier, 'name') ?? '',
            name_en: text(identifier, 'name_en'),
            pattern: text(identifier, 'pattern'),
            check_digit: text(identifier, 'check_digit'),
            iso6523_icd: text(identifier, 'iso6523_icd'),
            peppol_eas: text(identifier, 'peppol_eas'),
            gleif_ra: Array.isArray(identifier['gleif_ra']) ? (identifier['gleif_ra'] as string[]) : [],
          },
    annual_accounts:
      accounts === null
        ? null
        : {
            ...sourced(accounts),
            filed: flag(accounts, 'filed') ?? false,
            filed_with: text(accounts, 'filed_with'),
            who_files: text(accounts, 'who_files'),
            public_access: text(accounts, 'public_access') as PackRegistryAccounts['public_access'],
          },
    access:
      access === null
        ? null
        : {
            ...sourced(access),
            open_data: flag(access, 'open_data'),
            open_data_url: text(access, 'open_data_url'),
            api: text(access, 'api') as PackRegistryAccess['api'],
            api_url: text(access, 'api_url'),
            licence: text(access, 'licence'),
          },
    european_union:
      union === null
        ? null
        : { ...sourced(union), bris: flag(union, 'bris'), high_value_datasets: flag(union, 'high_value_datasets') },
    unconfirmed: Array.isArray(raw['unconfirmed']) ? (raw['unconfirmed'] as string[]) : [],
  };
}

/** Whether the field a path of `unconfirmed` names is filled in the section. */
function filled(section: PackCompanyRegistry, path: string): boolean {
  const [name, field] = path.split('.') as [string, string | undefined];
  const value = (section as unknown as Record<string, unknown>)[name];
  if (value === null || value === undefined) return false;
  if (field === undefined) return true;
  const inner = (value as Record<string, unknown>)[field];
  if (Array.isArray(inner)) return inner.length > 0;
  return inner !== null && inner !== undefined;
}

/** What the schema cannot say about the section. */
export function companyRegistryReferences(section: PackCompanyRegistry | null, zones: string[]): Issue[] {
  if (section === null) return [];
  const issues: Issue[] = [];
  const where = 'pack.json company_registry';

  const pattern = section.identifier?.pattern ?? null;
  if (pattern !== null) {
    if (!pattern.startsWith('^') || !pattern.endsWith('$')) {
      issues.push({
        path: `${where}.identifier.pattern`,
        message: 'is not anchored; write ^…$ so that it says what a whole identifier looks like',
      });
    }
    try {
      new RegExp(pattern, 'u');
    } catch (error) {
      issues.push({
        path: `${where}.identifier.pattern`,
        message: `does not compile: ${(error as Error).message}`,
      });
    }
  }

  const authorities = section.identifier?.gleif_ra ?? [];
  if (new Set(authorities).size !== authorities.length) {
    issues.push({ path: `${where}.identifier.gleif_ra`, message: 'names one registration authority twice' });
  }

  for (const path of section.unconfirmed) {
    if (filled(section, path)) {
      issues.push({
        path: `${where}.unconfirmed`,
        message: `${path} is listed as unconfirmed and the section fills it; a fact is either read in a source or left out`,
      });
    }
  }

  // The register of a Member State is one of an interconnected set, and its
  // company data is a high-value dataset: both are facts of the zone, and a
  // pack of the zone says them or says it could not confirm them.
  if (zones.includes('european-union') && section.european_union === null) {
    issues.push({
      path: `${where}.european_union`,
      message:
        'is absent from a pack of the zone european-union; say whether the register is interconnected ' +
        'through BRIS and whether Implementing Regulation (EU) 2023/138 reaches it',
    });
  }

  return issues;
}

/** Every place the section names a register key, for the check that each one resolves. */
export function companyRegistrySources(section: PackCompanyRegistry | null): { path: string; source: string }[] {
  if (section === null) return [];
  const blocks: [string, Sourced | null][] = [
    ['authority', section.authority],
    ['identifier', section.identifier],
    ['annual_accounts', section.annual_accounts],
    ['access', section.access],
    ['european_union', section.european_union],
  ];
  return blocks.flatMap(([name, value]) =>
    (value?.sources ?? []).map((source) => ({ path: `pack.json company_registry.${name}`, source })),
  );
}
