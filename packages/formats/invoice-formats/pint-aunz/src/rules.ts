/**
 * The published rules, re-read against what is about to be written.
 *
 * PINT A-NZ comes with two Schematrons: the rules every PINT shares (`ibr-*`)
 * and those of Australia and New Zealand (`aligned-*`). Most of both say of
 * PINT what a rule of EN 16931 says of the standard; those are read by
 * `peppol-ubl`'s `check()` and named here by the identifier PINT publishes
 * them under ({@link FROM_THE_STANDARD}). The others are below, each under its
 * own.
 *
 * `test/verdicts.test.ts` holds this file to what the published Schematrons
 * said of every committed file.
 */

import {
  type Decimal,
  type DocumentModel,
  type PartyModel,
  type SubtotalModel,
  type Violation,
  ZERO,
  abs,
  check,
  compare,
  equal,
  formatDecimal,
  isZero,
  multiply,
  roundXPath,
  significantScale,
  subtract,
  sum,
} from '../../peppol-ubl/src/index.js';

/** A rule of EN 16931 or of Peppol, by the identifier of the PINT rule that asks the same thing. */
const FROM_THE_STANDARD: Readonly<Record<string, string>> = {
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
  'BR-47': 'aligned-ibrp-047-aunz',
  'BR-48': 'aligned-ibrp-048-aunz',
  'BR-57': 'ibr-057',
  'BR-61': 'aligned-ibrp-018',
  'BR-62': 'ibr-062',
  'BR-63': 'ibr-063',
  'BR-CL-03': 'ibr-cl-03',
  'BR-CL-04': 'ibr-cl-04',
  'BR-CL-11': 'ibr-cl-11',
  'BR-CL-14': 'ibr-cl-14',
  'BR-CL-16': 'ibr-cl-16',
  'BR-CL-23': 'ibr-cl-23',
  'BR-CL-25': 'ibr-cl-25',
  'BR-CO-04': 'aligned-ibrp-050-aunz',
  'BR-CO-10': 'ibr-co-10',
  'BR-CO-14': 'ibr-co-14',
  'BR-CO-15': 'ibr-co-15',
  'BR-CO-16': 'ibr-co-16',
  'BR-CO-18': 'aligned-ibrp-021',
  'BR-CO-25': 'aligned-ibrp-061',
  'BR-CO-26': 'ibr-co-26',
  'BR-DEC-12': 'ibr-123',
  'BR-DEC-14': 'ibr-125',
  'BR-DEC-18': 'ibr-091',
  'UBL-DT-01': 'aligned-ibrp-005',
  'PEPPOL-COMMON-R040': 'ibr-068',
  'PEPPOL-COMMON-R043': 'ibr-113',
  'PEPPOL-EN16931-R003': 'aligned-ibrp-003',
  'PEPPOL-EN16931-R010': 'ibr-080',
  'PEPPOL-EN16931-R020': 'ibr-081',
  'PEPPOL-EN16931-R054': 'aligned-ibrp-022',
  'PEPPOL-EN16931-R120': 'aligned-ibrp-053',
  'BR-S-01': 'aligned-ibrp-s-01-aunz',
  'BR-S-05': 'aligned-ibrp-s-05-aunz',
  'BR-S-10': 'aligned-ibrp-s-10-aunz',
  'BR-Z-01': 'aligned-ibrp-z-01-aunz',
  'BR-Z-05': 'aligned-ibrp-z-05-aunz',
  'BR-Z-08': 'aligned-ibrp-z-08-aunz',
  'BR-Z-09': 'aligned-ibrp-z-09-aunz',
  'BR-Z-10': 'aligned-ibrp-z-10-aunz',
  'BR-E-01': 'aligned-ibrp-e-01-aunz',
  'BR-E-05': 'aligned-ibrp-e-05-aunz',
  'BR-E-08': 'aligned-ibrp-e-08-aunz',
  'BR-E-09': 'aligned-ibrp-e-09-aunz',
  'BR-G-01': 'aligned-ibrp-g-01-aunz',
  'BR-G-05': 'aligned-ibrp-g-05-aunz',
  'BR-G-08': 'aligned-ibrp-g-08-aunz',
  'BR-G-09': 'aligned-ibrp-g-09-aunz',
  'BR-O-01': 'aligned-ibrp-o-01-aunz',
  'BR-O-05': 'aligned-ibrp-o-05-aunz',
  'BR-O-08': 'aligned-ibrp-o-08-aunz',
  'BR-O-09': 'aligned-ibrp-o-09-aunz',
  'BR-O-11': 'aligned-ibrp-o-11-aunz',
  'BR-O-12': 'aligned-ibrp-o-12-aunz',
  // Said by the package itself, for lack of a rule: what the books gave and the file has no place for.
  'payment-means-missing': 'payment-means-missing',
};

/** IBT-118 and IBT-151: the tax categories of the format. */
const CATEGORIES: ReadonlySet<string> = new Set(['E', 'S', 'Z', 'G', 'O']);

const ONE: Decimal = { units: 1n, scale: 0 };

type Rule = (broken: boolean, code: string, message: string, line?: string) => void;

/** Every published rule the document breaks. */
export function checkPintAunz(model: DocumentModel): Violation[] {
  const out: Violation[] = check(model).flatMap((each) => {
    const code = FROM_THE_STANDARD[each.code];
    return code === undefined ? [] : [{ ...each, code }];
  });
  const rule: Rule = (broken, code, message, line) => {
    if (broken) out.push({ code, message, ...(line === undefined ? {} : { line }) });
  };

  partyRules(model.seller, 'seller', rule);
  partyRules(model.buyer, 'buyer', rule);

  for (const { id, category } of model.lines) {
    rule(category !== null && !CATEGORIES.has(category), 'aligned-ibrp-cl-01-aunz', `${category ?? ''} is not a tax category of the format (IBT-151).`, id);
  }
  for (const group of model.subtotals) groupRules(model, group, rule);

  rule(
    model.kind === 'Invoice' && significantScale(model.taxTotal) > 2,
    'ibr-124',
    `The total tax, ${formatDecimal(model.taxTotal)}, has more than two decimals (IBT-110).`,
  );
  const accounting = model.taxCurrency;
  if (accounting !== undefined) {
    const sign = (value: Decimal): number => compare(value, ZERO);
    rule(
      sign(accounting.taxTotal) * sign(model.taxTotal) < 0,
      'ibr-084',
      `The tax is ${formatDecimal(model.taxTotal, 2)} ${model.currency} and ${formatDecimal(accounting.taxTotal, 2)} ${accounting.currency}: one charges and the other gives back (IBT-110, IBT-111).`,
    );
  }
  return out;
}

/** `u:abn` of the shared Schematron: the check digits of an Australian Business Number. */
function validAbn(value: string): boolean {
  if (!/^\d{11}$/.test(value)) return false;
  const weights = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  return weights.reduce((total, weight, i) => total + weight * (Number(value[i]) - (i === 0 ? 1 : 0)), 0) % 89 === 0;
}

function partyRules(party: PartyModel, who: 'seller' | 'buyer', rule: Rule): void {
  const seller = who === 'seller';
  const { endpoint, legalId, legalIdScheme } = party;
  const country = party.address?.country ?? null;
  const named = (scheme: string): boolean => legalId !== null && legalIdScheme === scheme;
  rule(
    country === 'AU' && !named('0151'),
    seller ? 'aligned-ibr-001-aunz' : 'aligned-ibr-004-aunz',
    `The ${who} is in Australia and has no Australian Business Number (${seller ? 'IBT-030' : 'IBT-047'}).`,
  );
  rule(
    country === 'NZ' && !named('0088'),
    seller ? 'aligned-ibr-002-aunz' : 'aligned-ibr-005-aunz',
    `The ${who} is in New Zealand and has no New Zealand Business Number (${seller ? 'IBT-030' : 'IBT-047'}).`,
  );
  rule(
    endpoint?.scheme === '0151' && !validAbn(endpoint.id),
    'ibr-120',
    `The electronic address of the ${who} is given as an Australian Business Number and ${endpoint?.id ?? ''} is not one: eleven digits, of which two are check digits.`,
  );
  rule(
    named('0151') && !validAbn(legalId ?? ''),
    'ibr-120',
    `${legalId ?? ''} is not the Australian Business Number of the ${who}: eleven digits, of which two are check digits.`,
  );
}

/** Whether two amounts are within one unit of each other, both ends included: the tolerance the format gives a tax. */
const withinOne = (a: Decimal, b: Decimal): boolean => compare(abs(subtract(a, b)), ONE) <= 0;

/**
 * The rules of a group the standard asks more strictly: EN 16931 refuses a
 * difference of exactly one unit, and this format accepts it.
 */
function groupRules(model: DocumentModel, { category, rate, base, tax }: SubtotalModel, rule: Rule): void {
  if (category === null) return;
  const label = `${category}${rate === null ? '' : ` at ${formatDecimal(rate)} %`}`;
  rule(!CATEGORIES.has(category), 'aligned-ibrp-cl-01-aunz', `${category} is not a tax category of the format (IBT-118).`);

  const charged = rate === null || isZero(roundXPath(rate, 0)) ? null : rate;
  const product = rate === null ? null : multiply(abs(base), rate);
  const expected = product === null ? null : roundXPath({ units: product.units, scale: product.scale + 2 }, 2);
  const agrees = expected !== null && withinOne(abs(tax), expected);
  const message = `The tax group ${label} has a base of ${formatDecimal(base, 2)} and a tax of ${formatDecimal(tax, 2)}, which is not the one times the other.`;
  rule(charged === null ? !isZero(roundXPath(tax, 0)) : !agrees, 'aligned-ibrp-051-aunz', message);
  if (category !== 'S' || rate === null) return;

  rule(!agrees, 'aligned-ibrp-s-09-aunz', message);
  const lines = model.lines.filter((line) => line.category === 'S' && line.rate !== null && equal(line.rate, rate));
  const total = sum(lines.map((line) => line.netAmount));
  rule(
    lines.length === 0 || !withinOne(base, total),
    'aligned-ibrp-s-08-aunz',
    `The tax group ${label} has a base of ${formatDecimal(base, 2)} and its lines add up to ${formatDecimal(total, 2)}.`,
  );
}
