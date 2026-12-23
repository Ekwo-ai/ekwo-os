import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { validateXML } from 'xmllint-wasm';
import { FR_EREPORTING } from '../src/index.js';
import { input } from './fixtures.js';
import { PAYMENTS, TRANSACTIONS } from './period.js';

/**
 * The published schema, and what it says of the files this package writes.
 * The files under `xsd/` are the DGFiP's, unmodified — see `xsd/README.md`.
 * They import one another by file name, so they validate offline as they are.
 */

const here = join(dirname(fileURLToPath(import.meta.url)), 'xsd');
const read = (name: string) => ({ fileName: name, contents: readFileSync(join(here, name), 'utf8') });

async function validate(xml: string): Promise<{ valid: boolean; errors: string[] }> {
  const result = await validateXML({
    xml: [{ fileName: 'report.xml', contents: xml }],
    schema: [read('ereporting.xsd')],
    preload: [read('report.xsd'), read('transaction.xsd'), read('payment.xsd'), read('parametre.xsd')],
  });
  return { valid: result.valid, errors: result.errors.map((error) => error.message) };
}

describe('against ereporting.xsd, as the DGFiP publishes it', () => {
  const files = [...FR_EREPORTING.report(TRANSACTIONS).files, ...FR_EREPORTING.report(PAYMENTS).files];

  it('writes the three files of the period', () => {
    expect(files.map((f) => `${f.data}/${f.role}`)).toEqual(['transactions/SE', 'transactions/BY', 'payments/SE']);
  });

  it.each(files.map((f) => [f.filename, f] as const))('%s is valid, and breaks no rule', async (_, file) => {
    expect(file.violations).toEqual([]);
    expect(await validate(file.content)).toEqual({ valid: true, errors: [] });
  });

  it('refuses, like the violations, a file missing what the books do not hold', async () => {
    const [file] = FR_EREPORTING.report({ ...TRANSACTIONS, documents: TRANSACTIONS.documents.slice(3, 4).map((d) => ({ ...d, taxes: [] })) }).files;
    expect(file!.violations.map((v) => v.code)).toContain('xsd:TG-23');
    expect((await validate(file!.content)).valid).toBe(false);
  });

  it('writes a text to escape as text', async () => {
    const [file] = FR_EREPORTING.report(input({ documents: [{ ...TRANSACTIONS.documents[0]!, header: { ...TRANSACTIONS.documents[0]!.header, seller_legal_name: 'Dupont & Fils <SAS>' } }] })).files;
    expect(file!.content).toContain('<Name>Dupont &amp; Fils &lt;SAS&gt;</Name>');
    expect(await validate(file!.content)).toEqual({ valid: true, errors: [] });
  });
});
