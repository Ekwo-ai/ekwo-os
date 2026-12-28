/** What the package reads beyond the rows of `peppol-ubl`, and what it returns. */

import type { Numeric, PeppolUblInput, PeppolUblOptions, Violation } from '../../peppol-ubl/src/index.js';

export type {
  DocumentHeaderRow,
  DocumentLineRow,
  DocumentTaxRow,
  ElectronicAddress,
  Violation,
} from '../../peppol-ubl/src/index.js';

/** A posted sales document, as three reads of the books. */
export type PintAunzInput = PeppolUblInput;

/** The business numbers of a party: a company may be registered in both countries. */
export interface BusinessNumbers {
  /** The Australian Business Number, eleven digits. */
  ABN?: string | null;
  /** The New Zealand Business Number, thirteen digits. */
  NZBN?: string | null;
}

export interface PintAunzOptions extends Pick<PeppolUblOptions, 'sellerEndpoint' | 'buyerEndpoint' | 'precedingInvoice'> {
  /**
   * IBT-030 and IBT-047: what a party is registered under, of which the one of
   * its country is written. Left out, it is the registration number of the
   * header where that number is one, and in Australia the ABN the GST
   * registration number starts with.
   */
  sellerNumbers?: BusinessNumbers | null;
  buyerNumbers?: BusinessNumbers | null;
  /**
   * For a document in another currency than the books: the currency of the
   * books, and the tax of the document as posted in it (IBT-006, IBT-111).
   */
  accounting?: { currency: string; taxTotal: Numeric } | null;
}

export interface PintAunz {
  /** The XML, as text. */
  file: string;
  /** A name for it. The network imposes none. */
  filename: string;
  /** Every published rule the file breaks, by its identifier. Empty is the only state to send in. */
  violations: Violation[];
}
