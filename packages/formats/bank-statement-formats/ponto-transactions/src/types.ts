/**
 * Ponto is an account information service: it reads a company's accounts at
 * its banks and answers, in JSON:API, an account (its IBAN, its currency, its
 * current balance) and the transactions booked on it. This reader takes what
 * the API answered — the account resource and the transaction resources, as
 * the caller fetched them — and returns a statement as the other readers
 * return one: an account, two balances and lines.
 *
 * It is, field for field, the shape `@ekwo-ai/bank-statement-formats/camt053` declares for itself, so
 * whatever takes one takes the other; what only Ponto says comes after, under
 * names of its own.
 *
 * Every amount is a **decimal string**, signed from the account holder's side:
 * money in is positive, money out is negative. The API writes amounts as JSON
 * numbers; each is turned into the digits JSON wrote, never added as a float.
 */

// --- what the API answers ---------------------------------------------------------

/**
 * An account resource, as `GET /accounts/{id}` answers it under `data`. Only
 * the attributes read here are named; the others are left as they come.
 */
export interface PontoAccount {
  id: string;
  type?: string;
  attributes: {
    /** The account's identifier at its bank: an IBAN when `referenceType` is `IBAN`. */
    reference: string;
    referenceType?: string | null;
    /** ISO 4217. */
    currency: string;
    /** The booked balance the bank gave at the account's last synchronisation. */
    currentBalance: number | string;
    /** The moment that balance is of, ISO 8601. */
    currentBalanceReferenceDate?: string | null;
    description?: string | null;
    holderName?: string | null;
    [other: string]: unknown;
  };
  [other: string]: unknown;
}

/** A transaction resource, as `GET /accounts/{id}/transactions` lists them under `data`. */
export interface PontoTransaction {
  id: string;
  type?: string;
  attributes: {
    /** Signed: money in is positive. */
    amount: number | string;
    currency: string;
    /** The day the bank booked it, ISO 8601. */
    executionDate: string;
    valueDate?: string | null;
    counterpartName?: string | null;
    /** The other party's account, as the bank wrote it: an IBAN, or a number. */
    counterpartReference?: string | null;
    remittanceInformation?: string | null;
    /** `structured` or `unstructured`. */
    remittanceInformationType?: string | null;
    description?: string | null;
    bankTransactionCode?: string | null;
    proprietaryBankTransactionCode?: string | null;
    internalReference?: string | null;
    endToEndId?: string | null;
    mandateId?: string | null;
    additionalInformation?: string | null;
    [other: string]: unknown;
  };
  [other: string]: unknown;
}

/** What is read: the account, and its transactions — every page's `data`, in any order. */
export interface PontoResponse {
  /** The account resource, or the whole answer of `GET /accounts/{id}` (`{ data: … }`). */
  account: PontoAccount | { data: PontoAccount };
  transactions: PontoTransaction[];
}

/** What the caller knows and the API does not say. */
export interface ReadOptions {
  /**
   * The balance the statement opens at, as a decimal string: the closing
   * balance of the statement before it, which the caller keeps and the API
   * does not give. The statement is then checked against it: the opening
   * plus the lines is the current balance, or `balance_mismatch` is reported.
   *
   * `implied` asks for the opening the current balance and the lines imply,
   * for a first statement that has nothing before it. It is said on the
   * statement (`openingImplied`), and nothing is checked: a balance worked out
   * from the lines cannot prove the lines are all there.
   *
   * Left out, the statement has no opening balance.
   */
  openingBalance?: string | 'implied';
  /** The day the balance is of, `YYYY-MM-DD`, when the account does not say (`currentBalanceReferenceDate`). */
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
  /** The account's `description`. */
  name: string | null;
  /** The account's `holderName`. */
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
  /** `BOOK`: the transactions endpoint lists what the bank booked. `INFO` for a transaction listed again, which is not booked. */
  status: string;
  booked: boolean;
  reversal: boolean;
  bookingDate: string | null;
  valueDate: string | null;
  amount: string | null;
  currency: string | null;
  entryAmount: string | null;
  /** The transaction's `id` at Ponto: stable, and what recognises it in a later answer. */
  bankReference: string | null;
  /** The bank's own reference, `internalReference`. */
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
  /** The bank's `description` of the movement, then its `additionalInformation`. */
  additionalInformation: string | null;
}

export interface Statement {
  /**
   * The API numbers no statement. This one is the day of the balance and the
   * id of the newest transaction, `2026-11-30/9a1c…`: the same answer always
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
  /** The account's current balance, on the day it is of. */
  closingBalance: StatementBalance | null;
  balances: StatementBalance[];
  lines: StatementLine[];
  /**
   * The declared opening plus the lines is the current balance: true, false,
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
  /** A transaction in another currency than its account. Kept, and said: the importer refuses it. */
  | 'other_currency'
  /** The same transaction id twice: two pages that overlap. The second is returned with status `INFO`, not booked and not counted in the balance. */
  | 'duplicate_transaction';

export interface StatementFile {
  format: 'ponto-transactions';
  version: string | null;
  /** The same word as `format`: the key under which `@ekwo-ai/bank-statement-formats/camt053` says what it read. */
  namespace: string;
  statements: Statement[];
  violations: Violation[];
}
