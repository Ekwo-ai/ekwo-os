/**
 * The shapes this package reads and returns: those of
 * `@ekwo-ai/invoice-formats/peppol-ubl`, whose rows are the three reads of a
 * posted document, and the three facts XRechnung asks for beyond them.
 */

import type { PeppolUblInput, PeppolUblOptions, Violation } from '../../peppol-ubl/src/index.js';

export type {
  DocumentHeaderRow,
  DocumentLineRow,
  DocumentTaxRow,
  ElectronicAddress,
  Violation,
} from '../../peppol-ubl/src/index.js';

/** A posted sales document, as three reads of the books. */
export type XRechnungInput = PeppolUblInput;

export interface XRechnungOptions extends PeppolUblOptions {
  /**
   * BG-6, whom the buyer may ask: all three parts are mandatory (BR-DE-5 to
   * BR-DE-7). A part left out is read from the header — its telephone
   * (`seller_phone`), its e-mail address (`seller_email`) — and the contact
   * point (BT-41) is the name of the seller, whose telephone and address
   * those are.
   */
  sellerContact?: { name?: string | null; phone?: string | null; email?: string | null };
  /**
   * BT-32, the *Steuernummer* a tax office gave the seller, for one that has
   * no VAT identifier (BT-31) or names both.
   */
  sellerTaxNumber?: string | null;
}

export interface XRechnung {
  /** The XML, as text. */
  file: string;
  /** A name for it. The specification imposes none. */
  filename: string;
  /** Every fatal rule the file breaks. Empty is the only state to send in. */
  violations: Violation[];
}
