/**
 * A sales invoice or credit note as PINT A-NZ, the billing specification
 * Australia and New Zealand share on the Peppol network: the Peppol
 * International model (PINT) in UBL 2.1.
 *
 * Give it a posted document as the books hold it — the header, the lines and
 * the tax breakdown — and it writes the file, a name for it, and every
 * published rule the file breaks. How the books become the model and the order
 * of the elements of the schema are `@ekwo-ai/invoice-formats/peppol-ubl`'s;
 * what PINT A-NZ adds is here.
 *
 * The figures are the books' figures: nothing is worked out and nothing is
 * rounded. Sources are in the README. It reads no database, sends nothing and
 * knows no accounting.
 */

import {
  type DocumentModel,
  type PartyModel,
  PeppolUblError,
  type Specification,
  buildModel,
  filenameOf,
  parseDecimal,
  writeUbl,
} from '../../peppol-ubl/src/index.js';
import { checkPintAunz } from './rules.js';
import type { BusinessNumbers, PintAunz, PintAunzInput, PintAunzOptions } from './types.js';

export { PeppolUblError as PintAunzError } from '../../peppol-ubl/src/index.js';
export type * from './types.js';

/** IBT-024: what the file claims to conform to. */
export const CUSTOMIZATION_ID = 'urn:peppol:pint:billing-1@aunz-1';
/** IBT-023. */
export const PROFILE_ID = 'urn:peppol:bis:billing';

/** The tax both countries levy, as the format names it. */
const GST = 'GST';

const SPECIFICATION: Specification = { customizationId: CUSTOMIZATION_ID, profileId: PROFILE_ID, taxScheme: GST };

const text = (value: string | null | undefined): string | null => {
  const trimmed = (value ?? '').trim();
  return trimmed === '' ? null : trimmed;
};

/** A number as its register writes it: no space, dot or dash. */
const compact = (value: string | null | undefined): string | null => text(text(value)?.replace(/[\s.-]/g, ''));

/** What identifies a business in each of the two countries. */
interface Country {
  /** What the business number is called. */
  number: keyof BusinessNumbers;
  /** The ISO 6523 scheme of the business number, which the rules ask for by name. */
  scheme: string;
  /** The shape of a business number. */
  business: RegExp;
  /** A GST registration number as the specification writes it, or null where the text is not one. */
  gst(digits: string): string | null;
  /** The business number a GST registration number contains, where it contains one. */
  businessOf(gst: string): string | null;
}

const COUNTRIES: Readonly<Record<string, Country>> = {
  // The ABN, eleven digits, is the GST registration number too; a GST branch
  // registers under the ABN followed by three digits of its own.
  AU: {
    number: 'ABN',
    scheme: '0151',
    business: /^\d{11}$/,
    gst: (digits) => (/^\d{11}(\d{3})?$/.test(digits) ? digits : null),
    businessOf: (gst) => gst.slice(0, 11),
  },
  // The NZBN is a Global Location Number, and the GST number is another number:
  // nine digits, an older one of eight written with a zero before it.
  NZ: {
    number: 'NZBN',
    scheme: '0088',
    business: /^\d{13}$/,
    gst: (digits) => (/^\d{8,9}$/.test(digits) ? digits.padStart(9, '0') : null),
    businessOf: () => null,
  },
};

function partyOf(party: PartyModel, taxNumber: string | null | undefined, numbers: BusinessNumbers | null | undefined): PartyModel {
  const code = party.address?.country ?? '';
  const country = COUNTRIES[code];
  const written = compact(taxNumber)?.toUpperCase() ?? null;
  if (country === undefined) {
    // Elsewhere: the numbers as the books hold them, under the usual name of the tax.
    return {
      ...party,
      vatId: written,
      taxSchemes: written === null ? [] : [{ companyId: written, schemeId: null, taxScheme: 'VAT' }],
    };
  }
  const digits = written?.startsWith(code) ? written.slice(code.length) : written;
  const gst = digits === null ? null : country.gst(digits);
  const registration = compact(party.legalId);
  const business =
    compact(numbers?.[country.number]) ??
    (registration !== null && country.business.test(registration) ? registration : null) ??
    (gst === null ? null : country.businessOf(gst));
  // What is not a GST number is written as the books hold it.
  const taxId = gst ?? digits;
  return {
    ...party,
    vatId: taxId,
    // A number of another register is written without a scheme, and reported.
    legalId: business ?? party.legalId,
    legalIdScheme: business === null ? null : country.scheme,
    taxSchemes: taxId === null ? [] : [{ companyId: taxId, schemeId: null, taxScheme: GST }],
  };
}

/** A BSB and an account number, kept in the books as one identifier: the format has a place for each. */
function paymentOf(payment: DocumentModel['payment'], accountScheme: string | null): DocumentModel['payment'] {
  if (payment === null || payment.iban === null || accountScheme !== 'bsb-account') return payment;
  const [, bsb, account] = /^(\d{6})(\d+)$/.exec(payment.iban.replace(/[\s-]/g, '')) ?? [];
  return bsb === undefined || account === undefined ? payment : { ...payment, iban: account, bic: bsb };
}

/** The model of the standard, with what PINT A-NZ asks beyond it. */
function buildPintAunzModel(input: PintAunzInput, options: PintAunzOptions): DocumentModel {
  const { header } = input;
  const base = buildModel(input, options);
  const model: DocumentModel = {
    ...base,
    seller: partyOf(base.seller, header.seller_vat_number, options.sellerNumbers),
    buyer: partyOf(base.buyer, header.buyer_vat_number, options.buyerNumbers),
    payment: paymentOf(base.payment, text(header.payee_account_scheme)),
  };
  const accounting = options.accounting ?? null;
  const currency = text(accounting?.currency)?.toUpperCase() ?? null;
  if (accounting !== null && currency !== null && currency !== base.currency) {
    const taxTotal = parseDecimal(accounting.taxTotal);
    if (taxTotal === null) throw new PeppolUblError(`the tax in ${currency} is not an amount: ${String(accounting.taxTotal)}`);
    model.taxCurrency = { currency, taxTotal, rate: null };
  }
  return model;
}

/**
 * Writes the document.
 *
 * Throws a `PintAunzError` for what would make the file absurd: a document
 * that is not a sale, that was never numbered, that has no currency or no
 * line, an amount or a date that is not one. Everything else comes back as a
 * violation, beside a file that says what it was given.
 */
export function generatePintAunz(input: PintAunzInput, options: PintAunzOptions = {}): PintAunz {
  if (!input || !input.header) throw new PeppolUblError('no document was given');
  const model = buildPintAunzModel(input, options);
  return {
    file: writeUbl(model, SPECIFICATION),
    filename: filenameOf(model.number, model.kind),
    violations: checkPintAunz(model),
  };
}
