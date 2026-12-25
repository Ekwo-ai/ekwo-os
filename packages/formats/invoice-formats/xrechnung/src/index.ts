/**
 * A sales invoice or credit note as XRechnung, the German specification (CIUS)
 * of the European standard EN 16931, in UBL 2.1, version 3.0.
 *
 * Give it a posted document as the books hold it — the header, the lines and
 * the VAT breakdown — and it writes the file, a name for it, and every
 * published rule the file breaks. Everything the file shares with every other
 * file of EN 16931 in UBL is `@ekwo-ai/invoice-formats/peppol-ubl`'s: the
 * model, the order of the schema, the rules of the standard. What XRechnung
 * adds is here, and only that.
 *
 * The figures are the books' figures. Nothing is recomputed: where they do not
 * add up, the rule they break is named rather than the figure corrected.
 * Sending the file is another matter, and this package does not. Sources are
 * in the README. It reads no database and knows no accounting.
 */

import {
  type DocumentModel,
  type PartyModel,
  type PartyTaxSchemeModel,
  PROFILE_ID,
  type Specification,
  ZERO,
  buildModel,
  filenameOf,
  writeUbl,
} from '../../peppol-ubl/src/index.js';
import { checkXRechnung } from './rules.js';
import type { ElectronicAddress, XRechnung, XRechnungInput, XRechnungOptions } from './types.js';

export { PeppolUblError as XRechnungError } from '../../peppol-ubl/src/index.js';
export type * from './types.js';

/** BT-24: what the file claims to conform to. */
export const CUSTOMIZATION_ID = 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0';

/** BR-DE-14 wants a rate on every group, BR-O-05 none on a line outside the scope of VAT. */
const SPECIFICATION: Specification = { customizationId: CUSTOMIZATION_ID, profileId: PROFILE_ID, rateOutsideScope: 'breakdown' };

const text = (value: string | null | undefined): string | null => {
  const trimmed = (value ?? '').trim();
  return trimmed === '' ? null : trimmed;
};

/**
 * BT-34 and BT-49. An e-mail address is an electronic address of EN 16931
 * (scheme `EM`), and the one an invoice between companies is sent to where the
 * party is registered on no network.
 */
function endpointOf(party: PartyModel, email: string | null): ElectronicAddress | null {
  return party.endpoint ?? (email === null ? null : { scheme: 'EM', id: email });
}

function sellerOf(party: PartyModel, options: XRechnungOptions): PartyModel {
  const phone = text(options.sellerContact?.phone) ?? party.contact?.phone ?? null;
  const email = text(options.sellerContact?.email) ?? party.contact?.email ?? null;
  const given = text(options.sellerContact?.name);
  const taxNumber = text(options.sellerTaxNumber);
  const schemes: PartyTaxSchemeModel[] = [];
  if (party.vatId !== null) schemes.push({ companyId: party.vatId, schemeId: null, taxScheme: 'VAT' });
  if (taxNumber !== null) schemes.push({ companyId: taxNumber, schemeId: null, taxScheme: 'FC' });
  return {
    ...party,
    endpoint: endpointOf(party, party.contact?.email ?? null),
    contact: given === null && phone === null && email === null ? null : { name: given ?? party.registrationName, phone, email },
    taxSchemes: schemes,
  };
}

/** The model of EN 16931, with what XRechnung asks beyond it. */
function buildXRechnungModel(input: XRechnungInput, options: XRechnungOptions): DocumentModel {
  const base = buildModel(input, options);
  const terms = base.paymentTerms;
  return {
    ...base,
    seller: sellerOf(base.seller, options),
    buyer: { ...base.buyer, endpoint: endpointOf(base.buyer, base.buyer.contact?.email ?? null) },
    subtotals: base.subtotals.map((each) => (each.category === 'O' && each.rate === null ? { ...each, rate: ZERO } : each)),
    // BR-DE-18: a line break closes a discount for early payment, the last one too.
    paymentTerms: terms !== null && /(^|\n)\s*#[^\n]*$/.test(terms) ? `${terms}\n` : terms,
  };
}

/**
 * Writes the document.
 *
 * Throws an {@link XRechnungError} for what would make the file absurd: a
 * document that is not a sale, that was never numbered, that has no currency
 * or no line, an amount or a date that is not one. Everything else comes back
 * as a violation, beside a file that says what it was given.
 */
export function generateXRechnung(input: XRechnungInput, options: XRechnungOptions = {}): XRechnung {
  const model = buildXRechnungModel(input, options);
  return {
    file: writeUbl(model, SPECIFICATION),
    filename: filenameOf(model.number, model.kind),
    violations: checkXRechnung(model),
  };
}
