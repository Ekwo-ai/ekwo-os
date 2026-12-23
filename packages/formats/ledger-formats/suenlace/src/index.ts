/**
 * SUENLACE.DAT — the input link file of an accounting application.
 *
 * A sequential file of records of 256 bytes: 254 characters and a carriage
 * return with its line feed. Each record says what it is at position 15. This
 * package writes the ones that carry a set of books and its VAT books:
 *
 * - `C`, an account created or updated, with its name and tax number;
 * - `0`, a line of an entry without VAT, the entry opened by a line marked
 *   `I`, continued by lines marked `M` and closed by a line marked `U`;
 * - `1` or `2`, the head of an invoice or of a corrective invoice: the
 *   customer or supplier and the total, which opens its entry;
 * - `9`, a line of that invoice — its base, its VAT, surcharge and
 *   withholding — which fills the VAT books of the receiving application;
 * - `4`, the invoice a corrective invoice corrects, after its entry.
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

/** What an invoice records: position 58 of its head. */
export type SuenlaceInvoiceKind = 'sale' | 'purchase' | 'investment';

/** The digit position 58 writes for each kind. */
export const SUENLACE_INVOICE_KIND: Readonly<Record<SuenlaceInvoiceKind, string>> = {
  sale: '1',
  purchase: '2',
  investment: '3',
};

/**
 * The sub-types the document lists for each kind, position 100 of a record 9.
 * Which one an operation is belongs to the rules of the country, and comes
 * from the caller; the file only knows the codes it accepts.
 */
export const SUENLACE_SUBTYPES: Readonly<Record<SuenlaceInvoiceKind, readonly string[]>> = {
  sale: ['01', '02', '03', '04', '05', '06', '07', '08', '09'],
  purchase: ['01', '02', '03', '04', '06', '07'],
  investment: ['01', '02', '03', '04', '06', '07'],
};

/** One line of an invoice, a record `9`: a base and the taxes on it. */
export interface SuenlaceInvoiceLine {
  /** The sales or purchases account the base goes to. */
  account: string;
  /** Used when the account does not exist yet; an existing name is kept. */
  accountName: string;
  description?: string | null;
  /**
   * `charge` puts the base on the side an invoice of its kind puts it —
   * credit for a sale, debit for a purchase — and `allowance` on the other
   * side. Defaults to `charge`.
   */
  side?: 'charge' | 'allowance';
  /** The sub-type of the operation, two digits: {@link SUENLACE_SUBTYPES}. */
  subtype: string;
  base: number | Decimal;
  /** Percentages, `21` or `5.2`; amounts, in the currency of the file. */
  vatRate?: number | Decimal | null;
  vat?: number | Decimal | null;
  surchargeRate?: number | Decimal | null;
  surcharge?: number | Decimal | null;
  withholdingRate?: number | Decimal | null;
  withholding?: number | Decimal | null;
  /** The return the line goes to, two digits of the document's list (`01` is the 347). */
  form?: string | null;
  /**
   * Whether the base is shown with VAT, position 175. A line with VAT,
   * surcharge or withholding must say yes; defaults to yes, so that the base
   * appears in the VAT books.
   */
  subjectToVat?: boolean;
  /** A received invoice whose VAT follows the cash basis. */
  cashBasis?: boolean;
  /** The accounts of the VAT, the surcharge and the withholding, when not the application's own. */
  vatAccount?: string | null;
  surchargeAccount?: string | null;
  withholdingAccount?: string | null;
}

/** An invoice with VAT: a record `1` (or `2` for a corrective invoice), its records `9`. */
export interface SuenlaceInvoice {
  /** The date of the entry. */
  date: IsoDate | Date;
  kind: SuenlaceInvoiceKind;
  /** The customer or supplier account. */
  account: string;
  accountName: string;
  /**
   * The number of the invoice. The file holds ten characters: a longer number
   * keeps its last ten, where the sequence that tells two invoices apart is,
   * and two invoices of one kind that come out the same are reported.
   */
  document: string;
  description?: string | null;
  /**
   * The total of the invoice: the bases, plus VAT and surcharge, less the
   * withholding. A corrective invoice that lowers the original carries
   * positive amounts, one that raises it negative ones.
   */
  total: number | Decimal;
  /**
   * The tax number of the other party, when it differs from the one on its
   * account — an invoice on a generic account; its name and postal code are
   * written with it.
   */
  taxNumber?: string | null;
  partyName?: string | null;
  postalCode?: string | null;
  /** The date of the operation, when it is not the date of the entry. */
  operationDate?: IsoDate | Date | null;
  /** The date of the invoice, when it is not the date of the entry. */
  invoiceDate?: IsoDate | Date | null;
  /**
   * The invoice a corrective invoice corrects: it makes the head a record
   * `2`, its date is the date of the operation, and a record `4` carries it.
   */
  corrects?: { document: string; date: IsoDate | Date } | null;
  lines: readonly SuenlaceInvoiceLine[];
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
  /** Invoices with VAT, written after the entries. */
  invoices?: readonly SuenlaceInvoice[];
}

export interface SuenlaceViolation {
  /** Zero-based index in the lines, or `null` for an account, an invoice or the file. */
  line: number | null;
  /** Zero-based index in the invoices, when the rule is about one. */
  invoice?: number;
  rule:
    | 'account_digits'
    | 'account_collision'
    | 'entry_unbalanced'
    | 'entry_single_line'
    | 'entry_split'
    | 'both_sides'
    | 'amount_scale'
    | 'no_date'
    | 'invoice_no_lines'
    | 'invoice_unbalanced'
    | 'invoice_subtype'
    | 'invoice_number_collision'
    | 'subject_to_vat';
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

/** A percentage as the file holds it, `xx.xx`: `21` is `21.00`, `5.2` is `05.20`. */
export function formatSuenlaceRate(value: number | Decimal | null | undefined): string {
  if (value === null || value === undefined) return '00.00';
  const { cents: hundredths, rounded } = cents(value, 'a rate');
  if (rounded || hundredths < 0n || hundredths > 9999n) {
    throw new SuenlaceError(`a rate is 0 to 99.99 with two decimals at most, got ${String(value)}`);
  }
  const digits = hundredths.toString().padStart(4, '0');
  return `${digits.slice(0, 2)}.${digits.slice(2)}`;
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

/** The number of an invoice in its ten characters: the end of a longer one. */
export function suenlaceInvoiceNumber(value: string): string {
  const text = value.trim();
  return text.length > 10 ? text.slice(-10) : text;
}

/** One record: the fields laid at their positions, then CR LF. */
class Fields {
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
function head(company: string, date: string, type: string): Fields {
  return new Fields().put(1, '4').put(2, company).put(7, date).put(15, type).put(253, 'E').put(254, 'N');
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

  const first = lines[0]?.date ?? options.invoices?.[0]?.date;
  const firstDate = first === undefined ? null : formatSuenlaceDate(first);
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

  const numbers = new Map<string, string>();
  (options.invoices ?? []).forEach((invoice, index) => {
    const written = `${invoice.kind} ${suenlaceInvoiceNumber(invoice.document)}`;
    const before = numbers.get(written);
    if (before === undefined) numbers.set(written, invoice.document);
    else if (before !== invoice.document) {
      violations.push({
        line: null,
        invoice: index,
        rule: 'invoice_number_collision',
        message: `invoices ${before} and ${invoice.document} are both written ${suenlaceInvoiceNumber(invoice.document)}`,
      });
    }
    out += invoiceRecords(company, invoice, index, account, violations);
  });

  return { fileName: SUENLACE_FILE_NAME, content: out, violations };
}

/** An optional amount, as cents; what is finer than the cent is reported. */
function optionalCents(
  value: number | Decimal | null | undefined,
  what: string,
  report: () => void,
): bigint {
  if (value === null || value === undefined) return 0n;
  const amount = cents(value, what);
  if (amount.rounded) report();
  return amount.cents;
}

/**
 * One invoice: its head, a record `1` or `2` that opens the entry, then a
 * record `9` per line, the last one closing the entry with `U`; then, for a
 * corrective invoice, the record `4` that names the invoice it corrects.
 */
function invoiceRecords(
  company: string,
  invoice: SuenlaceInvoice,
  index: number,
  account: (code: string, line: number | null) => string,
  violations: SuenlaceViolation[],
): string {
  const kind = SUENLACE_INVOICE_KIND[invoice.kind];
  if (kind === undefined) throw new SuenlaceError(`invoice ${index}: kind is sale, purchase or investment, got ${String(invoice.kind)}`);
  const report = (rule: SuenlaceViolation['rule'], message: string): void => {
    violations.push({ line: null, invoice: index, rule, message });
  };
  const scale = (): void => report('amount_scale', `invoice ${invoice.document} has an amount finer than the cent`);
  const date = formatSuenlaceDate(invoice.date);
  const optionalDate = (value: IsoDate | Date | null | undefined): string =>
    value === null || value === undefined ? '' : formatSuenlaceDate(value);
  const corrects = invoice.corrects ?? null;
  const total = optionalCents(invoice.total, `invoice ${index} total`, scale);

  const withParty = invoice.taxNumber !== null && invoice.taxNumber !== undefined && invoice.taxNumber.trim() !== '';
  let out = head(company, date, corrects === null ? '1' : '2')
    .put(16, suenlaceText(account(invoice.account, null), 12))
    .put(28, suenlaceText(invoice.accountName, 30))
    .put(58, kind)
    .put(59, suenlaceText(suenlaceInvoiceNumber(invoice.document), 10))
    .put(69, 'I')
    .put(70, suenlaceText(invoice.description, 30))
    .put(100, formatSuenlaceAmount(total))
    .put(176, suenlaceText(withParty ? invoice.taxNumber : '', 14))
    .put(190, suenlaceText(withParty ? invoice.partyName : '', 40))
    .put(230, suenlaceText(withParty ? invoice.postalCode : '', 5))
    .put(237, suenlaceText(corrects === null ? optionalDate(invoice.operationDate) : formatSuenlaceDate(corrects.date), 8))
    .put(245, suenlaceText(optionalDate(invoice.invoiceDate), 8))
    .toString();

  if (invoice.lines.length === 0) {
    report('invoice_no_lines', `invoice ${invoice.document} has no line, and its entry cannot close with U`);
  }

  let sum = 0n;
  invoice.lines.forEach((line, i) => {
    const what = `invoice ${index} line ${i}`;
    if (!/^\d{2}$/.test(line.subtype) || !SUENLACE_SUBTYPES[invoice.kind].includes(line.subtype)) {
      report('invoice_subtype', `${what}: sub-type ${line.subtype} is not one of a ${invoice.kind} invoice`);
    }
    const form = line.form ?? '';
    if (form !== '' && !/^\d{2}$/.test(form)) throw new SuenlaceError(`${what}: form is two digits, got ${form}`);
    const base = optionalCents(line.base, `${what} base`, scale);
    const vat = optionalCents(line.vat, `${what} vat`, scale);
    const surcharge = optionalCents(line.surcharge, `${what} surcharge`, scale);
    const withholding = optionalCents(line.withholding, `${what} withholding`, scale);
    const taxed = vat !== 0n || surcharge !== 0n || withholding !== 0n;
    const subject = line.subjectToVat ?? true;
    if (taxed && !subject) {
      report('subject_to_vat', `${what} carries a tax and is said not subject to VAT`);
    }
    const allowance = line.side === 'allowance';
    const net = base + vat + surcharge - withholding;
    sum += allowance ? -net : net;
    const optionalAccount = (code: string | null | undefined): string =>
      code === null || code === undefined || code.trim() === '' ? '' : account(code, null);
    out += head(company, date, '9')
      .put(16, suenlaceText(account(line.account, null), 12))
      .put(28, suenlaceText(line.accountName, 30))
      .put(58, allowance ? 'A' : 'C')
      .put(59, suenlaceText(suenlaceInvoiceNumber(invoice.document), 10))
      .put(69, i === invoice.lines.length - 1 ? 'U' : 'M')
      .put(70, suenlaceText(line.description ?? invoice.description, 30))
      .put(100, suenlaceText(line.subtype, 2))
      .put(102, formatSuenlaceAmount(base))
      .put(116, formatSuenlaceRate(line.vatRate))
      .put(121, formatSuenlaceAmount(vat))
      .put(135, formatSuenlaceRate(line.surchargeRate))
      .put(140, formatSuenlaceAmount(surcharge))
      .put(154, formatSuenlaceRate(line.withholdingRate))
      .put(159, formatSuenlaceAmount(withholding))
      .put(173, suenlaceText(form, 2))
      .put(175, subject ? 'S' : 'N')
      .put(177, line.cashBasis === true ? 'S' : ' ')
      .put(192, suenlaceText(optionalAccount(line.vatAccount), 12))
      .put(204, suenlaceText(optionalAccount(line.surchargeAccount), 12))
      .put(216, suenlaceText(optionalAccount(line.withholdingAccount), 12))
      .toString();
  });

  if (invoice.lines.length > 0 && sum !== total) {
    report(
      'invoice_unbalanced',
      `invoice ${invoice.document}: its lines come to ${formatSuenlaceAmount(sum)}, its total is ${formatSuenlaceAmount(total)}`,
    );
  }

  if (corrects !== null) {
    // Positions 162 to 253 are reserved in a record 4: no currency there.
    out += head(company, date, '4')
      .put(59, formatSuenlaceDate(corrects.date))
      .put(67, suenlaceText(suenlaceInvoiceNumber(corrects.document), 10))
      .put(253, ' ')
      .toString();
  }
  return out;
}
