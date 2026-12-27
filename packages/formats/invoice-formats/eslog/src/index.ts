/**
 * A sales invoice or credit note as e-SLOG 2.0, the Slovenian standard of the
 * electronic invoice: the semantic model of EN 16931 with national extensions,
 * in the XML of UN/EDIFACT INVOIC D.01B.
 *
 * Give it a posted document as the books hold it — the header, the lines and
 * the VAT breakdown — and it writes the file, a name for it, and every rule
 * the file breaks. The model and the rules of the European standard are
 * `@ekwo-ai/invoice-formats/peppol-ubl`'s; the syntax, the national terms and
 * the bounds of the schema are here.
 *
 * The figures are the books' figures. One is worked out: the tax a buyer owes
 * under the domestic reverse charge (NBT-052), which no entry of the seller
 * holds. Sending the file is another matter, and this package does not.
 * Sources are in the README. It reads no database and knows no accounting.
 */

import {
  type Decimal,
  type DocumentModel,
  PeppolUblError,
  type PartyModel,
  ZERO,
  add,
  buildModel,
  filenameOf,
  formatDecimal,
  multiply,
  parseDecimal,
  roundXPath,
} from '../../peppol-ubl/src/index.js';
import { checkEslog } from './rules.js';
import type { Eslog, EslogInput, EslogOptions } from './types.js';
import { writeEslog } from './write.js';

export { PeppolUblError as EslogError } from '../../peppol-ubl/src/index.js';
export { SPECIFICATION_ID } from './write.js';
export type * from './types.js';

/** What the file says: the model of EN 16931, and the terms e-SLOG adds. */
export interface EslogModel extends DocumentModel {
  /** BT-32 and NBT-013: the number each party has for tax, whether or not it is one for VAT. */
  sellerTaxNumber: string | null;
  buyerTaxNumber: string | null;
  /** BT-6 and BT-111. */
  accounting: { currency: string; taxTotal: Decimal } | null;
  /** NBG-05: by rate, what the buyer owes tax on under the domestic reverse charge. */
  reverseCharge: { rate: Decimal; base: Decimal; tax: Decimal }[];
  /** The lines under it that say no rate. */
  reverseChargeWithoutRate: string[];
}

const compact = (value: string | null | undefined): string | null => {
  const folded = (value ?? '').replace(/[\s.]/g, '').toUpperCase();
  return folded === '' ? null : folded;
};

function decimal(value: string | number | null | undefined, what: string): Decimal | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = parseDecimal(value);
  if (parsed === null) throw new PeppolUblError(`${what} is not a number: ${String(value)}`);
  return parsed;
}

/**
 * A party identified for VAT writes its number twice, as a VAT identifier (VA)
 * and as a tax number (AHP); one that is not has a tax number alone, eight
 * digits without the prefix of a country. A document outside the scope of VAT
 * keeps the second of the two, where the standard wants the first left out.
 */
function identified(party: PartyModel, taxNumber: string | null): PartyModel {
  return {
    ...party,
    vatId: party.vatId !== null && /^\d/.test(party.vatId) ? null : party.vatId,
    taxSchemes: taxNumber === null ? [] : [{ companyId: taxNumber, schemeId: null, taxScheme: 'AHP' }],
  };
}

/** The lines the buyer owes the tax of, by the rate it is worked out at. */
function reverseCharge(input: EslogInput, model: DocumentModel): Pick<EslogModel, 'reverseCharge' | 'reverseChargeWithoutRate'> {
  const domestic = input.taxes.some((tax) => tax.tax_treatment === 'domestic_reverse_charge');
  const groups = new Map<string, { rate: Decimal; base: Decimal; tax: Decimal }>();
  const without: string[] = [];
  const rows = input.lines.filter((row) => (row.line_type ?? 'product') === 'product');
  model.lines.forEach((line, i) => {
    if (line.category !== 'AE') return;
    const rate = decimal(rows[i]?.reverse_charge_rate, `the reverse charge rate of line ${line.id}`);
    if (rate === null || rate.units <= 0n) {
      if (domestic) without.push(line.id);
      return;
    }
    const key = formatDecimal(rate);
    const base = add(groups.get(key)?.base ?? ZERO, line.netAmount);
    const exact = multiply(base, rate);
    groups.set(key, { rate, base, tax: roundXPath({ units: exact.units, scale: exact.scale + 2 }, 2) });
  });
  return { reverseCharge: [...groups.values()], reverseChargeWithoutRate: without };
}

function buildEslogModel(input: EslogInput, options: EslogOptions): EslogModel {
  const base = buildModel(input, options);
  const sellerTaxNumber = compact(input.header.seller_vat_number) ?? compact(options.sellerTaxNumber);
  const buyerTaxNumber = compact(input.header.buyer_vat_number) ?? compact(options.buyerTaxNumber);
  const accounting = options.accounting ?? null;
  return {
    ...base,
    seller: identified(base.seller, sellerTaxNumber),
    buyer: identified(base.buyer, buyerTaxNumber),
    sellerTaxNumber,
    buyerTaxNumber,
    accounting:
      accounting === null
        ? null
        : { currency: accounting.currency.toUpperCase(), taxTotal: decimal(accounting.taxTotal, 'the total VAT in the accounting currency') ?? ZERO },
    ...reverseCharge(input, base),
  };
}

/**
 * Writes the document.
 *
 * Throws an {@link EslogError} for what would make the file absurd: a document
 * that is not a sale, that was never numbered, that has no currency or no
 * line, an amount or a date that is not one. Everything else comes back as a
 * violation, beside a file that says what it was given.
 */
export function generateEslog(input: EslogInput, options: EslogOptions = {}): Eslog {
  const model = buildEslogModel(input, options);
  const { file, violations } = writeEslog(model);
  return { file, filename: filenameOf(model.number, model.kind), violations: [...checkEslog(model), ...violations] };
}
