/** What the package reads beyond the rows of `peppol-ubl`, and what it returns. */

import type {
  DocumentHeaderRow,
  DocumentLineRow,
  DocumentTaxRow,
  ElectronicAddress,
  Numeric,
  PeppolUblOptions,
  Violation,
} from '../../peppol-ubl/src/index.js';

export type { DocumentTaxRow, ElectronicAddress, Violation };

export interface PintAeHeaderRow extends DocumentHeaderRow {
  /** BTAE-07, the unique identifier of the document: a UUID, the same each time the document is written. */
  document_id?: string | null;
}

/**
 * A line, with what PINT AE asks of some of them: facts of what was sold that
 * no column says, which Ekwo OS keeps in the attributes of the line or of its
 * product.
 */
export interface PintAeLineRow extends DocumentLineRow {
  /** IBT-158, the Harmonized System code of goods. */
  hs_code?: string | null;
  /** BTAE-17, the service accounting code of a service. */
  service_accounting_code?: string | null;
  /** IBT-157, a GTIN (ISO 6523 scheme 0160). Mandatory on a line under reverse charge. */
  gtin?: string | null;
  /** BTAE-09, a code of {@link REVERSE_CHARGE_GOODS}. Mandatory on a line under reverse charge. */
  reverse_charge_goods?: string | null;
  /** BTAE-03, a code of {@link CREDIT_REASONS}: why a credit note credits this line. */
  credit_reason?: string | null;
}

/** A posted sales document, as three reads of the books. */
export interface PintAeInput {
  header: PintAeHeaderRow;
  lines: readonly PintAeLineRow[];
  taxes: readonly DocumentTaxRow[];
}

/** What a registration number is, by the codes of PINT AE (BTAE-15, BTAE-16). */
export type RegistrationType = 'TL' | 'EID' | 'PAS' | 'CD';

/** IBT-030 and IBT-047: the number a party is registered under. */
export interface Registration {
  /** `TL` a commercial or trade licence, `EID` an Emirates ID, `PAS` a passport, `CD` a Cabinet decision. */
  type: RegistrationType;
  id: string;
  /** The authority that issued a licence (BTAE-12, BTAE-11), or the country that issued a passport (BTAE-18, BTAE-19). */
  issuer?: string | null;
}

export interface PintAeOptions extends Pick<PeppolUblOptions, 'sellerEndpoint' | 'buyerEndpoint' | 'precedingInvoice'> {
  /** Left out, the registration number of the header is written without a type, which is reported where one is asked for. */
  sellerRegistration?: Registration | null;
  buyerRegistration?: Registration | null;
  /** BTAE-03, beside the reasons the lines carry. */
  creditReasons?: readonly string[];
  /**
   * For a document in another currency than the dirham: the currency of the
   * books, the rate the document was posted at — units of the document's
   * currency for one unit of it — and the tax of the document as posted in it.
   */
  accounting?: { currency: string; rate: Numeric; taxTotal: Numeric } | null;
}

export interface PintAe {
  /** The XML, as text. */
  file: string;
  /** A name for it. The network imposes none. */
  filename: string;
  /** Every published rule the file breaks, by its identifier. Empty is the only state to send in. */
  violations: Violation[];
}
