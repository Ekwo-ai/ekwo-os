/**
 * Qonto is a bank whose API a company reaches with its own key: the
 * organisation's login and secret key, read only. It answers, in JSON, the
 * company's bank accounts (each with its IBAN, its currency and its balance)
 * and the transactions of one account. This reader takes what the API
 * answered — one bank account and its transactions, as the caller fetched
 * them — and returns a statement as the other readers return one: an
 * account, two balances and lines.
 *
 * It is, field for field, the shape `@ekwo-ai/bank-statement-formats/camt053` declares for itself, so
 * whatever takes one takes the other; what only Qonto says comes after, under
 * names of its own.
 *
 * Every amount is a **decimal string**, signed from the account holder's side:
 * money in is positive, money out is negative. The API writes an amount as a
 * JSON number without its sign and says the direction in `side`; each is
 * turned into the digits JSON wrote and signed by its side, never added as a
 * float.
 */

// --- what the API answers ---------------------------------------------------------

/**
 * A bank account, as `GET /v2/organization` lists them under
 * `organization.bank_accounts`. Only the fields read here are named.
 */
export interface QontoBankAccount {
  id?: string;
  slug?: string;
  iban: string;
  bic?: string | null;
  /** ISO 4217. */
  currency: string;
  /** The balance of what is settled on the account. */
  balance: number | string;
  name?: string | null;
  updated_at?: string | null;
  [other: string]: unknown;
}

/** A transaction, as `GET /v2/transactions` lists them under `transactions`. */
export interface QontoTransaction {
  /** Qonto's id of the transaction, stable. */
  id: string;
  /** The reference Qonto shows a person, as `acme-1-transaction-123`. */
  transaction_id?: string | null;
  /** Without a sign: `side` says the direction. */
  amount: number | string;
  /** `credit` (money in) or `debit` (money out). */
  side: string;
  currency: string;
  /** The amount in the currency of the operation, when it is another. */
  local_amount?: number | string | null;
  local_currency?: string | null;
  /** The other party, as Qonto names it. */
  label?: string | null;
  /** The text of a transfer. */
  reference?: string | null;
  operation_type?: string | null;
  /** `completed`, `pending` or `declined`. */
  status: string;
  /** When it moved the balance, ISO 8601. */
  settled_at?: string | null;
  /** When it was started, ISO 8601. */
  emitted_at?: string | null;
  transfer?: { counterparty_account_number?: string | null; counterparty_bank_identifier?: string | null } | null;
  income?: { counterparty_account_number?: string | null; counterparty_bank_identifier?: string | null } | null;
  [other: string]: unknown;
}

/** What is read: one bank account, and its transactions — every page's `transactions`, in any order. */
export interface QontoResponse {
  account: QontoBankAccount;
  transactions: QontoTransaction[];
}

/** What the caller knows and the API does not say. */
export interface ReadOptions {
  /**
   * The balance the statement opens at, as a decimal string: the closing
   * balance of the statement before it, which the caller keeps and the API
   * does not give. The statement is then checked against it: the opening
   * plus the settled lines is the account's balance, or `balance_mismatch` is
   * reported.
   *
   * `implied` asks for the opening the balance and the lines imply, for a
   * first statement that has nothing before it. It is said on the statement
   * (`openingImplied`), and nothing is checked: a balance worked out from the
   * lines cannot prove the lines are all there.
   *
   * Left out, the statement has no opening balance.
   */
  openingBalance?: string | 'implied';
  /** The day the balance is of, `YYYY-MM-DD`: the day the caller read it. Left out, the day of the newest settled line. */
  balanceDate?: string;
  /** Refuse more transactions than this, unread. Default 100 000. */
  maxTransactions?: number;
}

// --- what is read -----------------------------------------------------------------

export type AccountIdentifier =
  | { kind: 'iban'; value: string }
  | { kind: 'other'; value: string; scheme: string | null; issuer: string | null };

export interface StatementAccount {
  identifier: AccountIdentifier;
  currency: string | null;
  /** The account's `name`. */
  name: string | null;
  /** Always null: the account names no holder. */
  ownerName: string | null;
  servicerBic: string | null;
}

export interface StatementBalance {
  /** `OPBD` for the opening balance, `CLBD` for the closing one. */
  type: string;
  amount: string;
  currency: string | null;
  /** `YYYY-MM-DD`; null for an opening balance, which the API dates nowhere. */
  date: string | null;
}

export interface StructuredReference {
  reference: string;
  type: string | null;
  issuer: string | null;
}

export interface Remittance {
  unstructured: string[];
  structured: StructuredReference[];
}

export interface Counterparty {
  name: string | null;
  account: AccountIdentifier | null;
  agentBic: string | null;
  ultimateName: string | null;
}

export interface BankTransactionCode {
  domain: string | null;
  family: string | null;
  subFamily: string | null;
  proprietary: string | null;
  proprietaryIssuer: string | null;
}

export interface StatementLine {
  /** Position among the statement's lines, from 1, oldest first. */
  index: number;
  entry: number;
  detail: number | null;
  detailCount: number | null;
  /** `BOOK` for a settled transaction, `PDNG` for one pending, `RJCT` for one declined: only the first is booked. `INFO` for a transaction listed again, which is not booked either. */
  status: string;
  booked: boolean;
  reversal: boolean;
  bookingDate: string | null;
  valueDate: string | null;
  amount: string | null;
  currency: string | null;
  entryAmount: string | null;
  /** The transaction's `id` at Qonto: stable, and what recognises it in a later answer. */
  bankReference: string | null;
  /** The reference Qonto shows a person, `transaction_id`. */
  entryReference: string | null;
  endToEndId: string | null;
  transactionId: string | null;
  instructionId: string | null;
  paymentInformationId: string | null;
  mandateId: string | null;
  counterparty: Counterparty | null;
  remittance: Remittance;
  bankTransactionCode: BankTransactionCode | null;
  returnReason: string | null;
  instructedAmount: { amount: string; currency: string } | null;
  exchangeRate: string | null;
  additionalInformation: string | null;

  // --- what only Qonto says ---

  /** The day the transaction was started, `emitted_at`, as written. */
  emittedOn: string | null;
}

export interface Statement {
  /**
   * The API numbers no statement. This one is the day of the balance and the
   * id of the newest settled transaction, `2026-11-30/9a1c…`: the same answer always
   * makes the same one, and an answer with one transaction more another.
   */
  id: string;
  electronicSequenceNumber: string | null;
  legalSequenceNumber: string | null;
  createdAt: string | null;
  /** From the oldest line to the day of the balance. */
  /** From the earliest to the latest of the booked days and the balance day: it never ends before it starts. */
  period: { from: string | null; to: string | null } | null;
  page: { number: string; last: boolean } | null;
  account: StatementAccount;
  openingBalance: StatementBalance | null;
  /** The account's balance, on the day it was read. */
  closingBalance: StatementBalance | null;
  balances: StatementBalance[];
  lines: StatementLine[];
  /**
   * The declared opening plus the settled lines is the account's balance: true, false,
   * or null when no opening was declared. False is reported as
   * `balance_mismatch` and **never corrected**.
   */
  balanced: boolean | null;

  // --- what only an API says ---

  /** The opening balance was worked out from the closing one and the lines, as the caller asked (`openingBalance: 'implied'`). */
  openingImplied: boolean;
}

export interface Violation {
  code: ViolationCode;
  message: string;
  /** Always 1: an answer is one statement. */
  statement: number;
  line?: number;
  /** The transaction's id, where there is one. */
  transaction?: string;
}

export type ViolationCode =
  | 'balance_mismatch'
  | 'invalid_amount'
  | 'invalid_date'
  /** A transaction whose `side` is neither `credit` nor `debit`: its amount has no sign, and comes back null. */
  | 'unknown_side'
  /** A transaction in another currency than its account. Kept, and said: the importer refuses it. */
  | 'other_currency'
  /** The same transaction id twice: two pages that overlap. The second is returned with status `INFO`, not booked and not counted in the balance. */
  | 'duplicate_transaction';

export interface StatementFile {
  format: 'qonto-transactions';
  version: string | null;
  /** The same word as `format`: the key under which `@ekwo-ai/bank-statement-formats/camt053` says what it read. */
  namespace: string;
  statements: Statement[];
  violations: Violation[];
}
