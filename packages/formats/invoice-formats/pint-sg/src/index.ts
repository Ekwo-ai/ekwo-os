/**
 * A sales invoice or credit note as PINT SG, the billing specification of
 * Singapore on the Peppol network, which InvoiceNow is: the Peppol
 * International model (PINT) in UBL 2.1.
 *
 * Give it a posted document as the books hold it — the header, the lines and
 * the tax breakdown — and it writes the file, a name for it, and every
 * published rule the file breaks. How the books become the model and the order
 * of the elements of the schema are `@ekwo-ai/invoice-formats/peppol-ubl`'s;
 * what PINT SG adds is here.
 *
 * The figures are the books' figures. The one it works out is the total
 * without GST of a document in another currency, in Singapore dollars, from
 * the rate the document was posted at. Sources are in the README. It reads no
 * database, sends nothing and knows no accounting.
 */

import {
  type DocumentModel,
  type PartyModel,
  PeppolUblError,
  type Specification,
  ZERO,
  add,
  buildModel,
  divide,
  filenameOf,
  formatDecimal,
  parseDecimal,
  writeUbl,
} from '../../peppol-ubl/src/index.js';
import { checkPintSg } from './rules.js';
import type { PintSg, PintSgInput, PintSgOptions } from './types.js';

export { PeppolUblError as PintSgError } from '../../peppol-ubl/src/index.js';
export type * from './types.js';

/** IBT-024: what the file claims to conform to. */
export const CUSTOMIZATION_ID = 'urn:peppol:pint:billing-1@sg-1';
/** IBT-023. */
export const PROFILE_ID = 'urn:peppol:bis:billing';

/** The tax, as the format names it. */
const GST = 'GST';
/** The currency every total is stated in, whatever the document is in. */
const DOLLAR = 'SGD';

const SPECIFICATION: Specification = { customizationId: CUSTOMIZATION_ID, profileId: PROFILE_ID, taxScheme: GST };

const text = (value: string | null | undefined): string | null => {
  const trimmed = (value ?? '').trim();
  return trimmed === '' ? null : trimmed;
};

/** The category of Singapore a letter of UNCL5305 is, on a sale. An exempt supply is one of two, and the letter does not say which. */
const CATEGORIES: Readonly<Record<string, string>> = { S: 'SR', AE: 'SRCA-S', Z: 'ZR', G: 'ZR', O: 'OS' };
const EXEMPT: ReadonlySet<string> = new Set(['ES33', 'ESN33']);

function categoryOf(letter: string | null, exemption: string | null): string | null {
  if (letter === 'E' && exemption !== null && EXEMPT.has(exemption)) return exemption;
  return letter === null ? null : (CATEGORIES[letter] ?? letter);
}

const letterOf = (row: { vat_category?: string | null }): string | null => text(row.vat_category)?.toUpperCase() ?? null;

/** The rows, each in its category of Singapore. An exemption code that named the category has said all it had to. */
function categorised(input: PintSgInput): PintSgInput {
  const spent = (letter: string | null, code: string | null): boolean => letter === 'E' && code !== null && EXEMPT.has(code);
  return {
    header: input.header,
    lines: input.lines.map((row) => {
      const [letter, code] = [letterOf(row), text(row.tax_exemption_code)];
      return { ...row, vat_category: categoryOf(letter, code), ...(spent(letter, code) ? { tax_exemption_code: null } : {}) };
    }),
    taxes: input.taxes.map((row) => {
      const [letter, code] = [letterOf(row), text(row.exemption_code)];
      return { ...row, vat_category: categoryOf(letter, code), ...(spent(letter, code) ? { exemption_code: null } : {}) };
    }),
  };
}

/**
 * Whether the seller is not registered for GST: it has no GST registration
 * number, and no line of the document is one a registered business alone
 * makes — a taxed supply, a zero-rated one or one its customer accounts for.
 */
function isUnregistered(input: PintSgInput): boolean {
  return (
    text(input.header.seller_vat_number) === null &&
    input.lines.every((row) => (row.line_type ?? 'product') !== 'product' || [null, 'E', 'O', 'NG'].includes(letterOf(row)))
  );
}

function partyOf(party: PartyModel, unregistered: boolean): PartyModel {
  const home = party.address?.country === 'SG';
  // Beside a supply of an unregistered business, nobody is named by a GST number.
  if (party.vatId === null || (unregistered && home)) return { ...party, vatId: null, taxSchemes: [] };
  return { ...party, taxSchemes: [{ companyId: party.vatId, schemeId: null, taxScheme: home ? GST : 'VAT' }] };
}

/** The model of the standard, with what PINT SG asks beyond it. */
function buildPintSgModel(input: PintSgInput, options: PintSgOptions): DocumentModel {
  const base = buildModel(categorised(input), options);
  const unregistered = isUnregistered(input);
  const model: DocumentModel = {
    ...base,
    seller: partyOf(base.seller, unregistered),
    buyer: partyOf(base.buyer, unregistered),
  };
  if (unregistered) {
    // NG is the one category without a rate, and it is alone on its document.
    model.lines = base.lines.map((line) => ({ ...line, category: 'NG', rate: null }));
    model.subtotals = [
      { category: 'NG', rate: null, base: base.taxExclusive, tax: base.taxTotal, reasonCode: null, reason: null, ambiguousReasonCodes: [] },
    ];
  }
  const uuid = text(input.header.document_id);
  if (uuid !== null) model.uuid = uuid;

  const accounting = options.accounting ?? null;
  if (accounting !== null && base.currency !== DOLLAR && accounting.currency.toUpperCase() === DOLLAR) {
    const rate = parseDecimal(accounting.rate);
    const taxTotal = parseDecimal(accounting.taxTotal);
    if (rate === null || rate.units <= 0n) throw new PeppolUblError(`the exchange rate is not a positive decimal: ${String(accounting.rate)}`);
    if (taxTotal === null) throw new PeppolUblError(`the tax in ${DOLLAR} is not an amount: ${String(accounting.taxTotal)}`);
    model.taxCurrency = { currency: DOLLAR, taxTotal, rate: null };
    // BT-SG-001 and BT-SG-002, which the format carries as supporting documents of their own types.
    const exclusive = divide(base.taxExclusive, rate, 2);
    const total = (typeCode: string, amount: typeof ZERO) => ({ id: DOLLAR, uuid: null, typeCode, description: formatDecimal(amount, 2) });
    model.additionalDocuments = [total('sgdtotal-excl-gst', exclusive), total('sgdtotal-incl-gst', add(exclusive, taxTotal))];
  }
  return model;
}

/**
 * Writes the document.
 *
 * Throws a `PintSgError` for what would make the file absurd: a document that
 * is not a sale, that was never numbered, that has no currency or no line, an
 * amount or a date that is not one. Everything else comes back as a violation,
 * beside a file that says what it was given.
 */
export function generatePintSg(input: PintSgInput, options: PintSgOptions = {}): PintSg {
  if (!input || !input.header) throw new PeppolUblError('no document was given');
  const model = buildPintSgModel(input, options);
  return {
    file: writeUbl(model, SPECIFICATION),
    filename: filenameOf(model.number, model.kind),
    violations: checkPintSg(model),
  };
}
