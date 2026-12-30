import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { validateXML } from 'xmllint-wasm';
import { generateSelfBilling } from '../src/index.js';
import { CASES } from './fixtures/cases.js';

/** Every file against the UBL 2.1 schemas `peppol-ubl` keeps, unmodified, for its own tests. */

const xsd = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'peppol-ubl', 'test', 'xsd');
const common = readdirSync(join(xsd, 'common'))
  .filter((name) => name.endsWith('.xsd'))
  .map((name) => ({ fileName: `common/${name}`, contents: readFileSync(join(xsd, 'common', name), 'utf8') }));

describe('against the UBL 2.1 schemas OASIS publishes', () => {
  for (const each of CASES) {
    it(each.name, async () => {
      const main = each.input.header.doc_type === 'purchase_invoice' ? 'UBL-Invoice-2.1.xsd' : 'UBL-CreditNote-2.1.xsd';
      const { valid, errors } = await validateXML({
        xml: [{ fileName: 'document.xml', contents: generateSelfBilling(each.input, each.options).file }],
        schema: [{ fileName: `maindoc/${main}`, contents: readFileSync(join(xsd, 'maindoc', main), 'utf8') }],
        preload: common,
      });
      expect({ valid, errors: errors.map((error) => error.message) }).toEqual({ valid: true, errors: [] });
    });
  }
});
