/**
 * The published rules, re-read against what is about to be written.
 *
 * Peppol BIS Self-Billing 3.0 is played against the Schematron of EN 16931 and
 * one of its own, which is that of Peppol BIS Billing 3.0 with the identifiers
 * and the types of a self-billed document and without the national rules. So
 * `check()` of `peppol-ubl` reads it, and what is here is where the release
 * of self-billing this package follows (3.0.2) says otherwise than the release
 * of billing `peppol-ubl` follows (3.0.20): one rule withdrawn, and three code
 * lists that moved. `scripts/play-schematron.mjs` works the lists out of the
 * published files, and `test/verdicts.test.ts` holds this file to them.
 */

import {
  CURRENCY_CODES,
  type DocumentModel,
  ELECTRONIC_ADDRESS_SCHEMES,
  IDENTIFIER_SCHEMES,
  SCHEMES_NOT_ON_PEPPOL,
  type Violation,
  check,
} from '../../peppol-ubl/src/index.js';

/** The rules re-read here rather than by `check()`, and BR-CO-25, which EN 16931 withdrew. */
const REPLACED: ReadonlySet<string> = new Set([
  'BR-CO-25',
  'BR-CL-03',
  'BR-CL-04',
  'BR-CL-11',
  'BR-CL-25',
  'PEPPOL-EN16931-CL007',
  'PEPPOL-EN16931-CL008',
]);

/** What each list gained and lost since the lists of `peppol-ubl`. */
export const LIST_CHANGES = {
  /** EAS, as EN 16931 lists it (BR-CL-25) and, for what is gone, as Peppol does (CL008). */
  addressSchemesAdded: ['0242', '0246', '0248'],
  addressSchemesGoneFromPeppol: ['0037', '0147', '0154', '0170', '0177', '0193', '0194', '0202', '0203', '0205', '0212', '0213', '0215', '0217'],
  /** ISO 6523 (BR-CL-11). */
  identifierSchemesAdded: ['0246', '0247', '0248'],
  /** ISO 4217 (BR-CL-03, BR-CL-04, CL007). */
  currenciesAdded: ['XCG'],
  currenciesGone: ['ANG', 'BGN'],
} as const satisfies Record<string, readonly string[]>;

const listed = (list: ReadonlySet<string>, added: readonly string[], code: string): boolean => list.has(code) || added.includes(code);

/** Every fatal rule the document breaks. */
export function checkSelfBilling(model: DocumentModel): Violation[] {
  const out = check(model).filter((each) => !REPLACED.has(each.code));
  const rule = (broken: boolean, code: string, message: string): void => {
    if (broken) out.push({ code, message });
  };

  const { currency } = model;
  const known =
    listed(CURRENCY_CODES, LIST_CHANGES.currenciesAdded, currency) &&
    !(LIST_CHANGES.currenciesGone as readonly string[]).includes(currency);
  for (const code of ['BR-CL-04', 'BR-CL-03', 'PEPPOL-EN16931-CL007']) {
    rule(!known, code, `${currency} is not an ISO 4217 currency code.`);
  }

  for (const party of [model.seller, model.buyer]) {
    const scheme = party.endpoint?.scheme ?? '';
    if (scheme !== '') {
      const standard = listed(ELECTRONIC_ADDRESS_SCHEMES, LIST_CHANGES.addressSchemesAdded, scheme);
      const delivered =
        standard &&
        !SCHEMES_NOT_ON_PEPPOL.includes(scheme) &&
        !(LIST_CHANGES.addressSchemesGoneFromPeppol as readonly string[]).includes(scheme);
      rule(!standard, 'BR-CL-25', `${scheme} is not an electronic address scheme (EAS).`);
      rule(!delivered, 'PEPPOL-EN16931-CL008', `${scheme} is not an electronic address scheme Peppol delivers to.`);
    }
    rule(
      party.legalIdScheme !== null && !listed(IDENTIFIER_SCHEMES, LIST_CHANGES.identifierSchemesAdded, party.legalIdScheme),
      'BR-CL-11',
      `${party.legalIdScheme ?? ''} is not an ISO 6523 identifier scheme.`,
    );
  }
  return out;
}
