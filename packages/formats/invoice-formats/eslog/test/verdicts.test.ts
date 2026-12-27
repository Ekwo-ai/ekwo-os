import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EslogError, generateEslog } from '../src/index.js';
import { CASES } from './fixtures/cases.js';

/**
 * What this package says of a document, against what the published schema said
 * of the file (`scripts/play-schema.mjs`) and what the case says it breaks of
 * the manual: those, no more and no fewer.
 */

const here = dirname(fileURLToPath(import.meta.url));
const recorded = JSON.parse(readFileSync(join(here, 'fixtures', 'verdicts.json'), 'utf8')) as { verdicts: Record<string, string[]> };
const written = (name: string) => {
  const found = CASES.find((each) => each.name === name);
  if (found === undefined) throw new Error(`no case ${name}`);
  return generateEslog(found.input, found.options);
};
/** The file without its layout, so that a segment is read as one string. */
const flat = (name: string): string => written(name).file.replace(/>\s+</g, '><');

describe('the verdict of the published schema', () => {
  it('was recorded for every case, and for nothing else', () => {
    expect(Object.keys(recorded.verdicts).sort()).toEqual(CASES.map((each) => each.name).sort());
  });

  for (const each of CASES) {
    it(`${each.name}: ${each.why}`, () => {
      const { violations } = generateEslog(each.input, each.options);
      const mine = [...new Set(violations.map((v) => v.code))].sort();
      expect(mine).toEqual([...(recorded.verdicts[each.name] ?? []), ...(each.breaks ?? [])].sort());
      if (each.name.startsWith('broken-')) expect(mine).not.toEqual([]);
      else expect(mine).toEqual([]);
    });
  }
});

describe('what e-SLOG says in its own way', () => {
  it('names a party identified for VAT twice, and one that is not by its tax number alone', () => {
    expect(flat('invoice')).toContain('<D_1153>VA</D_1153><D_1154>SI99999999</D_1154>');
    expect(flat('invoice')).toContain('<D_1153>AHP</D_1153><D_1154>SI99999999</D_1154>');
    expect(flat('invoice-small-business')).not.toContain('<D_1153>VA</D_1153>');
    expect(flat('invoice-small-business')).toContain('<D_1153>AHP</D_1153><D_1154>99999999</D_1154>');
    expect(flat('invoice-small-business')).toContain('<D_1153>AHP</D_1153><D_1154>88888888</D_1154>');
  });

  it('keeps the tax number of a party identified for VAT on a document outside its scope', () => {
    const found = CASES.find((each) => each.name === 'invoice-small-business');
    const { file, violations } = generateEslog({ ...found!.input, header: { ...found!.input.header, seller_vat_number: 'SI99999999' } }, found!.options);
    expect(violations).toEqual([]);
    expect(file).not.toContain('<D_1153>VA</D_1153>');
    expect(file).toContain('<D_1154>SI99999999</D_1154>');
  });

  it('states the base and the tax the buyer owes, outside the total of the VAT', () => {
    const file = flat('invoice-construction');
    expect(file).toContain(
      '<C_C241><D_5153>OTH</D_5153></C_C241><C_C243><D_5278>22</D_5278></C_C243></S_TAX>' +
        '<S_MOA><C_C516><D_5025>125</D_5025><D_5004>1000.00</D_5004></C_C516></S_MOA><S_MOA><C_C516><D_5025>124</D_5025><D_5004>220.00</D_5004>',
    );
    expect(file).toContain('<D_5025>176</D_5025><D_5004>0.00</D_5004>');
    expect(flat('invoice-services-abroad')).not.toContain('<D_5153>OTH</D_5153>');
  });

  it('files a structured reference apart from a sentence', () => {
    expect(flat('invoice')).toContain('<D_1153>PQ</D_1153><D_1154>SI00 2026-0001</D_1154>');
    expect(flat('invoice')).not.toContain('<D_4451>PMD</D_4451>');
    expect(flat('invoice-small-business')).toContain('<D_4451>PMD</D_4451><C_C108><D_4440>Račun 2026-0001</D_4440>');
  });

  it('keeps every word of a long text, and the line breaks of a note', () => {
    const parts = [...flat('invoice-long-text').matchAll(/<D_4440(?:_\d)?>(pogoj[^<]*)</g)].map((match) => match[1] as string);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join(' ')).toBe(Array.from({ length: 120 }, (_, i) => `pogoj ${i + 1}`).join(' '));
    expect(written('invoice').file).toContain('<D_4440>Prva vrstica &amp; &lt;druga&gt;&#10;Tretja vrstica</D_4440>');
  });

  it('gives the message the end of a number it has no room for, and the invoice all of it', () => {
    expect(flat('invoice-long-number')).toContain('<D_0062>NA/2026/000001</D_0062>');
    expect(flat('invoice-long-number')).toContain('<D_1004>PODRUZNICA-LJUBLJANA/2026/000001</D_1004>');
  });

  it('names the line a schema bound is broken on', () => {
    expect(written('broken-price').violations).toMatchObject([{ code: 'D_5118', line: '10' }]);
  });

  it('refuses a purchase', () => {
    const [first] = CASES;
    expect(() => generateEslog({ ...first!.input, header: { ...first!.input.header, doc_type: 'purchase_invoice' } })).toThrow(EslogError);
  });
});
