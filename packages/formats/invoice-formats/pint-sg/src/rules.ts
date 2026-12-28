/**
 * The published rules, re-read against what is about to be written.
 *
 * PINT SG comes with two Schematrons: the rules every PINT shares (`ibr-*`)
 * and those of Singapore (`*-SG`). Most of both say of PINT what a rule of EN
 * 16931 says of the standard; those are read by `peppol-ubl`, which names them
 * by the identifier PINT publishes them under, and here by the one Singapore
 * does ({@link NATIONAL}) — both, where the two Schematrons ask the same
 * thing. The others are below, each under its own.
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

/** A rule of EN 16931 or of Peppol, by the identifier Singapore gives the rule that asks the same thing. */
const NATIONAL: RuleNames = {
  'BR-11': 'BR-11-SG',
  'BR-47': 'BR-47-GST-SG',
  'BR-CL-16': ['ibr-cl-16', 'BR-CL-16-SG'],
  'BR-CO-04': 'BR-CO-04-GST-SG',
  'BR-CO-10': 'BR-CO-10-SG',
  'BR-CO-15': 'BR-CO-15-GST-SG',
  'BR-CO-16': 'BR-CO-16-GST-SG',
  'BR-CO-18': 'BR-CO-18-GST-SG',
  'BR-CO-25': 'BR-CO-25-SG',
  'BR-CO-26': 'BR-CO-26-GST-SG',
  'BR-DEC-09': 'BR-DEC-09-SG',
  'BR-DEC-12': 'BR-DEC-12-SG',
  'BR-DEC-14': 'BR-DEC-14-SG',
  'BR-DEC-16': 'BR-DEC-16-SG',
  'PEPPOL-EN16931-R003': 'PEPPOL-EN16931-R003-SG',
  'PEPPOL-EN16931-R053': 'PEPPOL-EN16931-R053-SG',
  'PEPPOL-EN16931-R054': 'PEPPOL-EN16931-R054-SG',
  'PEPPOL-EN16931-R120': 'PEPPOL-EN16931-R120-SG',
};

/** The supplies a business registered for GST makes, on which the invoice says more. */
const REGISTERED: ReadonlySet<string> = new Set(['SR', 'SRCA-S', 'SRCA-C', 'ZR', 'SRRC', 'SROVR-RS', 'SROVR-LVG', 'SRLVG', 'NA']);
/** IBT-118 and IBT-151: the tax categories of the format. */
const CATEGORIES: ReadonlySet<string> = new Set([...REGISTERED, 'ES33', 'ESN33', 'DS', 'OS', 'NG']);

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const TWO: Decimal = { units: 2n, scale: 0 };

type Rule = (broken: boolean, code: string, message: string, line?: string) => void;

/** Every published rule the document breaks. */
export function checkPintSg(model: DocumentModel): Violation[] {
  const out: Violation[] = [...checkUnderPint(model, NATIONAL), ...sharedPintRules(model)];
  const rule: Rule = (broken, code, message, line) => {
    if (broken) out.push({ code, message, ...(line === undefined ? {} : { line }) });
  };

  rule(model.uuid !== undefined && !UUID.test(model.uuid), 'BR-109-GST-SG', `${model.uuid ?? ''} is not a UUID (BT-SG-003).`);
  for (const { id, category } of model.lines) {
    rule(category !== null && !CATEGORIES.has(category), 'BR-CL-18-GST-SG', `${unknown(category)} (IBT-151).`, id);
  }
  for (const group of model.subtotals) groupRules(group, rule);
  // Compared to the cent, where the shared rule compares the figures as written.
  const taxes = sum(model.subtotals.map((each) => each.tax));
  rule(
    model.subtotals.length > 0 && !equal(roundXPath(taxes, 2), roundXPath(model.taxTotal, 2)),
    'BR-CO-14-GST-SG',
    `The GST groups add up to ${formatDecimal(taxes, 2)} and the document says ${formatDecimal(model.taxTotal, 2)}.`,
  );
  if (model.subtotals.some((each) => each.category !== null && REGISTERED.has(each.category))) registeredRules(model, rule);
  unregisteredRules(model, rule);
  return out;
}

const unknown = (category: string | null): string =>
  category === 'E'
    ? 'An exempt supply says which one it is, ES33 (regulation 33) or ESN33 (another), as its exemption code, and this one does not'
    : `${category ?? ''} is not a GST category of the format`;

function groupRules({ category, rate, base, tax }: SubtotalModel, rule: Rule): void {
  if (category === null) return;
  rule(!CATEGORIES.has(category), 'BR-CL-17-GST-SG', `${unknown(category)} (IBT-118).`);
  // The tolerance of the format: less than two dollars between a tax and its base times its rate.
  let agrees = isZero(roundXPath(tax, 0));
  if (rate !== null && !isZero(roundXPath(rate, 0))) {
    const product = multiply(abs(base), rate);
    const expected = roundXPath({ units: product.units, scale: product.scale + 2 }, 2);
    agrees = compare(abs(subtract(abs(tax), expected)), TWO) < 0;
  }
  rule(
    !agrees,
    'BR-CO-17-GST-SG',
    `The GST group ${category}${rate === null ? '' : ` at ${formatDecimal(rate)} %`} has a base of ${formatDecimal(base, 2)} and a tax of ${formatDecimal(tax, 2)}, which is not the one times the other.`,
  );
}

/** What an invoice of a business registered for GST states, once a line is a supply it is registered for. */
function registeredRules(model: DocumentModel, rule: Rule): void {
  const { seller, buyer, currency } = model;
  const located = ({ address }: PartyModel): boolean => address !== null && address.line1 !== null && address.postalCode !== null;
  rule(!hasGstNumber(seller), 'BR-105-GST-SG', 'The seller has no GST registration number (IBT-031).');
  rule(!located(seller), 'BR-106-GST-SG', 'The address of the seller has no street or no postal code (IBT-035, IBT-038).');
  rule(!located(buyer), 'BR-107-GST-SG', 'The address of the buyer has no street or no postal code (IBT-050, IBT-053).');
  rule(model.uuid === undefined, 'BR-108-GST-SG', 'The document carries no unique identifier (BT-SG-003).');
  rule(seller.legalId === null, 'BR-112-GST-SG', 'The seller has no registration number, its UEN (IBT-030).');
  rule(
    currency !== 'SGD' && model.taxCurrency === undefined,
    'BR-113-GST-SG',
    `The document is in ${currency} and states neither its tax nor its totals in Singapore dollars (IBT-006).`,
  );
}

/** The name Singapore gives its tax: a party abroad is registered for another one. */
const hasGstNumber = (party: PartyModel): boolean => (party.taxSchemes ?? []).some((each) => each.taxScheme === 'GST');

/** What an invoice of a business that is not registered for GST is held to: NG, alone, and no GST number. */
function unregisteredRules(model: DocumentModel, rule: Rule): void {
  const lines = model.lines.filter((each) => each.category === 'NG');
  const groups = model.subtotals.filter((each) => each.category === 'NG');
  if (lines.length === 0 && groups.length === 0) return;
  rule(groups.length !== 1, 'BR-NG-01-GST-SG', 'A document of a business that is not registered for GST has one tax group, NG.');
  rule(
    lines.length > 0 && (hasGstNumber(model.seller) || hasGstNumber(model.buyer)),
    'BR-NG-02-GST-SG',
    'A document of a business that is not registered for GST names nobody by a GST registration number.',
  );
  if (groups.length === 0) return;
  rule(model.subtotals.length > groups.length, 'BR-NG-11-GST-SG', 'A document with the tax group NG has no other group.');
  rule(model.lines.some((each) => each.category !== null && each.category !== 'NG'), 'BR-NG-12-GST-SG', 'A document with the tax group NG has no line in another category.');
  const total = sum(lines.map((each) => each.netAmount));
  for (const { base, tax } of groups) {
    rule(!equal(base, total), 'BR-NG-08-GST-SG', `The tax group NG has a base of ${formatDecimal(base, 2)} and its lines add up to ${formatDecimal(total, 2)}.`);
    rule(!isZero(tax), 'BR-NG-09-GST-SG', `The tax group NG charges ${formatDecimal(tax, 2)}.`);
  }
}
