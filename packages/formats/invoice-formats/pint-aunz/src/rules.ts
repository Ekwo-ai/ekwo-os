/**
 * The published rules, re-read against what is about to be written.
 *
 * PINT A-NZ comes with two Schematrons: the rules every PINT shares (`ibr-*`)
 * and those of Australia and New Zealand (`aligned-*`). Most of both say of
 * PINT what a rule of EN 16931 says of the standard; those are read by
 * `peppol-ubl`, which names them by the identifier PINT publishes them under,
 * and here by the one the two countries do ({@link NATIONAL}). The others are
 * below, each under its own.
 *
 * `test/verdicts.test.ts` holds this file to what the published Schematrons
 * said of every committed file.
 */

import {
  type Decimal,
  type DocumentModel,
  type PartyModel,
  type RuleNames,
  type SubtotalModel,
  type Violation,
  abs,
  checkUnderPint,
  compare,
  equal,
  formatDecimal,
  isZero,
  multiply,
  roundXPath,
  sharedPintRules,
  subtract,
  sum,
} from '../../peppol-ubl/src/index.js';

/** A rule of EN 16931 or of Peppol, by the identifier the country gives the rule that asks the same thing. */
const NATIONAL: RuleNames = {
  'BR-47': 'aligned-ibrp-047-aunz',
  'BR-48': 'aligned-ibrp-048-aunz',
  'BR-61': 'aligned-ibrp-018',
  'BR-CL-16': 'ibr-cl-16',
  'BR-CO-04': 'aligned-ibrp-050-aunz',
  'BR-CO-18': 'aligned-ibrp-021',
  'BR-CO-25': 'aligned-ibrp-061',
  'UBL-DT-01': 'aligned-ibrp-005',
  'PEPPOL-EN16931-R003': 'aligned-ibrp-003',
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
};

/** IBT-118 and IBT-151: the tax categories of the format. */
const CATEGORIES: ReadonlySet<string> = new Set(['E', 'S', 'Z', 'G', 'O']);

const ONE: Decimal = { units: 1n, scale: 0 };

type Rule = (broken: boolean, code: string, message: string, line?: string) => void;

/** Every published rule the document breaks. */
export function checkPintAunz(model: DocumentModel): Violation[] {
  const out: Violation[] = [...checkUnderPint(model, NATIONAL), ...sharedPintRules(model)];
  const rule: Rule = (broken, code, message, line) => {
    if (broken) out.push({ code, message, ...(line === undefined ? {} : { line }) });
  };

  partyRules(model.seller, 'seller', rule);
  partyRules(model.buyer, 'buyer', rule);

  for (const { id, category } of model.lines) {
    rule(category !== null && !CATEGORIES.has(category), 'aligned-ibrp-cl-01-aunz', `${category ?? ''} is not a tax category of the format (IBT-151).`, id);
  }
  for (const group of model.subtotals) groupRules(model, group, rule);

  return out;
}

function partyRules(party: PartyModel, who: 'seller' | 'buyer', rule: Rule): void {
  const seller = who === 'seller';
  const { legalId, legalIdScheme } = party;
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
