/**
 * SUENLACE.DAT — the input link file of an accounting application.
 *
 * A sequential file of records of 256 bytes: 254 characters and a carriage
 * return with its line feed. Each record says what it is at position 15. This
 * package writes two of them, which carry a set of books:
 *
 * - `C`, an account created or updated, with its name and tax number;
 * - `0`, a line of an entry without VAT, the entry opened by a line marked
 *   `I`, continued by lines marked `M` and closed by a line marked `U`.
 *
 * The layout is the one the publisher describes in « Enlace contable de
 * entrada. Descripción de registros » (Wolters Kluwer): positions are written
 * here from 1, as the document numbers them.
 *
 * It depends on nothing, reads no database and knows no accounting: the lines
 * come from wherever the books are kept, already in the accounts the
 * receiving company uses.
 */

/** ISO-8601 calendar date, `YYYY-MM-DD`. */
export type IsoDate = string;

/**
 * A fixed-point number as Postgres returns `numeric`: a string, because a
 * double would lose cents on the way in.
 */
export type Decimal = string;

/** The name the receiving application looks for. */
export const SUENLACE_FILE_NAME = 'SUENLACE.DAT';

/** Characters in a record, before its carriage return and line feed. */
export const RECORD_LENGTH = 254;

/** The currency the file carries its amounts in: position 253 says `E`. */
export const SUENLACE_CURRENCY = 'EUR';

/** One line of an entry. Every line of one entry carries the same `entry`. */
export interface SuenlaceLine {
  /** What groups the lines of one entry; lines of an entry are consecutive. */
  entry: string;
  /** The date of the entry. */
  date: IsoDate | Date;
  /** The account, in the digits of the receiving company's chart. */
  account: string;
  /** Used when the account does not exist yet; an existing name is kept. */
  accountName: string;
  /** The document the entry records, ten characters at most. */
  document?: string | null;
  /** The text of the line, thirty characters at most. */
  description?: string | null;
  debit: number | Decimal;
  credit: number | Decimal;
}

/** An account written as a record `C`, before the entries. */
export interface SuenlaceAccount {
  code: string;
  name: string;
  /** The tax number of a customer or supplier, fourteen characters at most. */
  taxNumber?: string | null;
  email?: string | null;
  /**
   * The account is created in the financial year of this date. Defaults to
   * the date of the first line of the file.
   */
  date?: IsoDate | Date | null;
}

export interface SuenlaceOptions {
  /** The company in the receiving application, 1 to 99999. */
  companyCode: number | string;
  /** The currency of the amounts. Only {@link SUENLACE_CURRENCY} is written. */
  currency: string;
  /**
   * The number of digits of an account in the receiving company, 6 to 12.
   * A shorter code is completed with zeros on the right — `4300` becomes
   * `43000000` for eight digits — and two codes that become the same account
   * are reported. Without it, every code is written as given.
   */
  accountDigits?: number;
  /** Accounts written as records `C`, before the entries. */
  accounts?: readonly SuenlaceAccount[];
}

export interface SuenlaceViolation {
  /** Zero-based index in the lines, or `null` for an account or the file. */
  line: number | null;
  rule:
    | 'account_digits'
    | 'account_collision'
    | 'entry_unbalanced'
    | 'entry_single_line'
    | 'entry_split'
    | 'both_sides'
    | 'amount_scale'
    | 'no_date';
  message: string;
}

export interface SuenlaceFile {
  fileName: typeof SUENLACE_FILE_NAME;
  /** The records, each followed by CR LF; ASCII only, so a byte is a character. */
  content: string;
  violations: SuenlaceViolation[];
}

export class SuenlaceError extends Error {
  override name = 'SuenlaceError';
}

/** `2026-08-31` or a Date becomes `20260831`. */
export function formatSuenlaceDate(value: IsoDate | Date): string {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new SuenlaceError('invalid date');
    const y = value.getUTCFullYear().toString().padStart(4, '0');
    const m = (value.getUTCMonth() + 1).toString().padStart(2, '0');
    const d = value.getUTCDate().toString().padStart(2, '0');
    return `${y}${m}${d}`;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value).slice(0, 10));
  if (match === null) throw new SuenlaceError(`invalid date: ${String(value)}`);
  return `${match[1]}${match[2]}${match[3]}`;
}

/** An amount as cents, and whether digits beyond the cent were dropped. */
function cents(value: number | Decimal, what: string): { cents: bigint; rounded: boolean } {
  const text = typeof value === 'number' ? (Number.isFinite(value) ? value.toFixed(6) : '') : value.trim();
  const match = /^([+-])?(\d+)(?:\.(\d*))?$/.exec(text);
  if (match === null) throw new SuenlaceError(`invalid amount for ${what}: ${String(value)}`);
  const fraction = match[3] ?? '';
  const kept = BigInt(match[2] as string) * 100n + BigInt(fraction.slice(0, 2).padEnd(2, '0'));
  const dropped = fraction.slice(2);
  // Half away from zero, as a cent is rounded on an invoice.
  const up = dropped !== '' && Number(dropped[0]) >= 5;
  const magnitude = kept + (up ? 1n : 0n);
  return { cents: match[1] === '-' ? -magnitude : magnitude, rounded: /[1-9]/.test(dropped) };
}

/** Sign, ten digits, a point and two decimals: `+0000001000.00`. */
export function formatSuenlaceAmount(value: bigint): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(3, '0');
  const whole = digits.slice(0, -2);
  if (whole.length > 10) throw new SuenlaceError(`amount too large for the file: ${digits.slice(0, -2)}.${digits.slice(-2)}`);
  return `${negative ? '-' : '+'}${whole.padStart(10, '0')}.${digits.slice(-2)}`;
}

/**
 * Text as the file holds it: ASCII, accents taken off (`ñ` is `n`), any other
 * character a space, cut or padded to its width.
 */
export function suenlaceText(value: string | null | undefined, width: number): string {
  const ascii = (value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\x20-\x7e]/g, ' ');
  return ascii.slice(0, width).padEnd(width, ' ');
}

/** One record: the fields laid at their positions, then CR LF. */
class Record {
  private readonly chars: string[] = Array.from({ length: RECORD_LENGTH }, () => ' ');

  /** Writes `text` from position `from` (counted from 1, as the document does). */
  put(from: number, text: string): this {
    for (let i = 0; i < text.length; i += 1) this.chars[from - 1 + i] = text[i] as string;
    return this;
  }

  toString(): string {
    return `${this.chars.join('')}\r\n`;
  }
}

function companyField(code: number | string): string {
  const text = String(code).trim();
  if (!/^\d{1,5}$/.test(text) || Number(text) < 1) {
    throw new SuenlaceError(`companyCode is 1 to 99999, got ${String(code)}`);
  }
  return text.padStart(5, '0');
}

/** The head every record shares: format, company, date, type. */
function head(company: string, date: string, type: string): Record {
  return new Record().put(1, '4').put(2, company).put(7, date).put(15, type).put(253, 'E').put(254, 'N');
}

/**
 * Writes the file: the accounts first, as records `C`, then every entry as
 * records `0`. What the receiving application would refuse or misread comes
 * back in `violations`, and the file is written all the same; an input that
 * cannot be written at all — a date or an amount that is not one, an amount
 * past ten digits, a currency other than the euro — throws a
 * {@link SuenlaceError}.
 */
export function writeSuenlace(lines: readonly SuenlaceLine[], options: SuenlaceOptions): SuenlaceFile {
  const company = companyField(options.companyCode);
  if (options.currency !== SUENLACE_CURRENCY) {
    throw new SuenlaceError(`the file carries euros, and the amounts are in ${options.currency}`);
  }
  const digits = options.accountDigits;
  if (digits !== undefined && (!Number.isInteger(digits) || digits < 6 || digits > 12)) {
    throw new SuenlaceError(`accountDigits is 6 to 12, got ${String(digits)}`);
  }

  const violations: SuenlaceViolation[] = [];
  const seen = new Map<string, string>();
  const account = (code: string, line: number | null): string => {
    const given = code.trim();
    let written = given;
    if (digits !== undefined && /^\d+$/.test(given) && given.length < digits) written = given.padEnd(digits, '0');
    const valid = /^\d+$/.test(written) && written.length >= 6 && written.length <= 12 &&
      (digits === undefined || written.length === digits);
    if (!valid) {
      violations.push({
        line,
        rule: 'account_digits',
        message: `account ${given} is not ${digits === undefined ? '6 to 12' : digits} digits`,
      });
    }
    const before = seen.get(written);
    if (before === undefined) seen.set(written, given);
    else if (before !== given) {
      violations.push({
        line,
        rule: 'account_collision',
        message: `accounts ${before} and ${given} are both written ${written}`,
      });
    }
    return written;
  };

  let out = '';

  const firstDate = lines[0] === undefined ? null : formatSuenlaceDate(lines[0].date);
  for (const acc of options.accounts ?? []) {
    const date = acc.date === null || acc.date === undefined ? firstDate : formatSuenlaceDate(acc.date);
    if (date === null) {
      violations.push({ line: null, rule: 'no_date', message: `account ${acc.code} has no date and the file no line` });
      continue;
    }
    out += head(company, date, 'C')
      .put(16, suenlaceText(account(acc.code, null), 12))
      .put(28, suenlaceText(acc.name, 30))
      .put(58, 'N')
      .put(59, formatSuenlaceAmount(0n))
      .put(78, suenlaceText(acc.taxNumber, 14))
      .put(206, suenlaceText(acc.email, 30))
      .toString();
  }

  // Entries are runs of consecutive lines sharing `entry`.
  const closed = new Set<string>();
  let start = 0;
  while (start < lines.length) {
    const key = (lines[start] as SuenlaceLine).entry;
    let end = start;
    while (end + 1 < lines.length && (lines[end + 1] as SuenlaceLine).entry === key) end += 1;

    if (closed.has(key)) {
      violations.push({ line: start, rule: 'entry_split', message: `entry ${key} is written in two places` });
    }
    closed.add(key);
    if (end === start) {
      violations.push({ line: start, rule: 'entry_single_line', message: `entry ${key} has one line` });
    }

    let balance = 0n;
    for (let i = start; i <= end; i += 1) {
      const line = lines[i] as SuenlaceLine;
      const debit = cents(line.debit, `line ${i} debit`);
      const credit = cents(line.credit, `line ${i} credit`);
      if (debit.rounded || credit.rounded) {
        violations.push({ line: i, rule: 'amount_scale', message: `line ${i} has an amount finer than the cent` });
      }
      if (debit.cents !== 0n && credit.cents !== 0n) {
        violations.push({ line: i, rule: 'both_sides', message: `line ${i} has a debit and a credit; the net is written` });
      }
      const net = debit.cents - credit.cents;
      balance += net;
      // A line on one side keeps its own sign; one on both sides is written as its net.
      const both = debit.cents !== 0n && credit.cents !== 0n;
      const side = both ? (net >= 0n ? 'D' : 'H') : credit.cents !== 0n ? 'H' : 'D';
      const amount = both ? (net >= 0n ? net : -net) : side === 'H' ? credit.cents : debit.cents;
      const position = i === start ? 'I' : i === end ? 'U' : 'M';
      out += head(company, formatSuenlaceDate(line.date), '0')
        .put(16, suenlaceText(account(line.account, i), 12))
        .put(28, suenlaceText(line.accountName, 30))
        .put(58, side)
        .put(59, suenlaceText(line.document, 10))
        .put(69, position)
        .put(70, suenlaceText(line.description, 30))
        .put(100, formatSuenlaceAmount(amount))
        .toString();
    }
    if (balance !== 0n) {
      violations.push({
        line: start,
        rule: 'entry_unbalanced',
        message: `entry ${key} is off by ${formatSuenlaceAmount(balance)}`,
      });
    }
    start = end + 1;
  }

  return { fileName: SUENLACE_FILE_NAME, content: out, violations };
}
