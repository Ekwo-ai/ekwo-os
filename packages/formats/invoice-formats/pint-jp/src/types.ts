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

export interface PintJpTaxRow extends DocumentTaxRow {
  /** The code the books hold the tax under, which `accounting.taxes` is keyed by. */
  tax_code?: string | null;
}

/** A posted sales document, as three reads of the books. */
export interface PintJpInput {
  header: DocumentHeaderRow;
  lines: readonly DocumentLineRow[];
  taxes: readonly PintJpTaxRow[];
}

export interface PintJpOptions extends Pick<PeppolUblOptions, 'sellerEndpoint' | 'buyerEndpoint' | 'precedingInvoice'> {
  /**
   * For a document in another currency than the yen: the currency of the
   * books, and each tax as posted in it, by its code (IBT-006, IBG-38).
   */
  accounting?: { currency: string; taxes: Readonly<Record<string, Numeric>> } | null;
}

export interface PintJp {
  /** The XML, as text. */
  file: string;
  /** A name for it. The network imposes none. */
  filename: string;
  /** Every published rule the file breaks, by its identifier. Empty is the only state to send in. */
  violations: Violation[];
}
