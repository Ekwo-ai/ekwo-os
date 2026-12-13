/**
 * Types of the Ekwo OS schema.
 *
 * Hand written rather than generated, so they stay readable and so the
 * package has no build-time dependency on a running database. They mirror
 * `supabase/migrations/`; `docs/schema.md` is the prose version.
 */

export type Uuid = string;
/** ISO 8601 calendar date, `YYYY-MM-DD`. */
export type IsoDate = string;
/** ISO 8601 timestamp with time zone. */
export type IsoTimestamp = string;
/** Postgres `numeric`, carried as a string so no cent is lost to a float. */
export type Decimal = string;

/**
 * One vocabulary for the whole installation. `instance_admin` is held by a
 * row in `instance_admins`; the others are per company and live in
 * `company_members`, which refuses `instance_admin` by check constraint.
 * `client` is the person whose company it is, in the installation of whoever
 * keeps their books: every read, and handing a piece over.
 */
export type MemberRole = 'instance_admin' | 'owner' | 'accountant' | 'viewer' | 'client';

export type CompanyRole = Exclude<MemberRole, 'instance_admin'>;

export type InstanceEdition = 'community' | 'cloud';

/**
 * The installation itself: exactly one row, written by the installer.
 *
 * There is no `tenant_id` in this schema because the instance is the tenant.
 * `contact_email` and `registered_at` are an opt-in: they are empty on a
 * fresh install, nothing writes them unless the operator asks, and nothing
 * checks them.
 */
export interface Instance {
  id: 1;
  instance_id: Uuid;
  organization_name: string;
  country: string;
  edition: InstanceEdition;
  schema_version: string;
  installed_at: IsoTimestamp;
  contact_email: string | null;
  registered_at: IsoTimestamp | null;
}

/**
 * An instance administrator: creates companies and invites members. The
 * table name is the role, so there is no role column. `user_id` is a real
 * foreign key onto the customer's own `auth.users`.
 */
export interface InstanceAdmin {
  user_id: Uuid;
  created_at: IsoTimestamp;
}

/** True when the operator has opted into being registered with Ekwo. */
export function isRegistered(instance: Instance): boolean {
  return instance.registered_at !== null;
}

export const ACCOUNT_TYPES = [
  'asset_receivable',
  'asset_cash',
  'asset_current',
  'asset_prepayments',
  'asset_fixed',
  'asset_non_current',
  'liability_payable',
  'liability_credit_card',
  'liability_current',
  'liability_non_current',
  'equity',
  'equity_retained',
  'income',
  'income_other',
  'expense',
  'expense_direct_cost',
  'expense_depreciation',
  'off_balance',
] as const;

export type AccountType = (typeof ACCOUNT_TYPES)[number];

export type InternalGroup = 'asset' | 'liability' | 'equity' | 'income' | 'expense' | 'off_balance';

/** The balance-sheet group of an account type, as the database derives it. */
export function internalGroup(type: AccountType): InternalGroup {
  if (type === 'off_balance') return 'off_balance';
  const prefix = type.split('_')[0];
  switch (prefix) {
    case 'asset':
      return 'asset';
    case 'liability':
      return 'liability';
    case 'equity':
      return 'equity';
    case 'income':
      return 'income';
    default:
      return 'expense';
  }
}

export type JournalType = 'sales' | 'purchase' | 'bank' | 'cash' | 'general' | 'opening';
export type EntryState = 'draft' | 'posted' | 'cancelled';
export type ContactType = 'customer' | 'supplier' | 'both' | 'employee' | 'other';

export type DocType =
  | 'sale_invoice'
  | 'sale_credit_note'
  | 'sale_quote'
  | 'purchase_invoice'
  | 'purchase_credit_note'
  | 'purchase_order';

export type DocState = 'draft' | 'posted' | 'cancelled';
export type PaymentState = 'not_paid' | 'partially_paid' | 'paid' | 'overpaid' | 'reversed';
export type DocumentLineType = 'product' | 'section' | 'note';
export type TaxAmountType = 'percent' | 'fixed';
export type TaxScope = 'sale' | 'purchase' | 'both';
export type TaxDocumentKind = 'invoice' | 'credit_note';
export type TaxPostingType = 'base' | 'tax';

/**
 * How an operation is treated for the return, in the order the Postgres enum
 * `tax_treatment` declares them.
 *
 * A value, not a union of string literals, because three places say this list
 * — the enum, `packs/schema/pack.1.json` and this file — and until one of them
 * could be read at runtime nothing compared them. `tests/vat_codes.test.ts`
 * now does, in order, so a treatment added to the database and forgotten here
 * fails rather than silently narrowing what a pack may declare.
 *
 * `foreign_services_received` is a service bought from a supplier who is not
 * established in the buyer's country and who charges no tax on it, the buyer
 * accounting for it themselves under the general business-to-business rule of
 * articles 44 and 196 of Directive 2006/112/EC. It is the sibling of
 * `intracom_acquisition_services` for a supplier the European Union rules do not
 * reach, and it says nothing about where that supplier is: the rule is about
 * establishment, not about membership of the European Union.
 *
 * `self_assessed` is a tax a buyer owes **directly to an administration under
 * that administration's own law**, and computes and declares themselves:
 * American use tax, imposed on the buyer and not on a supplier the levying
 * State can reach. It is not the reverse charge beside it, which moves the
 * liability for a value added tax from a supplier who was relieved of it and
 * which the buyer deducts again at the other end. Nothing is deducted here,
 * and whether the tax is a cost is said by the postings.
 */
export const TAX_TREATMENTS = [
  'domestic',
  'domestic_reverse_charge',
  'self_assessed',
  'intracom_goods',
  'intracom_services',
  'intracom_triangular',
  'intracom_acquisition_goods',
  'intracom_acquisition_services',
  'foreign_services_received',
  'export',
  'import',
  'exempt',
  'not_subject',
] as const;

export type TaxTreatment = (typeof TAX_TREATMENTS)[number];

/**
 * What a tax turns on that the ledger cannot see.
 *
 * A closed vocabulary, written in the same three places as the treatments
 * above and compared by the same test. It records **what the question is**
 * and never how to answer it: there is no value beside any of these words —
 * no threshold amount, no certificate number, no operator and no expression —
 * because a pack that could carry the test would be a pack that executes.
 * The amount a threshold is set at and the contents a certificate must have
 * are in the article the tax already cites.
 *
 * - `buyer_certificate`: the buyer hands the seller a document the seller has
 *   to hold and be able to produce — the American resale certificate.
 * - `buyer_status`: a quality of the buyer the statute names, such as a
 *   government body the law exempts as such.
 * - `transport_evidence`: proof that what was sold went where the exemption
 *   requires it to have gone.
 * - `seller_threshold`: a running total the seller crossed, or has not —
 *   economic nexus, a distance-selling limit, a small-business franchise.
 * - `supply_nature`: what is supplied, classified more finely than any ledger
 *   holds it: food products, but not hot, carbonated or alcoholic ones.
 */
export const TAX_CONDITIONS = [
  'buyer_certificate',
  'buyer_status',
  'transport_evidence',
  'seller_threshold',
  'supply_nature',
] as const;

export type TaxCondition = (typeof TAX_CONDITIONS)[number];

export type PaymentDirection = 'inbound' | 'outbound';
export type BankTransactionState = 'pending' | 'reconciled' | 'ignored';

/** True for the four document types that produce a journal entry. */
export function isAccountable(type: DocType): boolean {
  return type !== 'sale_quote' && type !== 'purchase_order';
}

/** True for sales documents; the rest are purchases. */
export function isSale(type: DocType): boolean {
  return type.startsWith('sale_');
}

export function isCreditNote(type: DocType): boolean {
  return type === 'sale_credit_note' || type === 'purchase_credit_note';
}

export interface Company {
  id: Uuid;
  name: string;
  legal_name: string | null;
  legal_form: string | null;
  country: string;
  fiscal_country: string;
  /** @deprecated The former name of `tax_number`, kept equal to it until 0.38.0. */
  vat_number: string | null;
  /** The company's tax number, whatever tax its country levies. From schema 0.37.0. */
  tax_number?: string | null;
  registration_number: string | null;
  address_line1: string | null;
  postal_code: string | null;
  city: string | null;
  email: string | null;
  /** BT-34, the electronic address the company sends and receives under: a scheme of the EAS list and a value, both or neither. */
  peppol_scheme: string | null;
  peppol_identifier: string | null;
  currency_code: string;
  lock_date: IsoDate | null;
  tax_lock_date: IsoDate | null;
  receivable_account_id: Uuid | null;
  payable_account_id: Uuid | null;
  suspense_account_id: Uuid | null;
  retained_earnings_account_id: Uuid | null;
  sales_journal_id: Uuid | null;
  purchase_journal_id: Uuid | null;
  miscellaneous_journal_id: Uuid | null;
}

export interface CompanyMember {
  company_id: Uuid;
  user_id: Uuid;
  role: CompanyRole;
  created_at: IsoTimestamp;
}

export interface FiscalYear {
  id: Uuid;
  company_id: Uuid;
  name: string;
  start_date: IsoDate;
  end_date: IsoDate;
  is_closed: boolean;
}

export interface Account {
  id: Uuid;
  company_id: Uuid;
  code: string;
  name: string;
  account_type: AccountType;
  internal_group: InternalGroup;
  carries_forward: boolean;
  reconcilable: boolean;
  currency_code: string | null;
  parent_id: Uuid | null;
  deprecated: boolean;
}

export interface Journal {
  id: Uuid;
  company_id: Uuid;
  code: string;
  name: string;
  journal_type: JournalType;
  default_account_id: Uuid | null;
  suspense_account_id: Uuid | null;
  bank_account_id: Uuid | null;
  active: boolean;
}

export interface Contact {
  id: Uuid;
  company_id: Uuid;
  /** The creator's own reference: the idempotency key of the creation. */
  client_ref: string | null;
  name: string;
  contact_type: ContactType;
  parent_id: Uuid | null;
  /** @deprecated The former name of `tax_number`, kept equal to it until 0.38.0. */
  vat_number: string | null;
  /** The party's tax number, whatever tax its country levies. From schema 0.37.0. */
  tax_number?: string | null;
  auxiliary_code: string | null;
  email: string | null;
  country: string | null;
  payment_terms_days: number;
  receivable_account_id: Uuid | null;
  payable_account_id: Uuid | null;
  peppol_scheme: string | null;
  peppol_identifier: string | null;
  active: boolean;
}

export interface Tax {
  id: Uuid;
  company_id: Uuid;
  code: string;
  name: string;
  amount_type: TaxAmountType;
  amount: Decimal;
  applies_to: TaxScope;
  treatment: TaxTreatment;
  country: string | null;
  valid_from: IsoDate;
  valid_to: IsoDate | null;
  legal_reference: string | null;
  /** @deprecated The former name of `tax_category`, kept equal to it until 0.38.0. */
  vat_category: string | null;
  /** The category code of the e-invoicing standards (UNCL5305). From schema 0.37.0. */
  tax_category?: string | null;
  active: boolean;
}

export interface TaxPosting {
  id: Uuid;
  tax_id: Uuid;
  company_id: Uuid;
  document_kind: TaxDocumentKind;
  posting_type: TaxPostingType;
  factor_percent: Decimal;
  account_id: Uuid | null;
  /** The box this posting is known by: the first of `declaration_boxes`. */
  declaration_box: string | null;
  /**
   * Every box the form prints this one amount in. Almost always the single box
   * above; longer where the form shows one figure in boxes that are not sums
   * of one another.
   */
  declaration_boxes: string[] | null;
  box_factor_percent: Decimal;
  sequence: number;
}

export interface Entry {
  id: Uuid;
  company_id: Uuid;
  journal_id: Uuid;
  fiscal_year_id: Uuid | null;
  number: string | null;
  entry_date: IsoDate;
  reference: string | null;
  description: string | null;
  state: EntryState;
  document_id: Uuid | null;
  total_debit: Decimal;
  total_credit: Decimal;
  is_balanced: boolean;
  posted_at: IsoTimestamp | null;
}

export interface EntryLine {
  id: Uuid;
  entry_id: Uuid;
  company_id: Uuid;
  account_id: Uuid;
  sequence: number;
  name: string | null;
  debit: Decimal;
  credit: Decimal;
  balance: Decimal;
  contact_id: Uuid | null;
  date_maturity: IsoDate | null;
  tax_id: Uuid | null;
  tax_line: boolean;
  declaration_box: string | null;
  box_amount: Decimal | null;
  matching_number: string | null;
  matched_amount: Decimal;
}

export interface EkwoDocument {
  id: Uuid;
  company_id: Uuid;
  doc_type: DocType;
  state: DocState;
  payment_state: PaymentState;
  number: string | null;
  supplier_reference: string | null;
  contact_id: Uuid;
  journal_id: Uuid | null;
  document_date: IsoDate;
  accounting_date: IsoDate | null;
  due_date: IsoDate | null;
  currency_code: string;
  buyer_reference: string | null;
  order_reference: string | null;
  payment_reference: string | null;
  /** The creator's own reference: the idempotency key of the creation. */
  client_ref: string | null;
  amount_untaxed: Decimal;
  amount_tax: Decimal;
  amount_total: Decimal;
  amount_paid: Decimal;
  amount_residual: Decimal;
  reversed_document_id: Uuid | null;
  entry_id: Uuid | null;
  sent_at: IsoTimestamp | null;
  /** When the other party accepted a quote or an order (schema 0.26.0). */
  accepted_at?: IsoTimestamp | null;
  /** Who accepted it, in the words of whoever recorded it (schema 0.26.0). */
  accepted_by?: string | null;
  /** When the other party declined a quote or an order (schema 0.26.0). */
  declined_at?: IsoTimestamp | null;
  /** Derived by the schema's `quote_status()`; null on a document no answer is given to (schema 0.26.0). */
  quote_status?: QuoteStatus | null;
}

/**
 * The status of a quote or an order, derived by the schema from its facts —
 * `sent_at`, `accepted_at`, `declined_at`, `due_date` and the state — and
 * stored nowhere: `quote_status()` is its one source.
 */
export type QuoteStatus = 'draft' | 'sent' | 'accepted' | 'declined' | 'expired' | 'cancelled';

/** What a product is: a service or goods. They are not taxed the same way. */
export type ProductKind = 'service' | 'goods';

/**
 * The unit codes worth offering, out of UN/ECE recommendation 20.
 *
 * The recommendation carries some eighteen hundred, and an invoice for
 * professional services uses five of them. This is the short list a client
 * proposes; `products.unit_code` accepts any well-formed code, because
 * refusing `KWH` or `TNE` in the database because a list here is short would
 * be the list deciding what a business may sell.
 */
export const UNIT_CODES = {
  C62: 'one (a piece)',
  HUR: 'hour',
  DAY: 'day',
  MON: 'month',
  ANN: 'year',
  KGM: 'kilogram',
  GRM: 'gram',
  TNE: 'tonne',
  LTR: 'litre',
  MTR: 'metre',
  MTK: 'square metre',
  MTQ: 'cubic metre',
  KMT: 'kilometre',
  KWH: 'kilowatt hour',
  SET: 'set',
  PR: 'pair',
} as const satisfies Record<string, string>;

export type UnitCode = keyof typeof UNIT_CODES;

/** True for one of the codes above. A code outside it may still be valid. */
export function isUnitCode(value: string): value is UnitCode {
  return Object.prototype.hasOwnProperty.call(UNIT_CODES, value);
}

/**
 * True for anything shaped like a UN/ECE rec. 20 code — the rule the database
 * enforces on `products.unit_code`, repeated here so a client can refuse the
 * value before the round trip rather than after it.
 */
export function isWellFormedUnitCode(value: string): boolean {
  return /^[A-Z0-9]{1,3}$/.test(value);
}

/**
 * A catalogue row. It fills a document line in and never constrains it: the
 * line keeps its own text, price, account and tax once it has them.
 */
export interface Product {
  id: Uuid;
  company_id: Uuid;
  /** EN 16931 BT-155, the seller's item identifier. Unique in the company. */
  code: string;
  /** EN 16931 BT-153. */
  name: string;
  /** EN 16931 BT-154. */
  description: string | null;
  kind: ProductKind;
  /** UN/ECE recommendation 20, BT-130. */
  unit_code: string;
  currency_code: string;
  sale_price: Decimal | null;
  purchase_price: Decimal | null;
  sale_account_id: Uuid | null;
  purchase_account_id: Uuid | null;
  sale_tax_id: Uuid | null;
  purchase_tax_id: Uuid | null;
  active: boolean;
}

export interface DocumentLine {
  id: Uuid;
  document_id: Uuid;
  company_id: Uuid;
  sequence: number;
  line_type: DocumentLineType;
  name: string;
  quantity: Decimal;
  unit_code: string;
  unit_price: Decimal;
  discount_percent: Decimal;
  tax_id: Uuid | null;
  account_id: Uuid | null;
  /** The catalogue row it was filled in from, when there was one. */
  product_id: Uuid | null;
  /** EN 16931 BT-154; `name` is BT-153. */
  description: string | null;
  /** @deprecated The former name of `tax_category`, kept equal to it until 0.38.0. */
  vat_category: string | null;
  /** @deprecated The former name of `tax_rate`, kept equal to it until 0.38.0. */
  vat_rate: Decimal | null;
  /** The category code of the e-invoicing standards (UNCL5305), frozen on the line. From schema 0.37.0. */
  tax_category?: string | null;
  /** The percentage frozen on the line when it is posted. From schema 0.37.0. */
  tax_rate?: Decimal | null;
  amount_untaxed: Decimal;
  /**
   * The unit price was quoted with the tax in it. Snapshotted from the tax
   * while the document is a draft and frozen when it is posted, so `unit_price`
   * is the gross price and `amount_untaxed` the net one.
   */
  unit_price_includes_tax: boolean;
  /** The gross the line was quoted at. Null where the price excludes the tax. */
  amount_incl_tax: Decimal | null;
  /**
   * The tax the source of the document states for this line (decision 0099).
   * Null where it states none; absent on a schema before 0.28.0.
   */
  stated_tax_amount?: Decimal | null;
}

/** One row of the `document_line_items` view: a line with its EN 16931 item terms. */
export interface DocumentLineItem {
  document_line_id: Uuid;
  document_id: Uuid;
  company_id: Uuid;
  sequence: number;
  line_type: DocumentLineType;
  /** BT-153. */
  item_name: string;
  /** BT-154. */
  item_description: string | null;
  /** BT-155, which is `products.code`. Null on a line with no product. */
  seller_item_identifier: string | null;
  product_id: Uuid | null;
  product_kind: ProductKind | null;
  quantity: Decimal;
  unit_code: string;
  unit_price: Decimal;
  discount_percent: Decimal;
  amount_untaxed: Decimal;
  tax_id: Uuid | null;
  vat_category: string | null;
  vat_rate: Decimal | null;
  account_id: Uuid | null;
  /** The unit price above was quoted with the tax in it, so it is the gross one. */
  unit_price_includes_tax: boolean;
  /** The gross the line was quoted at. Null where the price excludes the tax. */
  amount_incl_tax: Decimal | null;
  /**
   * The tax the source of the document states for this line (decision 0099).
   * Null where it states none; absent on a schema before 0.28.0.
   */
  stated_tax_amount?: Decimal | null;
}

/** One row of `trial_balance(company_id, from, to)`. */
export interface TrialBalanceRow {
  account_id: Uuid;
  account_code: string;
  account_name: string;
  account_type: AccountType;
  internal_group: InternalGroup;
  opening_balance: Decimal;
  debit: Decimal;
  credit: Decimal;
  closing_balance: Decimal;
}

/** How far a matching settles a line of a statement, today. */
export type MatchingState = 'open' | 'partial' | 'matched';

/**
 * One row of `statement_of_account(company_id, contact_id, from, to)`. The first
 * row is the balance carried forward to `from` (`row_kind` `opening`: only the
 * date, the debit or the credit and the balance are set); every other row is a
 * posted line of a receivable or payable account that names the contact, in
 * ledger order. Amounts are in the company currency; the running balance is
 * debit minus credit, positive when the contact owes.
 */
export interface StatementOfAccountRow {
  row_kind: 'opening' | 'line';
  entry_date: IsoDate;
  journal_code: string | null;
  entry_id: Uuid | null;
  entry_number: string | null;
  entry_line_id: Uuid | null;
  /** The document the entry books; null on a payment or an entry keyed by hand. */
  document_id: Uuid | null;
  document_number: string | null;
  doc_type: DocType | null;
  account_id: Uuid | null;
  account_code: string | null;
  account_name: string | null;
  line_name: string | null;
  reference: string | null;
  date_maturity: IsoDate | null;
  debit: Decimal;
  credit: Decimal;
  running_balance: Decimal;
  matching_number: string | null;
  /** How much of the line a matching has settled, today. Null on the opening row. */
  matched_amount: Decimal | null;
  /** What no matching has settled yet, on the line's own side. Null on the opening row. */
  open_amount: Decimal | null;
  matching_state: MatchingState | null;
}

/** @deprecated The former name of `StatementOfAccountRow`, removed in 0.38.0. */
export type ContactStatementRow = StatementOfAccountRow;

/** The aggregates `financial_analysis()` may return, in the order it returns them. */
export type AnalysisAggregate =
  | 'revenue'
  | 'other_operating_income'
  | 'purchases'
  | 'staff_costs'
  | 'depreciation'
  | 'financial_result'
  | 'income_tax'
  | 'net_result'
  | 'equity'
  | 'total_assets'
  | 'current_assets'
  | 'cash'
  | 'trade_receivables'
  | 'current_liabilities'
  | 'trade_payables'
  | 'long_term_debt';

/** One account of an aggregate: where part of the figure comes from. */
export interface FinancialAnalysisAccount {
  /** Null only for the result no close has moved, where the pack names no account to carry it. */
  code: string | null;
  name: string | null;
  /** The account's part, with the sign of the aggregate, as a decimal string at the decimals of the currency. */
  amount: Decimal;
}

/**
 * Whose reading of the accounts a row of `financial_analysis()` comes from:
 * `pack` when the company's country pack defines an analysis for its chart,
 * `framework` when it defines none and the framework pack's section is read
 * instead, by account type. A framework reading carries no `staff_costs`,
 * `financial_result` or `income_tax`: no account type tells them apart.
 */
export type FinancialAnalysisSource = 'pack' | 'framework';

/**
 * One row of `financial_analysis(company_id, from, to)`: one aggregate the
 * company's pack defines — or, where it defines none, the framework pack —
 * in the company currency, signed as it is named —
 * revenue positive when earned, net_result positive when a profit,
 * financial_result when a gain, income_tax when a charge, every balance
 * positive. The movements are those of the period; the balances are at its
 * end, and equity includes the result of every year not closed yet.
 */
export interface FinancialAnalysisRow {
  aggregate: AnalysisAggregate;
  amount: Decimal;
  /** The accounts that make the amount, by code; those that come to nothing are left out. */
  accounts: FinancialAnalysisAccount[];
  /** Whose reading this is; the same on every row of one call. */
  source: FinancialAnalysisSource;
}

/** One row of `aged_balance(company_id, at, group)`. */
export interface AgedBalanceRow {
  contact_id: Uuid | null;
  contact_name: string | null;
  account_id: Uuid;
  account_code: string;
  not_due: Decimal | null;
  days_1_30: Decimal | null;
  days_31_60: Decimal | null;
  days_61_90: Decimal | null;
  days_over_90: Decimal | null;
  total: Decimal;
}

/**
 * One row of `subledger(company_id, from, to, account_ids)`: a control
 * account read for one contact, or — `contact_id` null — for the lines of
 * the account that name nobody. Debit minus credit, in the company currency.
 */
export interface SubledgerRow {
  account_id: Uuid;
  account_code: string;
  account_name: string;
  account_type: string;
  /** Null on the row of the lines that name no contact. */
  contact_id: Uuid | null;
  contact_name: string | null;
  /** What stood before `from`. */
  opening_balance: Decimal;
  debit: Decimal;
  credit: Decimal;
  /** What stands at `to`. */
  closing_balance: Decimal;
  /** The lines of the period. */
  line_count: number;
  /** The lines dated up to `to` that a matching has not settled, today. */
  open_items: number;
}

/** One row of `tax_return(company_id, from, to)`. */
export interface TaxReturnRow {
  box: string;
  kind: 'base' | 'tax' | 'total';
  amount: Decimal;
  /** True for boxes derived from the others, such as Belgian 71 and 72. */
  computed: boolean;
}

/** @deprecated The former name of `TaxReturnRow`, removed in 0.38.0. */
export type VatReturnRow = TaxReturnRow;
