/**
 * The shapes this package reads and returns.
 *
 * A report is written from the posted documents and the payments of one
 * period as the books hold them: for each document one row of
 * `document_header`, the rows of `document_line_items` and the rows of
 * `document_tax_summary` in [Ekwo OS](https://github.com/Ekwo-ai/ekwo-os),
 * plus what only the sender knows — which transmission this is, when it is
 * created, and which accredited platform sends it.
 *
 * The rows arrive as `Row`, a record of columns, because that is what a
 * database read returns; the interfaces below say which columns are read and
 * what each becomes in the file. A row that carries more is accepted as it
 * is, and nothing is ever filled in for a column that is absent: what the
 * file needs and the row does not say is named in `violations`.
 *
 * In `document_header` the company is always the `seller_*` side and its
 * contact the `buyer_*` side, whatever the kind of document. On a purchase
 * the roles turn round: the contact is the supplier, the company the buyer.
 * This package reads them that way, and writes each party where the
 * specification expects it.
 */

/** A row as a database read returns it: columns by name. */
export type Row = Readonly<Record<string, unknown>>;

/** A `numeric` as it is read from the database. A string keeps every digit. */
export type Numeric = string | number;

/** ISO-8601 calendar date, `YYYY-MM-DD`. */
export type IsoDate = string;

/** What a transmission carries. The two are sent apart (rule G6.29). */
export type ReportData = 'transactions' | 'payments';

/** The columns of `document_header` a report reads. */
export interface DocumentHeaderRow {
  /** `sale_invoice`, `sale_credit_note`, `purchase_invoice` or `purchase_credit_note`. */
  doc_type: string;
  /** TT-19 / TT-91 for a sale: the number the company gave it. */
  number: string | null;
  /** TT-19 for a purchase: the number the supplier gave it (`documents.supplier_reference`). */
  supplier_reference?: string | null;
  /** TT-20 / TT-102, and the day a sale to a person who is not taxable is totalled under (TT-77). */
  document_date: IsoDate;
  /** TT-201, where the document has one. */
  due_date?: IsoDate | null;
  /** TT-22 / TT-78. */
  currency_code: string;
  amount_untaxed: Numeric;
  amount_tax: Numeric;
  amount_total: Numeric;

  /** The company: TT-14 and the seller or the buyer of the invoice. */
  seller_name: string | null;
  seller_legal_name?: string | null;
  seller_vat_number?: string | null;
  /** The company's registration number: its SIRET (14 digits) or its SIREN (9). */
  seller_registration_number?: string | null;
  /** `{"<ISO 6523 scheme>": "<identifier>"}`: `0002` is the SIREN, `0009` the SIRET. */
  seller_identifiers?: Readonly<Record<string, string>> | null;
  seller_country?: string | null;

  /** The contact: the customer of a sale, the supplier of a purchase. */
  buyer_name: string | null;
  buyer_vat_number?: string | null;
  buyer_registration_number?: string | null;
  buyer_identifiers?: Readonly<Record<string, string>> | null;
  buyer_country?: string | null;

  /** TT-30 / TT-31: the invoice a credit note credits, as Ekwo OS links it (`documents.reversed_document_id`). */
  rectified_number?: string | null;
  rectified_date?: IsoDate | null;
}

/** The columns of `document_line_items` a report reads. */
export interface DocumentLineRow {
  /** `product` lines are what was sold; a section or a note is layout and is skipped. */
  line_type?: string | null;
  item_name?: string | null;
  /** `goods` or `service`: decides TLB1 or TPS1 for a sale to a person who is not taxable, and B1, S1 or M1 (TT-28). */
  product_kind?: string | null;
  /** The tax of the line, to find its row in `document_tax_summary`. */
  tax_id?: string | null;
  vat_category?: string | null;
  vat_rate?: Numeric | null;
  /** The line's amount without tax. */
  amount_untaxed: Numeric;
}

/** The columns of `document_tax_summary` a report reads: one TG-23 each. */
export interface DocumentTaxRow {
  tax_id?: string | null;
  tax_code?: string | null;
  /** UNTDID 5305 (TT-56). */
  vat_category: string | null;
  /** TT-57 / TT-86 / TT-93. */
  tax_rate?: Numeric | null;
  /** TT-54. */
  base_amount: Numeric;
  /** TT-55. */
  tax_charged: Numeric;
  /** VATEX code (TT-59). */
  exemption_code?: string | null;
  /** TT-58. */
  exemption_reason?: string | null;
  /** Whether the tax falls due when the price is received: the payments reported are the payments on these taxes. */
  cash_basis?: boolean | null;
  /**
   * TT-81 for this tax, where the pack says it (`einvoicing.fiscalisation.tax_attributes`):
   * `TMA1` for a margin scheme, `TNT1` for an operation not taxed in France.
   * It wins over what the line's kind decides.
   */
  ereporting_category?: string | null;
}

/** One posted document. */
export interface ReportedDocument {
  header: Row;
  lines: readonly Row[];
  taxes: readonly Row[];
  /**
   * The document in the company's currency, where it is in another: the
   * rate it was posted at and the tax of each tax code as the entry posted
   * it. The tax of a report is in euros (rule G6.23).
   */
  accounting?: { currency: string; rate: string; taxes: Readonly<Record<string, string>> } | null;
}

/** One payment received, as far as it settled one document. */
export interface ReportedPayment {
  /** The document it settled, as `ReportedDocument` describes it. */
  document: ReportedDocument;
  /** TT-92 / TT-96. */
  paidOn: IsoDate;
  /** What the payment settled of that document, tax included, in the document's currency. */
  amount: Numeric;
}

/** The accredited platform (plateforme agréée) that sends the file: TG-3. */
export interface Platform {
  /** TT-8: the platform's registration number (matricule), four characters (rule G6.22). */
  id: string;
  /** TT-9. */
  name: string;
}

/** One report to write. */
export interface ReportInput {
  data: ReportData;
  /** TT-17 / TT-18 or TT-89 / TT-90. */
  period: { start: IsoDate; end: IsoDate };
  /** TT-1: unique per period and declarant (G8.05). The role code is appended for the second file of a period. */
  transmissionId: string;
  /** TT-4: `IN` for the first transmission of the period, `RE` for the one that replaces it whole. */
  kind?: 'initial' | 'corrective';
  /** TT-3: when the file is created, ISO 8601 with its offset; written as AAAAMMJJHHMMSS. */
  generatedAt: string;
  /** TG-3. The specification accepts a file sent by an accredited platform only. */
  platform: Platform | null;
  /** What the period holds. A document outside its scope is named in `skipped`, never reported. */
  documents: readonly ReportedDocument[];
  payments: readonly ReportedPayment[];
}

/** A rule of the specification this file breaks, or something the file needs and the books do not carry. */
export interface Violation {
  /**
   * The code of the business rule in Annexe 7 (`G1.24`, `G6.28`), or of the
   * schema (`xsd:TT-21`) for a mandatory term; `input:<what>` for what is
   * missing from the books before it is missing from the file.
   */
  code: string;
  message: string;
  /** The document it concerns, by its number, where it concerns one. */
  document?: string;
}

/** A document of the period that is not reported, and why. */
export interface Skipped {
  document: string;
  reason: string;
}

/** One written file: one transmission, from one declarant role. */
export interface WrittenReport {
  /** The XML, as text, UTF-8. */
  content: string;
  filename: string;
  mediaType: string;
  data: ReportData;
  /** TT-15: `SE` when the company reports as the seller, `BY` as the buyer. */
  role: 'SE' | 'BY';
  /** How many invoices (TG-8, TG-34) and daily totals (TG-31, TG-37) it holds. */
  invoices: number;
  totals: number;
  /** Empty is the only state to send in. */
  violations: Violation[];
}

/** What `report` hands back: the files of the period, and the documents left out. */
export interface WrittenReports {
  files: WrittenReport[];
  skipped: Skipped[];
}

/**
 * The contract a reporting format answers in Ekwo OS: what the core of
 * Ekwo OS registers under the format name its country pack declares.
 */
export interface ReportingFormat {
  format: 'fr-ereporting';
  brick: '@ekwo-ai/invoice-formats/fr-ereporting';
  specification: string;
  report(input: ReportInput): WrittenReports;
}
