import { formatAmount, parseAmount } from './decimal.js';
import { StatementFileError } from './errors.js';
import type {
  AccountIdentifier,
  PontoAccount,
  PontoResponse,
  PontoTransaction,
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
export const FORMAT = 'ponto-transactions';

const DEFAULTS = { maxTransactions: 100_000 };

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

/** An account as written: an IBAN when it passes ISO 13616, else what was written, with the scheme the API named. */
function identifierOf(text: unknown, scheme: string | null = null): AccountIdentifier | null {
  if (typeof text !== 'string') return null;
  const compact = text.replace(/\s+/g, '');
  if (compact === '') return null;
  if (isValidIban(compact.toUpperCase())) return { kind: 'iban', value: compact.toUpperCase() };
  return { kind: 'other', value: compact, scheme, issuer: null };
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
 * Read what Ponto answered for one account — the account resource and its
 * transaction resources — into one statement, its lines, and what does not
 * add up.
 *
 * The statement closes at the account's current balance, on the day that
 * balance is of. It opens at the balance the caller declares — the closing
 * balance of the statement before it — and is then checked: a transaction the
 * answer lacks shows as a difference, reported and never corrected.
 *
 * Throws a `StatementFileError` for what is not an answer at all: no account,
 * an account without an identifier or a currency, transactions that are not a
 * list. Everything else comes back, with the trouble named in `violations`.
 */
export function readPontoTransactions(response: PontoResponse, options: ReadOptions = {}): StatementFile {
  const refuse = (message: string): never => {
    throw new StatementFileError('not_a_response', message);
  };
  if (!isObject(response)) refuse('no answer: expected { account, transactions } as the API returned them');
  const wrapped = response.account as unknown;
  const account = (isObject(wrapped) && isObject(wrapped['data']) ? wrapped['data'] : wrapped) as PontoAccount;
  if (!isObject(account) || !isObject(account.attributes)) refuse('no account: expected the account resource, with its attributes');
  const transactions = response.transactions as unknown;
  if (!Array.isArray(transactions)) refuse('transactions: expected the list of transaction resources, every page\'s data together');
  const list = transactions as unknown[];
  const most = options.maxTransactions ?? DEFAULTS.maxTransactions;
  if (list.length > most) {
    throw new StatementFileError('too_large', `${list.length} transactions, and at most ${most} are read at once`);
  }

  const attributes = account.attributes;
  const scheme = text(attributes.referenceType);
  const identifier = identifierOf(attributes.reference, scheme);
  if (identifier === null) refuse('the account has no reference: nothing names the account the lines are of');
  const currency = text(attributes.currency)?.toUpperCase() ?? null;
  if (currency === null) refuse('the account has no currency');
  const closing = parseAmount(attributes.currentBalance);
  if (closing === null) refuse(`the account's currentBalance ${JSON.stringify(attributes.currentBalance)} is not an amount`);

  const balanceDate = options.balanceDate === undefined ? dayOf(attributes.currentBalanceReferenceDate) : dayOf(options.balanceDate);
  if (options.balanceDate !== undefined && (balanceDate === undefined || balanceDate === null)) {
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

  // 1. Every transaction, oldest first. The API lists the newest first; the
  //    order among the transactions of one day is the API's, kept.
  interface Read {
    at: number;
    id: string | null;
    bookingDate: string | null;
    resource: PontoTransaction;
  }
  const read: Read[] = list.map((item, at) => {
    const resource = item as PontoTransaction;
    const id = isObject(resource) ? text(resource.id) : null;
    const booking = isObject(resource) && isObject(resource.attributes) ? dayOf(resource.attributes.executionDate) : undefined;
    return { at, id, bookingDate: booking ?? null, resource };
  });
  read.sort((a, b) => {
    if (a.bookingDate !== b.bookingDate) {
      if (a.bookingDate === null) return 1;
      if (b.bookingDate === null) return -1;
      return a.bookingDate < b.bookingDate ? -1 : 1;
    }
    return b.at - a.at;
  });

  const seen = new Set<string>();
  const lines: StatementLine[] = [];
  let total = 0n;
  let unreadable = false;
  for (const item of read) {
    const index = lines.length + 1;
    const where = { line: index, ...(item.id === null ? {} : { transaction: item.id }) };
    const resource = item.resource;
    const tx = (isObject(resource) && isObject(resource.attributes) ? resource.attributes : {}) as PontoTransaction['attributes'];
    // The same id is the same movement: listed again, it is returned and
    // said, and neither booked nor counted a second time.
    const repeated = item.id !== null && seen.has(item.id);
    if (repeated) report('duplicate_transaction', `transaction ${item.id} is listed twice: two pages that overlap; the second is returned, not booked`, where);
    if (item.id !== null) seen.add(item.id);
    const amount = parseAmount(tx.amount);
    if (amount === null) {
      if (!repeated) unreadable = true;
      report('invalid_amount', `transaction ${item.id ?? `#${index}`}: the amount ${JSON.stringify(tx.amount)} is not an amount`, where);
    } else if (!repeated) total += amount;
    if (item.bookingDate === null) {
      report('invalid_date', `transaction ${item.id ?? `#${index}`}: the executionDate ${JSON.stringify(tx.executionDate)} is not a day`, where);
    }
    const valueDate = dayOf(tx.valueDate);
    if (valueDate === undefined) {
      report('invalid_date', `transaction ${item.id ?? `#${index}`}: the valueDate ${JSON.stringify(tx.valueDate)} is not a day`, where);
    }
    const lineCurrency = text(tx.currency)?.toUpperCase() ?? currency;
    if (lineCurrency !== currency) {
      report('other_currency', `transaction ${item.id ?? `#${index}`} is in ${lineCurrency}, and the account in ${currency}`, where);
    }
    const remittance = text(tx.remittanceInformation);
    const structured = remittance !== null && text(tx.remittanceInformationType)?.toLowerCase() === 'structured';
    const name = text(tx.counterpartName);
    const counterpartAccount = identifierOf(tx.counterpartReference);
    const code = text(tx.bankTransactionCode) ?? text(tx.proprietaryBankTransactionCode);
    const said = [text(tx.description), text(tx.additionalInformation)].filter((one): one is string => one !== null);
    lines.push({
      index,
      entry: index,
      detail: null,
      detailCount: null,
      status: repeated ? 'INFO' : 'BOOK',
      booked: !repeated,
      reversal: false,
      bookingDate: item.bookingDate,
      valueDate: valueDate ?? null,
      amount: amount === null ? null : formatAmount(amount),
      currency: lineCurrency,
      entryAmount: null,
      bankReference: item.id,
      entryReference: text(tx.internalReference),
      endToEndId: text(tx.endToEndId),
      transactionId: null,
      instructionId: null,
      paymentInformationId: null,
      mandateId: text(tx.mandateId),
      counterparty: name === null && counterpartAccount === null ? null : { name, account: counterpartAccount, agentBic: null, ultimateName: null },
      remittance: {
        unstructured: remittance !== null && !structured ? [remittance] : [],
        structured: structured ? [{ reference: remittance, type: null, issuer: null }] : [],
      },
      bankTransactionCode:
        code === null ? null : { domain: null, family: null, subFamily: null, proprietary: code, proprietaryIssuer: null },
      returnReason: null,
      instructedAmount: null,
      exchangeRate: null,
      additionalInformation: said.length === 0 ? null : said.join(' '),
    });
  }

  // 2. The balances: the closing one the account gives; the opening one the
  //    caller declares, checked, or works out on its request, said.
  //    The period runs from the earliest to the latest of the booked days and
  //    the balance day: a line executed after the balance day widens it, and
  //    the closing balance keeps its own day.
  const booked = lines.filter((line) => line.booked);
  const days = [...booked.map((line) => line.bookingDate), balanceDate ?? null].filter((day): day is string => day !== null).sort();
  const from = days[0] ?? null;
  const to = days[days.length - 1] ?? null;
  const closedOn = balanceDate ?? to;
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
          `opening balance ${formatAmount(opening)} plus the transactions ${formatAmount(total)} is ${formatAmount(opening + total)}, and the account's current balance is ${formatAmount(closing as bigint)}: a difference of ${formatAmount((closing as bigint) - (opening + total))} ${currency}`,
        );
      }
    }
  }
  const balanceOf = (type: 'OPBD' | 'CLBD', amount: bigint | null): StatementBalance | null =>
    amount === null ? null : { type, amount: formatAmount(amount), currency, date: type === 'CLBD' ? closedOn : null };
  const openingBalance = balanceOf('OPBD', opening);
  const closingBalance = balanceOf('CLBD', closing as bigint);
  // The newest booked transaction: the latest day, and on that day the
  // greatest id — the same set of transactions in any order names it alike.
  let newest = '-';
  let newestDay = '';
  for (const line of booked) {
    if (line.bankReference === null) continue;
    const day = line.bookingDate ?? '';
    if (newest === '-' || day > newestDay || (day === newestDay && line.bankReference > newest)) {
      newest = line.bankReference;
      newestDay = day;
    }
  }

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
      name: text(attributes.description),
      ownerName: text(attributes.holderName),
      servicerBic: null,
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
