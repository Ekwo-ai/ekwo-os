/**
 * What is asked of the document, beyond what the schema bounds.
 *
 * e-SLOG 2.0 publishes a schema and a manual, and no Schematron. The rules of
 * its semantic model are those of EN 16931, which
 * `@ekwo-ai/invoice-formats/peppol-ubl` re-reads: they are kept under their
 * identifiers, without those of Peppol and of the UBL binding. The terms the
 * manual makes mandatory are below, each reported under the term it is about.
 */

import { type Violation, check, formatDecimal, significantScale } from '../../peppol-ubl/src/index.js';
import type { EslogModel } from './index.js';

/** The groups of the VAT breakdown the schema has room for (`G_SG52`), those of the reverse charge among them. */
const MOST_GROUPS = 10;

export function checkEslog(model: EslogModel): Violation[] {
  const out = check(model).filter((each) => !/^(PEPPOL|UBL)-/.test(each.code));

  // The rule of the standard, which `check()` reports under the UBL binding.
  if (significantScale(model.taxTotal) > 2) {
    out.push({ code: 'BR-DEC-13', message: `The total VAT, ${formatDecimal(model.taxTotal)}, has more than two decimals.` });
  }
  // EN 16931 takes a tax number in place of a VAT identifier here (BR-S-02,
  // BR-AE-02); e-SLOG writes both for a seller identified for VAT.
  const taxed = model.lines.some((line) => line.category === 'S' || line.category === 'AE');
  if (taxed && model.seller.vatId === null && model.sellerTaxNumber !== null) {
    out.push({
      code: 'BT-31',
      message: `The seller supplies under VAT and ${model.sellerTaxNumber} is a tax number alone: its VAT identifier starts with the prefix of its country.`,
    });
  }
  if (model.buyerTaxNumber === null) {
    out.push({ code: 'NBT-013', message: 'The buyer has no tax number, with or without the prefix of a VAT identifier, and e-SLOG makes it mandatory.' });
  }
  for (const line of model.reverseChargeWithoutRate) {
    out.push({
      code: 'NBT-053',
      message: 'The buyer owes the tax of this line, and nothing says at what rate: the invoice states the base and the tax due by rate (reverse_charge_rate).',
      line,
    });
  }
  for (const { category, reason, reasonCode } of model.subtotals) {
    if (reason === null && reasonCode !== null) {
      out.push({ code: 'BT-120', message: `The VAT group ${category ?? '?'} gives the code ${reasonCode} and no sentence, and e-SLOG writes the code beside a sentence.` });
    }
  }
  const groups = model.subtotals.length + model.reverseCharge.length;
  if (groups > MOST_GROUPS) {
    out.push({ code: 'G_SG52', message: `The VAT breakdown has ${groups} groups, and the schema has room for ${MOST_GROUPS}.` });
  }
  return out;
}
