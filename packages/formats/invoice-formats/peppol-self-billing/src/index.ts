/**
 * A self-billed invoice or credit note as Peppol carries it: the document a
 * buyer issues in the name of its supplier, in UBL 2.1, in the profile Peppol
 * BIS Self-Billing 3.0 of the European standard EN 16931.
 *
 * Give it a posted purchase as the books hold it — the header, the lines and
 * the VAT breakdown — and it writes the file, a name for it, and every
 * published rule the file breaks. How the books become the model, the order of
 * the elements and the rules of the standard are
 * `@ekwo-ai/invoice-formats/peppol-ubl`'s; what is here is who is who, what
 * the document is, and what the profile says otherwise.
 *
 * The figures are the books' figures. Whether the buyer may issue the document
 * at all — an agreement with the supplier, its acceptance of each invoice — is
 * not something a file can show, and this package does not ask. Sources are in
 * the README. It reads no database, sends nothing and knows no accounting.
 */

import {
  type DocumentHeaderRow,
  type DocumentModel,
  PeppolUblError,
  type PeppolUblOptions,
  type Specification,
  buildModel,
  filenameOf,
  writeUbl,
} from '../../peppol-ubl/src/index.js';
import { checkSelfBilling } from './rules.js';
import type { SelfBilling, SelfBillingHeaderRow, SelfBillingInput, SelfBillingOptions } from './types.js';

export { PeppolUblError as SelfBillingError } from '../../peppol-ubl/src/index.js';
export type * from './types.js';

/** BT-24: what the file claims to conform to. */
export const CUSTOMIZATION_ID = 'urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:selfbilling:3.0';
/** BT-23: the one business process Peppol BIS Self-Billing 3.0 defines. */
export const PROFILE_ID = 'urn:fdc:peppol.eu:2017:poacc:selfbilling:01:1.0';

const SPECIFICATION: Specification = { customizationId: CUSTOMIZATION_ID, profileId: PROFILE_ID };

/** By the document of the books: the sale it is for its supplier, and its type (BT-3, UNTDID 1001). */
const KINDS: Readonly<Record<string, { sale: string; typeCode: string }>> = {
  purchase_invoice: { sale: 'sale_invoice', typeCode: '389' },
  purchase_credit_note: { sale: 'sale_credit_note', typeCode: '261' },
};

/**
 * The purchase, as the sale its supplier would have invoiced: the contact is
 * the seller, the company the buyer. The columns are named one by one, so
 * that nothing of the company is left standing on the side of the supplier.
 * Exported for the writer of another format that carries a self-billed invoice.
 */
export function asSale(header: SelfBillingHeaderRow, sale: string, account: SelfBillingOptions['supplierAccount']): DocumentHeaderRow {
  return {
    ...header,
    doc_type: sale,
    seller_name: header.buyer_name,
    seller_legal_name: null,
    seller_legal_form: null,
    seller_vat_number: header.buyer_vat_number ?? null,
    seller_registration_number: header.buyer_registration_number ?? null,
    seller_address_line1: header.buyer_address_line1 ?? null,
    seller_address_line2: header.buyer_address_line2 ?? null,
    seller_postal_code: header.buyer_postal_code ?? null,
    seller_city: header.buyer_city ?? null,
    seller_country: header.buyer_country ?? null,
    seller_region: header.buyer_region ?? null,
    seller_email: header.buyer_email ?? null,
    seller_phone: header.buyer_phone ?? null,
    seller_peppol_scheme: header.buyer_peppol_scheme ?? null,
    seller_peppol_identifier: header.buyer_peppol_identifier ?? null,
    // BT-44 is the legal name of the buyer, and the books hold it.
    buyer_name: header.seller_legal_name?.trim() ? header.seller_legal_name : header.seller_name,
    buyer_vat_number: header.seller_vat_number ?? null,
    buyer_registration_number: header.seller_registration_number ?? null,
    buyer_address_line1: header.seller_address_line1 ?? null,
    buyer_address_line2: header.seller_address_line2 ?? null,
    buyer_postal_code: header.seller_postal_code ?? null,
    buyer_city: header.seller_city ?? null,
    buyer_country: header.seller_country ?? null,
    buyer_region: header.seller_region ?? null,
    buyer_email: header.seller_email ?? null,
    buyer_peppol_scheme: header.seller_peppol_scheme ?? null,
    buyer_peppol_identifier: header.seller_peppol_identifier ?? null,
    // The account of the header may be the company's own: only a given one is written.
    payee_iban: account?.account ?? null,
    payee_bic: account?.bic ?? null,
    payee_account_scheme: null,
    payee_account_identifier: null,
    payee_bank_scheme: null,
    payee_bank_identifier: null,
  };
}

function buildSelfBillingModel(input: SelfBillingInput, options: SelfBillingOptions): DocumentModel {
  const { header, lines, taxes } = input;
  const kind = Object.hasOwn(KINDS, header.doc_type) ? KINDS[header.doc_type] : undefined;
  if (kind === undefined) {
    throw new PeppolUblError(
      `a ${String(header.doc_type)} is not a document its buyer issues: only a purchase invoice and a purchase credit note are`,
    );
  }
  const given: PeppolUblOptions = {
    ...(options.supplierEndpoint === undefined ? {} : { sellerEndpoint: options.supplierEndpoint }),
    ...(options.buyerEndpoint === undefined ? {} : { buyerEndpoint: options.buyerEndpoint }),
    ...(options.supplierRegistrationScheme === undefined ? {} : { sellerRegistrationScheme: options.supplierRegistrationScheme }),
    ...(options.buyerRegistrationScheme === undefined ? {} : { buyerRegistrationScheme: options.buyerRegistrationScheme }),
    ...(options.precedingInvoice === undefined ? {} : { precedingInvoice: options.precedingInvoice }),
  };
  return { ...buildModel({ header: asSale(header, kind.sale, options.supplierAccount), lines, taxes }, given), typeCode: kind.typeCode };
}

/**
 * Writes the document.
 *
 * Throws a `SelfBillingError` for what would make the file absurd: a document
 * that is not a purchase, that was never numbered, that has no currency or no
 * line, an amount or a date that is not one. Everything else comes back as a
 * violation, beside a file that says what it was given.
 */
export function generateSelfBilling(input: SelfBillingInput, options: SelfBillingOptions = {}): SelfBilling {
  if (!input || !input.header) throw new PeppolUblError('no document was given');
  const model = buildSelfBillingModel(input, options);
  return {
    file: writeUbl(model, SPECIFICATION),
    filename: `self-billed-${filenameOf(model.number, model.kind)}`,
    violations: checkSelfBilling(model),
  };
}
