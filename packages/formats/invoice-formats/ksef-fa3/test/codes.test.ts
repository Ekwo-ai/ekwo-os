import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CATEGORY_CODES, FORMA_PLATNOSCI, GROUPS, KODY_KRAJOW_UE, PAYMENT_MEANS, STAWKA_PODATKU, TREATMENT_CODES } from '../src/index.js';

/**
 * The code lists of `src/codes.ts`, read again from the schema kept under
 * `test/xsd/`: a list here is the schema's, value for value and description
 * for description.
 */

const here = dirname(fileURLToPath(import.meta.url));
const schema = readFileSync(join(here, 'xsd', 'schemat.xsd'), 'utf8');

/** The enumeration of a simple type of the schema, each value with its documentation. */
function enumeration(type: string): Record<string, string> {
  const block = new RegExp(`<xsd:simpleType name="${type}">([\\s\\S]*?)</xsd:simpleType>`).exec(schema)?.[1] ?? '';
  const out: Record<string, string> = {};
  for (const match of block.matchAll(/<xsd:enumeration value="([^"]*)"\s*(?:\/>|>([\s\S]*?)<\/xsd:enumeration>)/g)) {
    const doc = /<xsd:documentation>([\s\S]*?)<\/xsd:documentation>/.exec(match[2] ?? '')?.[1] ?? '';
    out[match[1] as string] = doc.replace(/\s+/g, ' ').trim();
  }
  return out;
}

describe('the code lists, against the schema', () => {
  it('TStawkaPodatku is the rate codes of P_12', () => {
    expect(STAWKA_PODATKU).toEqual(enumeration('TStawkaPodatku'));
  });

  it('TFormaPlatnosci is the forms of payment', () => {
    expect(FORMA_PLATNOSCI).toEqual(enumeration('TFormaPlatnosci'));
  });

  it('TKodyKrajowUE is the VAT prefixes of the Member States', () => {
    expect([...KODY_KRAJOW_UE]).toEqual(Object.keys(enumeration('TKodyKrajowUE')));
  });

  it('maps every payment means, treatment and category to a code the schema has', () => {
    for (const code of Object.values(PAYMENT_MEANS)) expect(FORMA_PLATNOSCI[code], code).toBeDefined();
    for (const code of [...Object.values(TREATMENT_CODES), ...Object.values(CATEGORY_CODES)]) expect(STAWKA_PODATKU[code], code).toBeDefined();
  });

  it('puts every rate code it writes in one group of totals, and each group is an element of the schema', () => {
    const grouped = GROUPS.flatMap((group) => group.codes);
    expect(new Set(grouped).size).toBe(grouped.length);
    for (const code of grouped) expect(STAWKA_PODATKU[code], code).toBeDefined();
    for (const group of GROUPS) {
      expect(schema, group.group).toContain(`<xsd:element name="P_13_${group.group}"`);
      if (group.charged) expect(schema, group.group).toContain(`<xsd:element name="P_14_${group.group}"`);
    }
  });
});

const peppol = join(here, '..', '..', 'peppol-ubl');

describe.runIf(existsSync(join(peppol, 'src', 'decimal.ts')))('the file this module shares with the Peppol module', () => {
  it('decimal.ts is the same, byte for byte', () => {
    // A format imports no other, so it holds a copy, and this keeps the copy honest.
    expect(readFileSync(join(here, '..', 'src', 'decimal.ts'), 'utf8')).toBe(readFileSync(join(peppol, 'src', 'decimal.ts'), 'utf8'));
  });
});
