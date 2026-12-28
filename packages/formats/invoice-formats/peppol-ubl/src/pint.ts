/**
 * What every specification of Peppol International (PINT) shares.
 *
 * PINT publishes one Schematron under all of its national specifications
 * (`ibr-*`), and each country one of its own beside it. Most of the shared one
 * says of PINT what a rule of EN 16931 says of the standard: `check()` reads
 * those, and {@link PINT_RULES} gives them the identifier PINT publishes them
 * under. A writer of a national specification adds the names its country gives
 * the others, and the rules nobody else has.
 */

import { type Decimal, ZERO, compare, formatDecimal, significantScale } from './decimal.js';
import type { DocumentModel, PartyModel } from './model.js';
import { check } from './rules.js';
import type { Violation } from './types.js';

/** The identifiers of the rules that ask what a rule of the standard asks, by the identifier of that rule. */
export type RuleNames = Readonly<Record<string, string | readonly string[]>>;

/** A rule of EN 16931 or of Peppol, by the identifier of the shared PINT rule that asks the same thing. */
export const PINT_RULES: Readonly<Record<string, string>> = {
  'BR-06': 'ibr-006',
  'BR-07': 'ibr-007',
  'BR-08': 'ibr-008',
  'BR-09': 'ibr-009',
  'BR-10': 'ibr-010',
  'BR-11': 'ibr-011',
  'BR-22': 'ibr-022',
  'BR-23': 'ibr-023',
  'BR-25': 'ibr-025',
  'BR-26': 'ibr-026',
  'BR-27': 'ibr-027',
  'BR-28': 'ibr-028',
  'BR-57': 'ibr-057',
  'BR-62': 'ibr-062',
  'BR-63': 'ibr-063',
  'BR-CL-03': 'ibr-cl-03',
  'BR-CL-04': 'ibr-cl-04',
  'BR-CL-11': 'ibr-cl-11',
  'BR-CL-14': 'ibr-cl-14',
  'BR-CL-23': 'ibr-cl-23',
  'BR-CL-25': 'ibr-cl-25',
  'BR-CO-10': 'ibr-co-10',
  'BR-CO-14': 'ibr-co-14',
  'BR-CO-15': 'ibr-co-15',
  'BR-CO-16': 'ibr-co-16',
  'BR-CO-26': 'ibr-co-26',
  'BR-DEC-12': 'ibr-123',
  'BR-DEC-14': 'ibr-125',
  'BR-DEC-18': 'ibr-091',
  'PEPPOL-COMMON-R040': 'ibr-068',
  'PEPPOL-COMMON-R043': 'ibr-113',
  'PEPPOL-EN16931-R010': 'ibr-080',
  'PEPPOL-EN16931-R020': 'ibr-081',
  // Said by the package itself, for lack of a rule: what the books gave and the file has no place for.
  'payment-means-missing': 'payment-means-missing',
};

/**
 * The rules of the standard a document breaks, under the names PINT and one
 * country give them. A rule neither of them has is left out: it is not a rule
 * of the specification.
 */
export function checkUnderPint(model: DocumentModel, national: RuleNames): Violation[] {
  return check(model).flatMap((each) =>
    [PINT_RULES[each.code] ?? [], national[each.code] ?? []].flat().map((code) => ({ ...each, code })),
  );
}

/** `u:abn` of the shared Schematron: the check digits of an Australian Business Number. */
function validAbn(value: string): boolean {
  if (!/^\d{11}$/.test(value)) return false;
  const weights = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  return weights.reduce((total, weight, i) => total + weight * (Number(value[i]) - (i === 0 ? 1 : 0)), 0) % 89 === 0;
}

/** The rules of the shared Schematron no rule of the standard asks. */
export function sharedPintRules(model: DocumentModel): Violation[] {
  const out: Violation[] = [];
  const rule = (broken: boolean, code: string, message: string): void => {
    if (broken) out.push({ code, message });
  };
  const numbers = (party: PartyModel, who: string): void => {
    const { endpoint, legalId, legalIdScheme } = party;
    rule(
      endpoint?.scheme === '0151' && !validAbn(endpoint.id),
      'ibr-120',
      `The electronic address of the ${who} is given as an Australian Business Number and ${endpoint?.id ?? ''} is not one: eleven digits, of which two are check digits.`,
    );
    rule(
      legalId !== null && legalIdScheme === '0151' && !validAbn(legalId),
      'ibr-120',
      `${legalId ?? ''} is not the Australian Business Number of the ${who}: eleven digits, of which two are check digits.`,
    );
  };
  numbers(model.seller, 'seller');
  numbers(model.buyer, 'buyer');
  rule(
    model.kind === 'Invoice' && significantScale(model.taxTotal) > 2,
    'ibr-124',
    `The total tax, ${formatDecimal(model.taxTotal)}, has more than two decimals (IBT-110).`,
  );
  const accounting = model.taxCurrency;
  if (accounting !== undefined) {
    rule(
      compare(accounting.taxTotal, ZERO) * compare(model.taxTotal, ZERO) < 0,
      'ibr-084',
      `The tax is ${formatDecimal(model.taxTotal, 2)} ${model.currency} and ${formatDecimal(accounting.taxTotal, 2)} ${accounting.currency}: one charges and the other gives back (IBT-110, IBT-111).`,
    );
  }
  return out;
}

/**
 * `a ÷ b` to `places` decimals, half away from zero, in exact arithmetic: an
 * amount of a document in the currency of the books, where a specification
 * asks for one the books do not hold.
 */
export function divide(a: Decimal, b: Decimal, places: number): Decimal {
  const numerator = a.units * 10n ** BigInt(b.scale + places);
  const denominator = b.units * 10n ** BigInt(a.scale);
  const negative = numerator < 0n;
  const units = (2n * (negative ? -numerator : numerator) + denominator) / (2n * denominator);
  return { units: negative ? -units : units, scale: places };
}
