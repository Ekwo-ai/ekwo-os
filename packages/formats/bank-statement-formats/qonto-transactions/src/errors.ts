/**
 * What makes an answer unreadable, as opposed to a statement that reads and
 * does not add up. The second comes back in `violations`; the first is
 * thrown, because an answer without an account has no statement to hang a
 * violation on.
 */
export type StatementFileErrorCode =
  /** Not the account and the transactions of the API: no account, no IBAN, no currency, transactions that are not a list. */
  | 'not_a_response'
  /** More transactions than `maxTransactions`. Refused before one is read. */
  | 'too_large'
  /** An option that cannot be what it says: an opening balance that is not a decimal, a day that is not a day. */
  | 'invalid_option';

export class StatementFileError extends Error {
  readonly code: StatementFileErrorCode;

  constructor(code: StatementFileErrorCode, message: string) {
    super(message);
    this.name = 'StatementFileError';
    this.code = code;
  }
}
