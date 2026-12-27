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

export type { DocumentHeaderRow, ElectronicAddress, Violation };

/** A line, with the one fact e-SLOG asks of some of them that no column says. */
export interface EslogLineRow extends DocumentLineRow {
  /**
   * NBT-053, on a line whose tax the buyer owes under the domestic reverse
   * charge: the rate, in percent, the buyer works that tax out at. The line
   * itself charges nothing. Ekwo OS keeps it in the attributes of the line or
   * of its product.
   */
  reverse_charge_rate?: Numeric | null;
}

/** A tax of the breakdown, with the kind of operation it records. */
export interface EslogTaxRow extends DocumentTaxRow {
  /** `domestic_reverse_charge` where the supply is taxed in the seller's country and the buyer owes the tax. */
  tax_treatment?: string | null;
}

/** A posted sales document, as three reads of the books. */
export interface EslogInput {
  header: DocumentHeaderRow;
  lines: readonly EslogLineRow[];
  taxes: readonly EslogTaxRow[];
}

export interface EslogOptions extends Pick<PeppolUblOptions, 'sellerEndpoint' | 'buyerEndpoint' | 'precedingInvoice'> {
  /** BT-32, the tax number of a seller that is not identified for VAT. */
  sellerTaxNumber?: string | null;
  /** NBT-013, the tax number of a buyer that is not identified for VAT. */
  buyerTaxNumber?: string | null;
  /**
   * BT-6 and BT-111, for a document in another currency than the one its VAT is
   * accounted in: that currency, and the total VAT in it as it was posted.
   */
  accounting?: { currency: string; taxTotal: Numeric } | null;
}

/** What {@link generateEslog} returns. */
export interface Eslog {
  /** The XML, UTF-8. */
  file: string;
  filename: string;
  violations: Violation[];
}
