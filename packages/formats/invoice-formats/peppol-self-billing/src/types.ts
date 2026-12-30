/** What the package reads, in the rows of `peppol-ubl`, and what it returns. */

import type {
  DocumentHeaderRow,
  DocumentLineRow,
  DocumentTaxRow,
  ElectronicAddress,
  IsoDate,
  Violation,
} from '../../peppol-ubl/src/index.js';

export type {
  DocumentHeaderRow,
  DocumentLineRow,
  DocumentTaxRow,
  ElectronicAddress,
  Violation,
} from '../../peppol-ubl/src/index.js';

/**
 * One row of `document_header`, of a purchase. The view names the company
 * whose books it reads `seller_*` and its contact `buyer_*`, whatever the
 * document: on a purchase the two change places in the file, and every other
 * type of this package names the parties as the file does.
 */
export interface SelfBillingHeaderRow extends DocumentHeaderRow {
  /** `purchase_invoice` or `purchase_credit_note`. A sale is refused: its seller issues it, in `peppol-ubl`. */
  doc_type: string;
  /** BT-1: the number the buyer issues the document under, not one the supplier gave. */
  number: string | null;
  /** The telephone of the contact, written as the supplier's (BT-42). */
  buyer_phone?: string | null;
}

/** A posted purchase the buyer invoices itself, as three reads of the books. */
export interface SelfBillingInput {
  header: SelfBillingHeaderRow;
  lines: readonly DocumentLineRow[];
  taxes: readonly DocumentTaxRow[];
}

export interface SelfBillingOptions {
  /** BT-34: where the supplier receives the document. Read before the address of the contact in the header. */
  supplierEndpoint?: ElectronicAddress;
  /** BT-49: where the company that issues it is registered. Read before the one in the header. */
  buyerEndpoint?: ElectronicAddress;
  /** BT-30-1 and BT-47-1: the ISO 6523 scheme of the registration number of each. */
  supplierRegistrationScheme?: string;
  buyerRegistrationScheme?: string;
  /**
   * BT-84 and BT-86: the account the supplier is paid into. The account of the
   * header is never written: where a document names none, `document_header`
   * gives the company's own, which on a purchase is the account of who pays.
   */
  supplierAccount?: { account: string; bic?: string | null };
  /** BG-3: the self-billed invoice a self-billed credit note credits. */
  precedingInvoice?: { number: string; issueDate?: IsoDate };
}

export interface SelfBilling {
  /** The XML, as text. */
  file: string;
  /** A name for it. The network imposes none. */
  filename: string;
  /** Every published rule the file breaks, by its identifier. Empty is the only state to send in. */
  violations: Violation[];
}
