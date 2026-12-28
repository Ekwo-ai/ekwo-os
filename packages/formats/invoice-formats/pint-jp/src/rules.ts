/**
 * The published rules, re-read against what is about to be written.
 *
 * JP PINT comes with two Schematrons: the rules every PINT shares (`ibr-*`)
 * and those of Japan (`aligned-*`). Most of both say of PINT what a rule of EN
 * 16931 says of the standard; those are read by `peppol-ubl`, which names them
 * by the identifier PINT publishes them under, and here by the one Japan does
 * ({@link NATIONAL}). The others are below, each under its own.
 *
 * `test/verdicts.test.ts` holds this file to what the published Schematrons
 * said of every committed file.
 */

import {
  type Decimal,
  type DocumentModel,
  type RuleNames,
  type SubtotalModel,
  type Violation,
  checkUnderPint,
  compare,
  formatDecimal,
  isZero,
  multiply,
  roundXPath,
  sharedPintRules,
  significantScale,
} from '../../peppol-ubl/src/index.js';

/** A rule of EN 16931 or of Peppol, by the identifier Japan gives the rule that asks the same thing. */
const NATIONAL: RuleNames = {
  'BR-47': 'aligned-ibrp-047',
  'BR-48': 'aligned-ibrp-048',
  'BR-CL-16': 'ibr-cl-16',
  'BR-E-01': 'aligned-ibrp-e-01',
  'BR-E-05': 'aligned-ibrp-e-05',
  'BR-E-09': 'aligned-ibrp-e-09',
  'BR-G-01': 'aligned-ibrp-g-01',
  'BR-G-05': 'aligned-ibrp-g-05',
  'BR-G-09': 'aligned-ibrp-g-09',
  'BR-O-01': 'aligned-ibrp-o-01',
  'BR-O-05': 'aligned-ibrp-o-05',
  'BR-O-09': 'aligned-ibrp-o-09',
};

/** IBT-118 and IBT-151: the tax categories of the format. */
const CATEGORIES: ReadonlySet<string> = new Set(['S', 'AA', 'E', 'G', 'O']);
/** The day a seller started to be named by the number of its registration as an issuer of qualified invoices. */
const QUALIFIED = '2023-10-01';
/** 登録番号: T and thirteen digits. */
const REGISTRATION = /^T\d{13}$/;

type Rule = (broken: boolean, code: string, message: string, line?: string) => void;

/** Every published rule the document breaks. */
export function checkPintJp(model: DocumentModel): Violation[] {
  const out: Violation[] = [...checkUnderPint(model, NATIONAL), ...sharedPintRules(model)];
  const rule: Rule = (broken, code, message, line) => {
    if (broken) out.push({ code, message, ...(line === undefined ? {} : { line }) });
  };
  const { seller, period } = model;

  rule(seller.vatId === null, 'aligned-ibr-jp-04', 'The seller has no registration number as an issuer of qualified invoices (IBT-031).');
  rule(
    seller.vatId !== null && period !== undefined && period.end >= QUALIFIED && !REGISTRATION.test(seller.vatId),
    'aligned-ibr-jp-01',
    `${seller.vatId ?? ''} is not the registration number of an issuer of qualified invoices: T and thirteen digits (IBT-031).`,
  );
  for (const { id, category } of model.lines) {
    rule(category !== null && !CATEGORIES.has(category), 'aligned-ibrp-cl-01-jp', `${category ?? ''} is not a tax category of the format (IBT-151).`, id);
  }
  for (const group of model.subtotals) groupRules(group, rule);
  for (const { tax } of model.taxCurrency?.subtotals ?? []) {
    rule(significantScale(tax) > 0, 'aligned-ibr-jp-06', `A tax of ${formatDecimal(tax)} yen has a decimal part (IBT-190).`);
  }
  return out;
}

/** The whole numbers a product lies between. */
function between({ units, scale }: Decimal): [Decimal, Decimal] {
  const divisor = 10n ** BigInt(scale);
  const cut = units / divisor;
  const floor = units % divisor < 0n ? cut - 1n : cut;
  const whole = (value: bigint): Decimal => ({ units: value, scale: 0 });
  return [whole(floor), whole(units % divisor === 0n ? floor : floor + 1n)];
}

function groupRules({ category, rate, base, tax }: SubtotalModel, rule: Rule): void {
  if (category === null) return;
  rule(!CATEGORIES.has(category), 'aligned-ibrp-cl-01-jp', `${category} is not a tax category of the format (IBT-118).`);
  let agrees = isZero(tax);
  if (category !== 'O' && rate !== null && !isZero(roundXPath(rate, 0))) {
    const product = multiply(base, rate);
    const [floor, ceiling] = between({ units: product.units, scale: product.scale + 2 });
    agrees = compare(tax, floor) >= 0 && compare(tax, ceiling) <= 0;
  }
  rule(
    !agrees,
    'aligned-ibrp-051-jp',
    `The tax group ${category}${rate === null ? '' : ` at ${formatDecimal(rate)} %`} has a base of ${formatDecimal(base)} and a tax of ${formatDecimal(tax)}, which is not the one times the other, rounded to a whole number.`,
  );
}
