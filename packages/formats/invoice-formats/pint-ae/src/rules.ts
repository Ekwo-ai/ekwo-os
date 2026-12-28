/**
 * The published rules, re-read against what is about to be written.
 *
 * PINT AE comes with two Schematrons: the rules every PINT shares (`ibr-*`)
 * and those of the Emirates (`ibr-*-ae`, `aligned-ibrp-*`). A good part of both
 * says of PINT what a rule of EN 16931 says of the standard; those are read by
 * `peppol-ubl`, which names them by the identifier PINT publishes them under,
 * and here by the one the country does ({@link NATIONAL}). The others are
 * below, each under its own.
 *
 * `test/verdicts.test.ts` holds this file to what the published Schematrons
 * said of every committed file.
 */

import {
  type DocumentModel,
  type LineModel,
  type PartyModel,
  type RuleNames,
  type Violation,
  COUNTRY_CODES,
  ZERO,
  checkUnderPint,
  equal,
  formatDecimal,
  multiply,
  roundXPath,
} from '../../peppol-ubl/src/index.js';
import { CATEGORIES, CREDIT_REASONS, EMIRATE_CODES, PAYMENT_MEANS, REGISTRATION_TYPES, REVERSE_CHARGE_GOODS } from './codes.js';

/** A rule of EN 16931 or of Peppol, by the identifier the country gives the rule that asks the same thing. */
const NATIONAL: RuleNames = {
  'BR-CO-04': 'ibr-145-ae',
  'BR-S-01': 'aligned-ibrp-s-01',
  'BR-S-05': 'aligned-ibrp-s-05',
  'BR-S-08': 'aligned-ibrp-s-08',
  'BR-S-09': 'aligned-ibrp-s-09',
  'BR-S-10': 'aligned-ibrp-s-10',
  'BR-Z-01': 'aligned-ibrp-z-01',
  'BR-Z-05': 'aligned-ibrp-z-05',
  'BR-Z-08': 'aligned-ibrp-z-08',
  'BR-Z-09': 'aligned-ibrp-z-09',
  'BR-E-01': 'aligned-ibrp-e-01',
  'BR-E-08': 'aligned-ibrp-e-08',
  'BR-E-09': 'aligned-ibrp-e-09',
  'BR-O-01': 'aligned-ibrp-o-01',
  'BR-O-08': 'aligned-ibrp-o-08',
  'BR-O-09': 'aligned-ibrp-o-09',
  'BR-AE-01': 'aligned-ibrp-ae-01-ae',
  'BR-AE-08': 'aligned-ibrp-ae-08-ae',
  'BR-AE-09': 'aligned-ibrp-ae-09-ae',
};

/** Every published rule the document breaks. */
export function checkPintAe(model: DocumentModel): Violation[] {
  const out = checkUnderPint(model, NATIONAL);
  const rule = (broken: boolean, code: string, message: string, line?: string): void => {
    if (broken) out.push({ code, message, ...(line === undefined ? {} : { line }) });
  };
  const { seller, buyer, payment } = model;
  const invoice = model.kind === 'Invoice';
  const untaxed = model.typeCode === '480' || model.typeCode === '81';
  const exported = model.profileExecutionId === '00000001';

  // --- The document ---------------------------------------------------------
  rule(model.uuid === undefined, 'ibr-193-ae', 'The document carries no unique identifier (BTAE-07).');
  rule(
    invoice && model.payable.units > 0n && model.dueDate === null,
    'ibr-127-ae',
    'An amount is due and the invoice does not say when (IBT-009).',
  );
  if (model.currency !== 'AED' && model.taxCurrency === undefined) {
    rule(true, 'ibr-159-ae', `The document is in ${model.currency} and carries no exchange rate to the dirham (BTAE-04).`);
    rule(true, 'ibr-175-ae', `The document is in ${model.currency} and states neither its tax nor its total in dirhams (IBT-111, BTAE-20).`);
  }
  if (!invoice) {
    const reasons = model.creditReasons ?? [];
    rule(
      reasons.length === 0 && model.typeCode === '381',
      'ibr-158-ae',
      'The credit note does not say why it was issued (BTAE-03): a code of the reasons for credit note, on its lines.',
    );
    for (const each of reasons) {
      rule(!CREDIT_REASONS.has(each), 'ibr-001-ae', `${each} is not a reason for a credit note (BTAE-03).`);
    }
    const discount = reasons.includes('VD');
    const other = reasons.some((each) => each !== 'VD');
    rule(
      !(model.preceding !== null ? other : discount),
      'ibr-055-ae',
      'The credit note names no invoice it credits, or not the reason why (IBG-03, BTAE-03): only a volume discount credits no invoice in particular.',
    );
  }

  // --- The parties ----------------------------------------------------------
  partyRules(seller, 'seller', rule);
  partyRules(buyer, 'buyer', rule);
  rule(!untaxed && seller.vatId === null, 'ibr-134-ae', 'The seller has no tax registration number (IBT-031).');
  rule(untaxed && buyer.legalId === null, 'ibr-136-ae', 'A document that carries no tax names the buyer by a registration number (IBT-047), and it has none.');
  if (seller.endpoint?.scheme === '0235') {
    rule(seller.legalId === null, 'ibr-150-ae', 'The seller has no legal registration number (IBT-030).');
    if (seller.legalId !== null && !REGISTRATION_TYPES.includes(seller.legalIdAgency?.id ?? '')) {
      const message = 'The registration number of the seller does not say what it is (BTAE-15): a trade licence, an Emirates ID, a passport or a Cabinet decision.';
      rule(true, 'ibr-181-ae', message);
      rule(seller.address?.country === 'AE', 'ibr-173-ae', message);
    }
  }
  if (buyer.endpoint?.scheme === '0235') {
    const { id } = buyer.endpoint;
    const message = 'The buyer is addressed by a tax identification number and has no tax registration number (IBT-048).';
    rule(buyer.vatId === null && !/^[19]/.test(id), 'ibr-149-ae', message);
    rule(buyer.vatId === null && !exported && !/^1\d{9}$/.test(id), 'ibr-135-ae', message);
    if (buyer.legalId !== null && buyer.legalIdAgency === undefined) {
      const untyped = 'The registration number of the buyer does not say what it is (BTAE-16): a trade licence, an Emirates ID, a passport or a Cabinet decision.';
      rule(true, 'ibr-180-ae', untyped);
      rule(!/^[19]/.test(id), 'ibr-183-ae', untyped);
    }
  }
  if (exported) {
    const to = model.delivery?.address ?? null;
    rule(
      to === null || (to.country !== 'AE' && (to.line1 === null || to.city === null || (to.region ?? null) === null)),
      'ibr-152-ae',
      'An export says where it was delivered: a street, a city and a subdivision of the country (IBT-075, IBT-077, IBT-079).',
    );
  }

  // --- Payment --------------------------------------------------------------
  rule(invoice && payment === null, 'ibr-191-ae', 'The invoice does not say how it is paid (IBT-081).');
  if (payment !== null) {
    rule(!PAYMENT_MEANS.has(payment.meansCode), 'ibr-cl-16', `${payment.meansCode} is not a payment means of the format (IBT-081).`);
    rule(payment.meansCode === '30' && payment.iban === null, 'ibr-192-ae', 'The invoice is paid by credit transfer, and no account to transfer to is given (IBT-084).');
  }

  // --- Lines and the VAT breakdown ------------------------------------------
  for (const line of model.lines) lineRules(line, buyer, rule);
  for (const { category, rate } of model.subtotals) {
    if (category === null) continue;
    rule(!CATEGORIES.has(category), 'ibr-139-ae', `${category} is not a VAT category of the format (IBT-118).`);
    rule(category === 'S' && rate !== null && !equal(rate, { units: 5n, scale: 0 }), 'ibr-190-ae', `The standard rate is 5 %, and a group is charged at ${rate === null ? '?' : formatDecimal(rate)} %.`);
  }
  return out;
}

type Rule = (broken: boolean, code: string, message: string, line?: string) => void;

function partyRules(party: PartyModel, who: 'seller' | 'buyer', rule: Rule): void {
  const seller = who === 'seller';
  const { address, legalIdAgency } = party;
  if (address !== null) {
    rule(
      address.line1 === null || address.city === null || address.region === null,
      seller ? 'ibr-143-ae' : 'ibr-144-ae',
      `The address of the ${who} has no street, no city or no subdivision of its country.`,
    );
    rule(
      address.country === 'AE' && !EMIRATE_CODES.has(address.region ?? ''),
      'ibr-128-ae',
      `The address of the ${who} names no emirate (${[...EMIRATE_CODES].join(', ')}).`,
    );
    rule(
      address.country === 'AE' && party.vatId !== null && !/^1\d{12}03$/.test(party.vatId),
      'ibr-132-ae',
      `The tax registration number of the ${who} is not one: fifteen digits, from 1 to 03.`,
    );
  }
  if (legalIdAgency?.id === 'TL') {
    rule(legalIdAgency.name === null, seller ? 'ibr-172-ae' : 'ibr-101-ae', `The trade licence of the ${who} does not say which authority issued it.`);
  }
  if (legalIdAgency?.id === 'PAS') {
    rule(!COUNTRY_CODES.has(legalIdAgency.name ?? ''), seller ? 'ibr-012-ae' : 'ibr-010-ae', `The passport of the ${who} does not say which country issued it.`);
  }
}

function lineRules(line: LineModel, buyer: PartyModel, rule: Rule): void {
  const { id, category, commodity } = line;
  rule(line.priceExtension === undefined, 'ibr-194-ae', 'The line does not state its amount in dirhams (BTAE-10).', id);
  rule(category !== null && category !== 'E' && line.priceExtension === undefined, 'ibr-104-ae', 'The line does not state its tax in dirhams (BTAE-08).', id);
  rule(category !== null && !CATEGORIES.has(category), 'ibr-139-ae', `${category ?? ''} is not a VAT category of the format (IBT-151).`, id);
  rule(category === 'E' && (line.exemptionCode ?? null) === null, 'ibr-167-ae', 'The line is exempt and does not say under which article (IBT-186).', id);
  const expected = roundXPath(multiply(line.quantity ?? ZERO, line.netPrice ?? ZERO), 2);
  rule(
    line.quantity === null || line.netPrice === null || !equal(roundXPath(line.netAmount, 2), expected),
    'ibr-147-ae',
    `The net amount of the line is ${formatDecimal(line.netAmount, 2)} and its quantity times its net price is ${formatDecimal(expected, 2)}.`,
    id,
  );
  if (category !== 'AE') return;
  const goods = commodity?.natureCode ?? null;
  rule(buyer.vatId === null, 'ibr-103-ae', 'The buyer owes the tax of the line and has no tax registration number (IBT-048).', id);
  rule(goods === null, 'ibr-166-ae', 'The line is under reverse charge and does not say for which goods (BTAE-09).', id);
  rule(goods !== null && !REVERSE_CHARGE_GOODS.has(goods), 'ibr-006-ae', `${goods ?? ''} is not goods whose buyer owes the tax (BTAE-09).`, id);
  rule(line.standardItemId === undefined, 'ibr-174-ae', 'The line is under reverse charge and carries no GTIN (IBT-157).', id);
}
