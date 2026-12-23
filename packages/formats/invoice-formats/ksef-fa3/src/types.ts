/**
 * The shapes this package reads and returns.
 *
 * An FA(3) file is written from one posted document as the books hold it:
 * one row of `document_header`, the rows of `document_line_items` and the rows
 * of `document_tax_summary` in [Ekwo OS](https://github.com/Ekwo-ai/ekwo-os),
 * plus the treatment of each tax — what kind of operation it records — and
 * what only the caller can say: the moment the file is generated, and the
 * identifier the national system gave the invoice a correction corrects.
 *
 * The rows arrive as `Row`, a record of columns, because that is what a
 * database read returns. A row that carries more is accepted as it is, and
 * nothing is filled in for a column that is absent: what the file needs and
 * the row does not say is named in `violations`.
 */

/** A row as a database read returns it: columns by name. */
export type Row = Readonly<Record<string, unknown>>;

/**
 * The columns of `document_header` the file reads.
 *
 * `seller_*` is the company that keeps the books and issues the invoice,
 * Podmiot1; `buyer_*` its customer, Podmiot2.
 */
export interface DocumentHeaderRow {
  /** `sale_invoice` (RodzajFaktury VAT) or `sale_credit_note` (KOR). Anything else is refused. */
  doc_type: string;
  /** P_2. A document without one was never issued, and is refused. */
  number: string | null;
  /** P_1, the date of issue. */
  document_date: string | null;
  /** P_6, written where it differs from the date of issue. */
  delivery_date?: string | null;
  /** KodWaluty. */
  currency_code: string | null;
  /** P_15. */
  amount_total?: unknown;
  /** Platnosc/TerminPlatnosci/Termin. */
  due_date?: string | null;
  /** UNTDID 4461, written as Platnosc/FormaPlatnosci where the list has a counterpart. */
  payment_means_code?: string | null;
  /** Platnosc/RachunekBankowy/NrRB. */
  payee_iban?: string | null;
  /** Platnosc/RachunekBankowy/SWIFT. */
  payee_bic?: string | null;
  /** PrzyczynaKorekty, on a correction. */
  note?: string | null;

  /** Podmiot1/DaneIdentyfikacyjne/Nazwa, before `seller_name`. */
  seller_legal_name?: string | null;
  seller_name?: string | null;
  /** Podmiot1/DaneIdentyfikacyjne/NIP: ten digits, with or without the country prefix. */
  seller_vat_number?: string | null;
  seller_address_line1?: string | null;
  seller_address_line2?: string | null;
  seller_postal_code?: string | null;
  seller_city?: string | null;
  seller_country?: string | null;
  seller_email?: string | null;
  seller_phone?: string | null;

  buyer_name?: string | null;
  /** Podmiot2: a NIP, a VAT number of another Member State, or another tax identifier. */
  buyer_vat_number?: string | null;
  buyer_address_line1?: string | null;
  buyer_address_line2?: string | null;
  buyer_postal_code?: string | null;
  buyer_city?: string | null;
  buyer_country?: string | null;
}

/**
 * The columns of `document_line_items` the file reads, one FaWiersz each. A
 * line whose `line_type` is neither null nor `product` (a section, a note) is
 * not written.
 */
export interface DocumentLineRow {
  line_type?: string | null;
  /** P_7, with `item_description` after it. */
  item_name?: string | null;
  item_description?: string | null;
  /** Indeks: the seller's own code of the product. */
  seller_item_identifier?: string | null;
  /** P_8B. */
  quantity?: unknown;
  /** P_8A, as the books hold it. */
  unit_code?: string | null;
  /** P_9A, net of VAT. */
  unit_price?: unknown;
  /** A price keyed with its tax in it has no net unit price in the books, and is reported. */
  unit_price_includes_tax?: boolean | null;
  /** P_11. */
  amount_untaxed?: unknown;
  /** The tax of the line, which finds its row of `document_tax_summary` and the rate code there. */
  tax_id?: string | null;
}

/**
 * The columns of `document_tax_summary` the file reads, with the treatment of
 * the tax: one P_13 (and P_14) group each.
 */
export interface DocumentTaxRow {
  tax_id?: string | null;
  tax_code?: string | null;
  /** UNCL 5305, read where `tax_treatment` says nothing. */
  vat_category?: string | null;
  tax_rate?: unknown;
  base_amount?: unknown;
  /** P_14_x: the tax the customer is charged. */
  tax_charged?: unknown;
  /** P_19A: the provision an exempt supply is exempt under. */
  exemption_reason?: string | null;
  /**
   * What kind of operation the tax records, in the vocabulary of Ekwo OS
   * (`taxes.treatment`): `domestic`, `intracom_goods`, `intracom_services`,
   * `export`, `exempt`, `domestic_reverse_charge`, `not_subject`. It decides
   * the rate code of P_12 and the group of P_13.
   */
  tax_treatment?: string | null;
}

export interface KsefFa3Input {
  header: Row;
  lines: readonly Row[];
  taxes: readonly Row[];
  /** DataWytworzeniaFa: the moment the file is generated, ISO 8601 with its offset. */
  generatedAt: string;
  /** The invoice a correction corrects: DaneFaKorygowanej. */
  preceding?: {
    number: string;
    issueDate?: string | null;
    /** The number the national system gave it, where it was issued through the system. */
    identifier?: string | null;
  } | null;
  /**
   * Where the invoice is in another currency than the books': the tax of each
   * tax code as the entry posted it in the books' currency (P_14_xW).
   */
  accounting?: { currency: string; rate: string; taxes: Readonly<Record<string, string>> } | null;
  /** What the books do not record and the file asks; each "no" when left out. */
  flags?: {
    /** P_16: the supplier accounts for the tax on a cash basis. */
    cashAccounting?: boolean;
    /** P_18A: the split payment mechanism applies to this invoice. */
    splitPayment?: boolean;
    /** Podmiot2/JST: the invoice concerns a subordinate unit of a local government. */
    localGovernmentUnit?: boolean;
    /** Podmiot2/GV: the invoice concerns a member of a VAT group. */
    vatGroupMember?: boolean;
  };
  /** Naglowek/SystemInfo: the name of the system that wrote the file. */
  systemInfo?: string | null;
}

/** One rule the file breaks, by the element of the structure it is about. */
export interface Violation {
  code: string;
  message: string;
  /** The line it is on, by its NrWierszaFa. */
  line?: string;
}

export interface WrittenFa3 {
  content: string;
  filename: string;
  mediaType: 'application/xml';
  /** `VAT` for an invoice, `KOR` for a correction. */
  rodzajFaktury: 'VAT' | 'KOR';
  violations: Violation[];
}

export interface KsefFa3Format {
  format: 'ksef-fa3';
  brick: string;
  syntax: string;
  specification: string;
  write(input: KsefFa3Input): WrittenFa3;
}
