import { formatAmount, parseAmount } from './decimal.js';
import { StatementFileError } from './errors.js';
import type {
  AccountIdentifier,
  QontoBankAccount,
  QontoResponse,
  QontoTransaction,
  ReadOptions,
  Statement,
  StatementBalance,
  StatementFile,
  StatementLine,
  Violation,
  ViolationCode,
} from './types.js';

export { StatementFileError, type StatementFileErrorCode } from './errors.js';
export type * from './types.js';

/** The word this reader returns as `format`, and the importer keeps as the statement's source. */
export const FORMAT = 'qonto-transactions';

const DEFAULTS = { maxTransactions: 100_000 };

/** What a status of the API is, in the words of a statement: only a settled transaction is booked. */
const STATUSES: Record<string, string> = { completed: 'BOOK', pending: 'PDNG', declined: 'RJCT' };

// --- small readers -------------------------------------------------------------

/** ISO 7064 MOD 97-10 over a string of digits and letters (A = 10 … Z = 35). */
function mod97(text: string): number {
  let remainder = 0;
  for (const character of text) {
    const code = character.charCodeAt(0);
    const value = code >= 65 ? code - 55 : code - 48;
    remainder = (value > 9 ? remainder * 100 + value : remainder * 10 + value) % 97;
  }
  return remainder;
}

/** ISO 13616: move four characters to the end, letters to numbers, mod 97 is 1. */
export function isValidIban(iban: string): boolean {
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{1,30}$/.test(iban)) return false;
  return mod97(iban.slice(4) + iban.slice(0, 4)) === 1;
}

/** An account as written: an IBAN when it passes ISO 13616, else what was written. */
function identifierOf(text: unknown, issuer: string | null = null): AccountIdentifier | null {
  if (typeof text !== 'string') return null;
  const compact = text.replace(/\s+/g, '');
  if (compact === '') return null;
  if (isValidIban(compact.toUpperCase())) return { kind: 'iban', value: compact.toUpperCase() };
  return { kind: 'other', value: compact, scheme: null, issuer };
}

/** The day an ISO 8601 moment or date names, as written — never moved to another time zone. */
function dayOf(value: unknown): string | null | undefined {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') return undefined;
  const match = /^([0-9]{4})-([0-9]{2})-([0-9]{2})(?:$|T)/.exec(value.trim());
  if (match === null) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const length = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (length === undefined || day < 1 || day > length) return undefined;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// --- the reader ------------------------------------------------------------------

/**
 * Read what Qonto answered for one bank account — the account and its
 * transactions — into one statement, its lines, and what does not add up.
 *
 * The statement closes at the account's balance, on the day the caller read
 * it. It opens at the balance the caller declares — the closing balance of
 * the statement before it — and is then checked against the settled lines: a
 * transaction the answer lacks shows as a difference, reported and never
 * corrected. A pending or declined transaction is returned, not booked: it
 * has not moved the balance.
 *
 * Throws a `StatementFileError` for what is not an answer at all: no account,
 * an account without an IBAN or a currency, transactions that are not a list.
 * Everything else comes back, with the trouble named in `violations`.
 */
export function readQontoTransactions(response: QontoResponse, options: ReadOptions = {}): StatementFile {
  const refuse = (message: string): never => {
    throw new StatementFileError('not_a_response', message);
  };
  if (!isObject(response)) refuse('no answer: expected { account, transactions } as the API returned them');
  const account = response.account as QontoBankAccount;
  if (!isObject(account)) refuse('no account: expected one bank account of the organisation');
  const transactions = response.transactions as unknown;
  if (!Array.isArray(transactions)) refuse('transactions: expected the list of transactions, every page\'s together');
  const list = transactions as unknown[];
  const most = options.maxTransactions ?? DEFAULTS.maxTransactions;
  if (list.length > most) {
    throw new StatementFileError('too_large', `${list.length} transactions, and at most ${most} are read at once`);
  }

  const identifier = identifierOf(account.iban);
  if (identifier === null) refuse('the account has no IBAN: nothing names the account the lines are of');
  const currency = text(account.currency)?.toUpperCase() ?? null;
  if (currency === null) refuse('the account has no currency');
  const closing = parseAmount(account.balance);
  if (closing === null) refuse(`the account's balance ${JSON.stringify(account.balance)} is not an amount`);

  const givenDay = options.balanceDate === undefined ? null : dayOf(options.balanceDate);
  if (options.balanceDate !== undefined && (givenDay === undefined || givenDay === null)) {
    throw new StatementFileError('invalid_option', `balanceDate "${options.balanceDate}": a day, as 2026-11-30`);
  }
  let declared: bigint | null | 'implied' = null;
  if (options.openingBalance === 'implied') declared = 'implied';
  else if (options.openingBalance !== undefined) {
    declared = typeof options.openingBalance === 'string' ? parseAmount(options.openingBalance) : null;
    if (declared === null) {
      throw new StatementFileError('invalid_option', `openingBalance ${JSON.stringify(options.openingBalance)}: a decimal string, as 1250.00 or -40.10, or "implied"`);
    }
  }

  const violations: Violation[] = [];
  const report = (code: ViolationCode, message: string, where: { line?: number; transaction?: string } = {}): void => {
    violations.push({ code, message, statement: 1, ...where });
  };

  // 1. Every transaction, settled ones oldest first by the instant they
  //    settled — the same instant by id — then the others in the order the
  //    API gave them.
  interface Read {
    at: number;
    id: string | null;
    settledAt: number | null;
    tx: QontoTransaction;
  }
  const instantOf = (value: unknown): number | null => {
    if (typeof dayOf(value) !== 'string') return null;
    const instant = Date.parse(value as string);
    return Number.isNaN(instant) ? null : instant;
  };
  const read: Read[] = list.map((item, at) => {
    const tx = (isObject(item) ? item : {}) as QontoTransaction;
    return { at, id: text(tx.id), settledAt: tx.status === 'completed' ? instantOf(tx.settled_at) : null, tx };
  });
  read.sort((a, b) => {
    if (a.settledAt !== b.settledAt) {
      if (a.settledAt === null) return 1;
      if (b.settledAt === null) return -1;
      return a.settledAt - b.settledAt;
    }
    if (a.settledAt !== null && a.id !== b.id) {
      if (a.id === null) return 1;
      if (b.id === null) return -1;
      return a.id < b.id ? -1 : 1;
    }
    return a.at - b.at;
  });

  const seen = new Set<string>();
  const lines: StatementLine[] = [];
  let total = 0n;
  let unreadable = false;
  for (const item of read) {
    const { tx } = item;
    const index = lines.length + 1;
    const name = item.id ?? `#${index}`;
    const where = { line: index, ...(item.id === null ? {} : { transaction: item.id }) };
    // The same id is the same movement: listed again, it is returned and
    // said, and neither booked nor counted a second time.
    const repeated = item.id !== null && seen.has(item.id);
    if (repeated) report('duplicate_transaction', `transaction ${item.id} is listed twice: two pages that overlap; the second is returned, not booked`, where);
    if (item.id !== null) seen.add(item.id);
    const said = String(tx.status);
    const status = repeated ? 'INFO' : Object.hasOwn(STATUSES, said) ? (STATUSES[said] as string) : 'PDNG';
    const booked = status === 'BOOK';

    const magnitude = parseAmount(tx.amount);
    let amount: bigint | null = null;
    if (magnitude === null) {
      report('invalid_amount', `transaction ${name}: the amount ${JSON.stringify(tx.amount)} is not an amount`, where);
    } else if (tx.side === 'credit' || tx.side === 'debit') {
      const absolute = magnitude < 0n ? -magnitude : magnitude;
      amount = tx.side === 'debit' ? -absolute : absolute;
    } else {
      report('unknown_side', `transaction ${name}: side ${JSON.stringify(tx.side)} is neither credit nor debit, so its amount has no sign`, where);
    }
    if (booked) {
      if (amount === null) unreadable = true;
      else total += amount;
    }

    const bookingDate = booked ? dayOf(tx.settled_at) : null;
    if (booked && (bookingDate === undefined || bookingDate === null)) {
      report('invalid_date', `transaction ${name}: settled, and its settled_at ${JSON.stringify(tx.settled_at)} is not a moment`, where);
    }
    const emittedOn = dayOf(tx.emitted_at);
    if (emittedOn === undefined) report('invalid_date', `transaction ${name}: the emitted_at ${JSON.stringify(tx.emitted_at)} is not a moment`, where);

    const lineCurrency = text(tx.currency)?.toUpperCase() ?? currency;
    if (lineCurrency !== currency) report('other_currency', `transaction ${name} is in ${lineCurrency}, and the account in ${currency}`, where);
    const localCurrency = text(tx.local_currency)?.toUpperCase() ?? null;
    const local = localCurrency !== null && localCurrency !== lineCurrency ? parseAmount(tx.local_amount) : null;

    const other = isObject(tx.transfer) ? tx.transfer : isObject(tx.income) ? tx.income : null;
    const counterpartAccount = other === null ? null : identifierOf(other['counterparty_account_number'], text(other['counterparty_bank_identifier']));
    const label = text(tx.label);
    const reference = text(tx.reference);
    const operation = text(tx.operation_type);
    lines.push({
      index,
      entry: index,
      detail: null,
      detailCount: null,
      status,
      booked,
      reversal: false,
      bookingDate: bookingDate ?? null,
      valueDate: null,
      amount: amount === null ? null : formatAmount(amount),
      currency: lineCurrency,
      entryAmount: null,
      bankReference: item.id,
      entryReference: text(tx.transaction_id),
      endToEndId: null,
      transactionId: null,
      instructionId: null,
      paymentInformationId: null,
      mandateId: null,
      counterparty: label === null && counterpartAccount === null ? null : { name: label, account: counterpartAccount, agentBic: null, ultimateName: null },
      remittance: { unstructured: reference === null ? [] : [reference], structured: [] },
      bankTransactionCode:
        operation === null ? null : { domain: null, family: null, subFamily: null, proprietary: operation, proprietaryIssuer: null },
      returnReason: null,
      instructedAmount: local === null || localCurrency === null ? null : { amount: formatAmount(local < 0n ? -local : local), currency: localCurrency },
      exchangeRate: null,
      additionalInformation: null,
      emittedOn: emittedOn ?? null,
    });
  }

  // 2. The balances: the closing one the account gives; the opening one the
  //    caller declares, checked, or works out on its request, said.
  //    The period runs from the earliest to the latest of the settled days and
  //    the balance day: a line settled after the balance day widens it, and
  //    the closing balance keeps its own day.
  const days = lines.filter((line) => line.booked).map((line) => line.bookingDate).filter((day): day is string => day !== null);
  const closedOn = givenDay ?? days[days.length - 1] ?? null;
  const span = [...days, ...(closedOn === null ? [] : [closedOn])].sort();
  const from = span[0] ?? null;
  const to = span[span.length - 1] ?? null;
  let opening: bigint | null = null;
  let balanced: boolean | null = null;
  if (declared === 'implied') {
    if (!unreadable) opening = (closing as bigint) - total;
  } else if (declared !== null) {
    opening = declared;
    if (!unreadable) {
      balanced = opening + total === closing;
      if (!balanced) {
        report(
          'balance_mismatch',
          `opening balance ${formatAmount(opening)} plus the settled transactions ${formatAmount(total)} is ${formatAmount(opening + total)}, and the account's balance is ${formatAmount(closing as bigint)}: a difference of ${formatAmount((closing as bigint) - (opening + total))} ${currency}`,
        );
      }
    }
  }
  const balanceOf = (type: 'OPBD' | 'CLBD', amount: bigint | null): StatementBalance | null =>
    amount === null ? null : { type, amount: formatAmount(amount), currency, date: type === 'CLBD' ? closedOn : null };
  const openingBalance = balanceOf('OPBD', opening);
  const closingBalance = balanceOf('CLBD', closing as bigint);
  const newest = [...lines].reverse().find((line) => line.booked && line.bankReference !== null)?.bankReference ?? '-';

  const statement: Statement = {
    id: `${closedOn ?? '…'}/${newest}`,
    electronicSequenceNumber: null,
    legalSequenceNumber: null,
    createdAt: null,
    period: { from, to },
    page: null,
    account: {
      identifier: identifier as AccountIdentifier,
      currency,
      name: text(account.name),
      ownerName: null,
      servicerBic: text(account.bic),
    },
    openingBalance,
    closingBalance,
    balances: [openingBalance, closingBalance].filter((item): item is StatementBalance => item !== null),
    lines,
    balanced,
    openingImplied: declared === 'implied' && opening !== null,
  };
  return { format: FORMAT, version: null, namespace: FORMAT, statements: [statement], violations };
}
