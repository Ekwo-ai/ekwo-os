/** What the package reads beyond the rows of `peppol-ubl`, and what it returns. */

import type {
  DocumentHeaderRow,
  DocumentLineRow,
  DocumentTaxRow,
  Numeric,
  PeppolUblOptions,
  Violation,
} from '../../peppol-ubl/src/index.js';

export type {
  DocumentHeaderRow,
  DocumentLineRow,
  DocumentTaxRow,
  ElectronicAddress,
  Violation,
} from '../../peppol-ubl/src/index.js';

export interface PintSgHeaderRow extends DocumentHeaderRow {
  /** BT-SG-003: a UUID that is the document's own. The identifier the books keep it under is one. */
  document_id?: string | null;
}

/**
 * A posted sales document, as three reads of the books.
 *
 * `vat_category` holds the letters of UNCL5305, from which the category of
 * Singapore is worked out, or that category itself. An exempt line says which
 * of the two exempt categories it is in as its exemption code — `ES33` or
 * `ESN33` — in `tax_exemption_code` on the line and `exemption_code` on the
 * tax.
 */
export interface PintSgInput {
  header: PintSgHeaderRow;
  lines: readonly DocumentLineRow[];
  taxes: readonly DocumentTaxRow[];
}

export interface PintSgOptions extends Pick<PeppolUblOptions, 'sellerEndpoint' | 'buyerEndpoint' | 'precedingInvoice'> {
  /**
   * For a document in another currency than the Singapore dollar: the currency
   * of the books, the rate the document was posted at — units of the
   * document's currency for one unit of it — and the tax as posted in it.
   */
  accounting?: { currency: string; rate: Numeric; taxTotal: Numeric } | null;
}

export interface PintSg {
  /** The XML, as text. */
  file: string;
  /** A name for it. The network imposes none. */
  filename: string;
  /** Every published rule the file breaks, by its identifier. Empty is the only state to send in. */
  violations: Violation[];
}
