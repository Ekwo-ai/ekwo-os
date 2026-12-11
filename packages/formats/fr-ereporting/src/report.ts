/**
 * From the documents and the payments of a period to the model of each file,
 * with every rule it breaks.
 *
 * Which document goes where (Dossier général v3.2, § 3.7.3 to 3.7.6):
 *
 * - a sale to a person who is not taxable — no VAT number, no SIREN — is
 *   totalled per day, currency and category of transaction (TG-31, flow
 *   10.3), wherever that person lives;
 * - a sale to a taxable person of another country is reported invoice by
 *   invoice (TG-8, flow 10.1), the company as seller (`SE`);
 * - a purchase from a supplier of another country is reported invoice by
 *   invoice too, the company as buyer (`BY`), in a file of its own: the role
 *   of the declarant (TT-15) is one per transmission;
 * - a sale or a purchase between two taxable persons of the company's own
 *   country is an electronic invoice (flow 1), not e-reported: it is named in
 *   `skipped`, with that reason.
 *
 * Payments (§ 3.7.4 and 3.7.6, CGI art. 290 A): only what settles a tax due
 * on receipt — a tax row whose `cash_basis` is true — is reported, per
 * invoice and payment for a taxable customer of another country (TG-34, flow
 * 10.2), per day for a person who is not taxable (TG-37, flow 10.4). What a
 * payment settled is spread over the rates of the invoice in proportion to
 * what each rate weighs in its total, tax included, and only the share of
 * the taxes due on receipt is reported.
 *
 * Nothing is guessed: a figure, a code or an identifier the books do not
 * hold is a violation named after what is missing, and the file is still
 * written so that it can be read.
 */

import {
  AMOUNT_DECIMALS,
  AMOUNT_DIGITS,
  BUSINESS_PROCESS,
  CATEGORY_CODES,
  CREDIT_NOTE_NET_OF_TAX,
  EUROPEAN_UNION_MEMBERS,
  IDENTIFIER,
  MAX_INVOICE_ID,
  MAX_TRANSMISSION_ID,
  PARTY_SCHEMES,
  RATES,
  SIREN_SCHEME,
  SIRET_SCHEME,
  TAX_CURRENCY,
  TRANSACTION_CATEGORIES,
  TRANSMISSION_TYPES,
  VAT_CATEGORIES,
} from './codes.js';
import { type Decimal, compare, formatDecimal, parseDecimal, roundXPath, significantScale } from './decimal.js';
import type { Platform, ReportData, ReportInput, ReportedDocument, ReportedPayment, Row, Skipped, Violation } from './types.js';

/** Thrown for what would make a report absurd rather than incomplete. */
export class EreportingError extends Error {
  override name = 'EreportingError';
}

// ---------------------------------------------------------------------------
// The model of a file
// ---------------------------------------------------------------------------

export interface PartyModel {
  id: string | null;
  scheme: string | null;
  vat: string | null;
  country: string | null;
}

export interface TaxSubTotalModel {
  taxable: string;
  tax: string;
  category: string | null;
  percent: string | null;
  exemptionReason: string | null;
  exemptionCode: string | null;
}

export interface InvoiceModel {
  id: string;
  issueDate: string;
  typeCode: string;
  currency: string;
  dueDate: string | null;
  process: string | null;
  referenced: { id: string; issueDate: string | null } | null;
  seller: PartyModel;
  buyer: PartyModel;
  taxExclusive: string;
  taxAmount: string;
  subtotals: TaxSubTotalModel[];
}

export interface DailyTransactionsModel {
  date: string;
  currency: string;
  category: string;
  taxExclusive: string;
  taxTotal: string;
  count: number;
  subtotals: { percent: string; taxable: string; tax: string }[];
}

export interface ReceivedModel {
  percent: string;
  currency: string;
  amount: string;
}

export interface PaymentInvoiceModel {
  id: string;
  issueDate: string;
  date: string;
  subtotals: ReceivedModel[];
}

export interface DailyPaymentsModel {
  date: string;
  subtotals: ReceivedModel[];
}

export interface ReportModel {
  data: ReportData;
  role: 'SE' | 'BY';
  id: string;
  typeCode: string;
  issuedAt: string;
  sender: Platform | null;
  issuer: { id: string | null; name: string | null };
  period: { start: string; end: string };
  invoices: InvoiceModel[];
  daily: DailyTransactionsModel[];
  paymentInvoices: PaymentInvoiceModel[];
  dailyPayments: DailyPaymentsModel[];
  violations: Violation[];
}

// ---------------------------------------------------------------------------
// Reading the rows
// ---------------------------------------------------------------------------

function text(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s === '' ? null : s;
}

function identifiers(value: unknown): Record<string, string> {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, string>;
}

function decimal(value: unknown, what: string): Decimal {
  const parsed = parseDecimal(value as string | number | null | undefined);
  if (parsed === null) throw new EreportingError(`${what} is not a number: ${String(value)}`);
  return parsed;
}

/** `2026-09-04` → `20260904` (rule G1.09). */
export function compactDate(date: string): string {
  return date.slice(0, 10).replaceAll('-', '');
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** `2026-09-11T08:30:00+02:00` → `20260911083000` (rule G7.53), the time as written, at its own offset. */
export function compactDateTime(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(value);
  return match === null ? null : match.slice(1, 7).join('');
}

const isSale = (docType: string): boolean => docType === 'sale_invoice' || docType === 'sale_credit_note';
const isPurchase = (docType: string): boolean => docType === 'purchase_invoice' || docType === 'purchase_credit_note';
const isCreditNote = (docType: string): boolean => docType.endsWith('_credit_note');

/** The SIREN of a party: its own `0002` identifier, else the first nine digits of its SIRET, else its registration number. */
function sirenOf(ids: Record<string, string>, registration: string | null): string | null {
  const siren = text(ids[SIREN_SCHEME]);
  if (siren !== null) return siren;
  const siret = text(ids[SIRET_SCHEME]) ?? registration;
  if (siret !== null && /^\d{14}$/.test(siret.replaceAll(' ', ''))) return siret.replaceAll(' ', '').slice(0, 9);
  if (registration !== null && /^\d{9}$/.test(registration.replaceAll(' ', ''))) return registration.replaceAll(' ', '');
  return null;
}

interface Party {
  name: string | null;
  vat: string | null;
  country: string | null;
  ids: Record<string, string>;
  registration: string | null;
}

function companyOf(header: Row): Party {
  return {
    name: text(header['seller_legal_name']) ?? text(header['seller_name']),
    vat: text(header['seller_vat_number']),
    country: text(header['seller_country'])?.toUpperCase() ?? null,
    ids: identifiers(header['seller_identifiers']),
    registration: text(header['seller_registration_number']),
  };
}

function contactOf(header: Row): Party {
  return {
    name: text(header['buyer_name']),
    vat: text(header['buyer_vat_number']),
    country: text(header['buyer_country'])?.toUpperCase() ?? null,
    ids: identifiers(header['buyer_identifiers']),
    registration: text(header['buyer_registration_number']),
  };
}

/** A party with a VAT number or an identifier of rule G2.19 is taxable; one with neither is not. */
function isTaxable(party: Party): boolean {
  return party.vat !== null || Object.values(PARTY_SCHEMES).some((scheme) => text(party.ids[scheme]) !== null);
}

/**
 * TT-33 / TT-36 and their scheme, by rule G2.19: the SIREN of a party of the
 * company's country, the VAT number of a party of another Member State, the
 * country and the first sixteen characters of the name of a party outside
 * the European Union. RIDET and TAHITI are read where the party holds them.
 */
function partyModel(party: Party, home: string | null): PartyModel {
  const vat = party.vat;
  for (const scheme of [PARTY_SCHEMES.ridet, PARTY_SCHEMES.tahiti]) {
    const id = text(party.ids[scheme]);
    if (id !== null) return { id, scheme, vat, country: party.country };
  }
  if (party.country !== null && party.country === home) {
    return { id: sirenOf(party.ids, party.registration), scheme: PARTY_SCHEMES.siren, vat, country: party.country };
  }
  if (party.country !== null && EUROPEAN_UNION_MEMBERS.has(party.country)) {
    return { id: text(party.ids[PARTY_SCHEMES.europeanUnion]) ?? vat, scheme: PARTY_SCHEMES.europeanUnion, vat, country: party.country };
  }
  const outside = text(party.ids[PARTY_SCHEMES.outside]) ?? (party.country !== null && party.name !== null ? `${party.country}${party.name.slice(0, 16)}` : null);
  return { id: outside, scheme: PARTY_SCHEMES.outside, vat, country: party.country };
}

type Scope = 'b2c' | 'international_sale' | 'international_purchase';

/** Where a document belongs, or why it is not reported. */
function scopeOf(document: ReportedDocument): Scope | { skip: string } {
  const { header } = document;
  const docType = String(header['doc_type']);
  const company = companyOf(header);
  const contact = contactOf(header);
  if (isSale(docType)) {
    if (!isTaxable(contact)) return 'b2c';
    if (contact.country !== null && contact.country === company.country) {
      return { skip: 'a sale between two taxable persons established in the same country is an electronic invoice (flow 1), not e-reported' };
    }
    return 'international_sale';
  }
  if (isPurchase(docType)) {
    if (contact.country !== null && contact.country === company.country) {
      return { skip: 'a purchase from a supplier established in the same country is received as an electronic invoice (flow 1), not e-reported' };
    }
    return 'international_purchase';
  }
  return { skip: `a ${docType} is neither a sale nor a purchase` };
}

function nameOf(document: ReportedDocument): string {
  const { header } = document;
  return text(isPurchase(String(header['doc_type'])) ? header['supplier_reference'] : header['number']) ?? text(header['number']) ?? String(header['document_id'] ?? '(no number)');
}

// ---------------------------------------------------------------------------
// The rules that read one value
// ---------------------------------------------------------------------------

class Rules {
  readonly violations: Violation[] = [];

  add(code: string, message: string, document?: string): void {
    if (this.violations.some((v) => v.code === code && v.message === message && v.document === document)) return;
    this.violations.push(document === undefined ? { code, message } : { code, message, document });
  }

  /** G1.09 and G1.36: a date, between 2000 and 2099. */
  date(value: unknown, term: string, document?: string): string {
    const date = text(value);
    if (date === null || !ISO_DATE.test(date.slice(0, 10))) {
      this.add('input:date', `${term} is not a date: ${String(value)}.`, document);
      return '';
    }
    const year = Number(date.slice(0, 4));
    if (year < 2000 || year > 2099) this.add('G1.36', `${term} is in ${year}; a date of the file is between 2000 and 2099.`, document);
    return compactDate(date);
  }

  /** G1.05: an invoice identifier, 35 characters at most, letters, digits, space, `-`, `+`, `_` and `/`. */
  invoiceId(value: string | null, term: string, document: string, missing: string): string {
    if (value === null) {
      this.add(missing, `${term}: the document has no number.`, document);
      return '';
    }
    if (value.length > MAX_INVOICE_ID || !IDENTIFIER.test(value)) {
      this.add('G1.05', `${term} "${value}" is more than ${MAX_INVOICE_ID} characters, or holds a character other than letters, digits, space, - + _ /, or spaces at its ends or in a row.`, document);
    }
    return value;
  }

  /** G1.14: 19 digits at most, 2 after the point. */
  amount(value: Decimal, term: string, document?: string, decimals = AMOUNT_DECIMALS): string {
    const scale = significantScale(value);
    const digits = formatDecimal(value).replace(/[-.]/g, '').length;
    if (scale > decimals || digits > AMOUNT_DIGITS) {
      this.add(decimals === AMOUNT_DECIMALS ? 'G1.14' : 'G7.07', `${term} ${formatDecimal(value)} has more than ${AMOUNT_DIGITS} digits or ${decimals} decimals.`, document);
    }
    return formatDecimal(value, AMOUNT_DECIMALS);
  }

  /** G1.24: a rate of the list. */
  rate(value: unknown, term: string, document?: string): string | null {
    const rate = parseDecimal(value as string | number | null | undefined);
    if (rate === null) {
      this.add('input:tax_rate', `${term}: the tax has no rate.`, document);
      return null;
    }
    const written = formatDecimal(rate);
    if (!RATES.some((allowed) => compare(parseDecimal(allowed) as Decimal, rate) === 0)) {
      this.add('G1.24', `${term} ${written} % is not a rate the specification accepts (${RATES.join(', ')}).`, document);
    }
    return written;
  }

  /** G1.10: an ISO 4217 code. */
  currency(value: unknown, term: string, document?: string): string {
    const code = text(value)?.toUpperCase() ?? '';
    if (!/^[A-Z]{3}$/.test(code)) this.add('G1.10', `${term} "${code}" is not an ISO 4217 currency code.`, document);
    return code;
  }

  /** G2.01: an ISO 3166 alpha-2 code. */
  country(value: string | null, term: string, document?: string, required = true): void {
    if (value === null) {
      if (required) this.add('G6.08', `${term} is mandatory, and the party has no country.`, document);
      return;
    }
    if (!/^[A-Z]{2}$/.test(value)) this.add('G2.01', `${term} "${value}" is not an ISO 3166 alpha-2 country code.`, document);
  }

  /** G2.19 and G2.33: a party's identifier, its scheme, and its VAT number where the scheme asks for one. */
  party(party: PartyModel, who: 'seller' | 'buyer', document: string): void {
    const term = who === 'seller' ? 'TT-33' : 'TT-36';
    if (party.id === null) {
      this.add(
        who === 'buyer' ? 'G6.28' : 'G6.08',
        `${term}: the ${who} has no identifier — ${
          party.scheme === PARTY_SCHEMES.siren ? 'a SIREN (identifier 0002 or SIRET 0009)' : party.scheme === PARTY_SCHEMES.europeanUnion ? 'a VAT number' : 'a country and a name'
        } is read from the books, and none was found.`,
        document,
      );
    } else if (party.scheme === PARTY_SCHEMES.siren && !/^\d{9}$/.test(party.id)) {
      this.add('G2.19', `${term} "${party.id}" is not a SIREN of nine digits.`, document);
    } else if (party.id.length > 18) {
      this.add('G2.19', `${term} "${party.id}" is more than 18 characters.`, document);
    }
    if ((party.scheme === PARTY_SCHEMES.siren || party.scheme === PARTY_SCHEMES.europeanUnion) && party.vat === null) {
      this.add('G2.33', `${who === 'seller' ? 'TT-34' : 'TT-38'}: a ${who} identified by scheme ${party.scheme} carries its VAT number, and the books hold none.`, document);
    }
    if (party.vat !== null && party.vat.length > 18) this.add('G2.33', `The VAT number "${party.vat}" of the ${who} is more than 18 characters.`, document);
  }
}

// ---------------------------------------------------------------------------
// Cents, and spreading an amount
// ---------------------------------------------------------------------------

function toCents(value: Decimal): bigint {
  if (value.scale <= 2) return value.units * 10n ** BigInt(2 - value.scale);
  return roundXPath(value, 2).units;
}

const fromCents = (units: bigint): Decimal => ({ units, scale: 2 });

/**
 * Splits `total` over `weights` in proportion, each share truncated to the
 * cent, and what truncation leaves to the largest weight — so the shares
 * always add up to the total.
 */
export function spread(total: bigint, weights: readonly bigint[]): bigint[] {
  const whole = weights.reduce((a, b) => a + b, 0n);
  if (whole === 0n) return weights.map(() => 0n);
  const shares = weights.map((w) => (total * w) / whole);
  const rest = total - shares.reduce((a, b) => a + b, 0n);
  if (rest !== 0n) {
    const size = (w: bigint): bigint => (w < 0n ? -w : w);
    let largest = 0;
    weights.forEach((w, i) => {
      if (size(w) > size(weights[largest] as bigint)) largest = i;
    });
    shares[largest] = (shares[largest] as bigint) + rest;
  }
  return shares;
}

// ---------------------------------------------------------------------------
// One document
// ---------------------------------------------------------------------------

interface TaxRow {
  id: string | null;
  code: string | null;
  category: string | null;
  rate: Decimal | null;
  base: bigint;
  tax: bigint;
  exemptionCode: string | null;
  exemptionReason: string | null;
  cashBasis: boolean;
  ereportingCategory: string | null;
}

function taxRows(document: ReportedDocument, name: string): TaxRow[] {
  return document.taxes.map((row) => ({
    id: text(row['tax_id']),
    code: text(row['tax_code']),
    category: text(row['vat_category'])?.toUpperCase() ?? null,
    rate: parseDecimal(row['tax_rate'] as string | number | null | undefined),
    base: toCents(decimal(row['base_amount'], `base_amount of a tax of ${name}`)),
    tax: toCents(decimal(row['tax_charged'], `tax_charged of a tax of ${name}`)),
    exemptionCode: text(row['exemption_code']),
    exemptionReason: text(row['exemption_reason']),
    cashBasis: row['cash_basis'] === true,
    ereportingCategory: text(row['ereporting_category'])?.toUpperCase() ?? null,
  }));
}

/** The kinds of what a document sold: its product lines, goods or service. */
function kindsOf(document: ReportedDocument): Set<string | null> {
  return new Set(
    document.lines
      .filter((line) => (text(line['line_type']) ?? 'product') === 'product')
      .map((line) => text(line['product_kind'])),
  );
}

/** TT-28 (rule G1.02): B1, S1 or M1, from the kinds of the product lines. */
function processOf(document: ReportedDocument, rules: Rules, name: string): string | null {
  const kinds = kindsOf(document);
  if (kinds.has(null) || kinds.size === 0) {
    rules.add('input:product_kind', 'TT-28: a line of the document names no product, so whether it sold goods or services is not in the books.', name);
    return null;
  }
  if (kinds.size > 1) return BUSINESS_PROCESS.both;
  return kinds.has('goods') ? BUSINESS_PROCESS.goods : BUSINESS_PROCESS.service;
}

/** The checks every tax row of a reported invoice passes, and its TG-23. */
function subTotalOf(row: TaxRow, rules: Rules, name: string, creditNote: boolean, sellerVat: string | null): TaxSubTotalModel {
  if (row.category === null || !(VAT_CATEGORIES as readonly string[]).includes(row.category)) {
    rules.add('G2.31', `TT-56: the VAT category "${row.category ?? ''}" of tax ${row.code ?? ''} is not one the specification accepts (${VAT_CATEGORIES.join(', ')}).`, name);
  }
  if (row.category === 'E') {
    if (row.exemptionCode === null || row.exemptionReason === null) {
      rules.add('G1.40', `TT-58 / TT-59: tax ${row.code ?? ''} is an exemption, and its exemption ${row.exemptionCode === null ? 'code' : 'reason'} is not in the books.`, name);
    }
    if (sellerVat === null) rules.add('G1.102', 'TT-34: an invoice with an exempt tax carries the VAT number of its seller, and the books hold none.', name);
  }
  if (row.exemptionCode === CREDIT_NOTE_NET_OF_TAX && !creditNote) {
    rules.add('G6.21', `TT-59: ${CREDIT_NOTE_NET_OF_TAX} is the code of a credit note net of tax, and this document is not a credit note.`, name);
  }
  return {
    taxable: rules.amount(fromCents(row.base), 'TT-54', name),
    tax: rules.amount(fromCents(row.tax), 'TT-55', name),
    category: row.category,
    percent: rules.rate(row.rate === null ? null : formatDecimal(row.rate), `TT-57 of tax ${row.code ?? ''}`, name),
    exemptionReason: row.category === 'E' ? row.exemptionReason : null,
    exemptionCode: row.category === 'E' || row.exemptionCode === CREDIT_NOTE_NET_OF_TAX ? row.exemptionCode : null,
  };
}

/** G1.53: the totals of the header and the sum of the tax rows, within a cent. */
function checkTotals(document: ReportedDocument, rows: readonly TaxRow[], rules: Rules, name: string, untaxedTerm: string, taxTerm: string): void {
  const untaxed = toCents(decimal(document.header['amount_untaxed'], `amount_untaxed of ${name}`));
  const tax = toCents(decimal(document.header['amount_tax'], `amount_tax of ${name}`));
  const base = rows.reduce((a, r) => a + r.base, 0n);
  const charged = rows.reduce((a, r) => a + r.tax, 0n);
  const off = (a: bigint, b: bigint): boolean => (a - b > 1n || b - a > 1n);
  if (off(untaxed, base)) {
    rules.add('G1.53', `${untaxedTerm} ${formatDecimal(fromCents(untaxed), 2)} is not the sum of the taxable amounts, ${formatDecimal(fromCents(base), 2)}.`, name);
  }
  if (off(tax, charged)) {
    rules.add('G1.53', `${taxTerm} ${formatDecimal(fromCents(tax), 2)} is not the sum of the tax amounts, ${formatDecimal(fromCents(charged), 2)}.`, name);
  }
}

/** The tax of a document in euros (rule G6.23): its own where it is in euros, the posted one where it is not. */
function taxInEuros(document: ReportedDocument, rows: readonly TaxRow[], rules: Rules, name: string): bigint {
  const currency = text(document.header['currency_code'])?.toUpperCase();
  if (currency === TAX_CURRENCY) return rows.reduce((a, r) => a + r.tax, 0n);
  const accounting = document.accounting ?? null;
  if (accounting === null || accounting.currency.toUpperCase() !== TAX_CURRENCY) {
    rules.add('G6.23', `TT-52: the tax of a document in ${currency ?? 'no currency'} is reported in euros, and the books give no amount in euros for it.`, name);
    return rows.reduce((a, r) => a + r.tax, 0n);
  }
  return rows.reduce((a, r) => a + toCents(parseDecimal(accounting.taxes[r.code ?? ''] ?? '0') ?? { units: 0n, scale: 0 }), 0n);
}

function invoiceOf(document: ReportedDocument, scope: 'international_sale' | 'international_purchase', rules: Rules): InvoiceModel {
  const { header } = document;
  const docType = String(header['doc_type']);
  const name = nameOf(document);
  const creditNote = isCreditNote(docType);
  const company = companyOf(header);
  const contact = contactOf(header);
  const [sellerParty, buyerParty] = scope === 'international_sale' ? [company, contact] : [contact, company];
  const home = company.country;
  const seller = partyModel(sellerParty, home);
  const buyer = partyModel(buyerParty, home);
  rules.party(seller, 'seller', name);
  rules.party(buyer, 'buyer', name);
  rules.country(seller.country, 'TT-35', name);
  rules.country(buyer.country, 'TT-39', name, false);

  const id = rules.invoiceId(
    scope === 'international_sale' ? text(header['number']) : text(header['supplier_reference']),
    'TT-19',
    name,
    scope === 'international_sale' ? 'input:number' : 'input:supplier_reference',
  );
  let referenced: InvoiceModel['referenced'] = null;
  if (creditNote) {
    const refId = text(header['rectified_number']);
    const refDate = text(header['rectified_date']);
    if (refId === null || refDate === null) {
      rules.add('G1.32', 'TT-30 / TT-31: a credit note names the invoice it credits and its date, and the books link it to none.', name);
    }
    if (refId !== null) {
      referenced = { id: rules.invoiceId(refId, 'TT-30', name, 'G1.32'), issueDate: refDate === null ? null : rules.date(refDate, 'TT-31', name) };
    }
  }

  const rows = taxRows(document, name);
  if (rows.length === 0) rules.add('xsd:TG-23', 'TG-23: an invoice holds at least one breakdown of its VAT, and the document has no tax row.', name);
  checkTotals(document, rows, rules, name, 'TT-51', 'TT-52');
  const subtotals = rows.map((row) => subTotalOf(row, rules, name, creditNote, seller.vat));
  const due = text(header['due_date']);
  return {
    id,
    issueDate: rules.date(header['document_date'], 'TT-20', name),
    typeCode: creditNote ? '381' : '380',
    currency: rules.currency(header['currency_code'], 'TT-22', name),
    dueDate: due === null ? null : rules.date(due, 'TT-201', name),
    process: processOf(document, rules, name),
    referenced,
    seller,
    buyer,
    taxExclusive: rules.amount(fromCents(rows.reduce((a, r) => a + r.base, 0n)), 'TT-51', name),
    taxAmount: rules.amount(fromCents(taxInEuros(document, rows, rules, name)), 'TT-52', name),
    subtotals,
  };
}

/**
 * The share of each category of transaction in one tax row of a sale to a
 * person who is not taxable: its lines by kind, the row's base and tax spread
 * over them by their amounts.
 */
function categoriesOf(document: ReportedDocument, row: TaxRow, rules: Rules, name: string): { category: string; base: bigint; tax: bigint }[] {
  if (row.ereportingCategory !== null) {
    if (!CATEGORY_CODES.includes(row.ereportingCategory)) {
      rules.add('G1.68', `TT-81: "${row.ereportingCategory}", given for tax ${row.code ?? ''}, is not a category of transactions (${CATEGORY_CODES.join(', ')}).`, name);
    }
    return [{ category: row.ereportingCategory, base: row.base, tax: row.tax }];
  }
  if (row.category === 'O') return [{ category: TRANSACTION_CATEGORIES.notTaxedInFrance, base: row.base, tax: row.tax }];
  const lines = document.lines.filter((line) => (text(line['line_type']) ?? 'product') === 'product' && (row.id === null || text(line['tax_id']) === row.id));
  const byKind = new Map<string, bigint>();
  for (const line of lines) {
    const kind = text(line['product_kind']);
    if (kind !== 'goods' && kind !== 'service') {
      rules.add('input:product_kind', `TT-81: the line "${text(line['item_name']) ?? ''}" names no product, so whether it sold goods or services is not in the books.`, name);
      continue;
    }
    const category = kind === 'goods' ? TRANSACTION_CATEGORIES.goods : TRANSACTION_CATEGORIES.service;
    byKind.set(category, (byKind.get(category) ?? 0n) + toCents(decimal(line['amount_untaxed'], `amount_untaxed of a line of ${name}`)));
  }
  if (byKind.size === 0) return [];
  const categories = [...byKind.keys()];
  const weights = categories.map((c) => byKind.get(c) as bigint);
  const bases = spread(row.base, weights);
  const taxes = spread(row.tax, weights);
  return categories.map((category, i) => ({ category, base: bases[i] as bigint, tax: taxes[i] as bigint }));
}

// ---------------------------------------------------------------------------
// The files of a period
// ---------------------------------------------------------------------------

interface Built {
  models: ReportModel[];
  skipped: Skipped[];
}

function header(input: ReportInput, role: 'SE' | 'BY', first: ReportedDocument, rules: Rules): Omit<ReportModel, 'invoices' | 'daily' | 'paymentInvoices' | 'dailyPayments' | 'violations'> {
  const company = companyOf(first.header);
  const siren = sirenOf(company.ids, company.registration);
  if (siren === null || !/^\d{9}$/.test(siren)) {
    rules.add('G6.26', `TT-13: the declarant is identified by its SIREN, nine digits, and the company's books hold ${siren === null ? 'none (identifier 0002, SIRET 0009 or registration number)' : `"${siren}"`}.`);
  }
  if (company.name === null) rules.add('xsd:TT-14', 'TT-14: the company has no name.');
  if (input.platform === null) {
    rules.add('G6.22', 'TG-3: the file is sent by an accredited platform, and none was named: its registration number (four characters) and its name.');
  } else if (!/^[A-Za-z0-9]{4}$/.test(input.platform.id)) {
    rules.add('G6.22', `TT-8: "${input.platform.id}" is not the four-character registration number of an accredited platform.`);
  }
  const id = `${input.transmissionId}-${role}`;
  if (id.length > MAX_TRANSMISSION_ID || !IDENTIFIER.test(id)) {
    rules.add('G1.104', `TT-1 "${id}" is more than ${MAX_TRANSMISSION_ID} characters, or holds a character other than letters, digits, space, - + _ /.`);
  }
  const start = rules.date(input.period.start, 'TT-17');
  const end = rules.date(input.period.end, 'TT-18');
  if (start !== '' && end !== '' && end <= start) rules.add('G6.25', `The period ends on ${input.period.end}, which is not after its first day, ${input.period.start}.`);
  const issuedAt = compactDateTime(input.generatedAt);
  if (issuedAt === null) rules.add('G7.53', `TT-3: "${input.generatedAt}" is not a date and time.`);
  else if (end !== '' && issuedAt.slice(0, 8) <= end) rules.add('G7.43', `TT-3: the file is created on ${input.generatedAt.slice(0, 10)}, which is not after the end of its period, ${input.period.end}.`);
  return {
    data: input.data,
    role,
    id,
    typeCode: TRANSMISSION_TYPES[input.kind ?? 'initial'],
    issuedAt: issuedAt ?? '',
    sender: input.platform,
    issuer: { id: siren, name: company.name },
    period: { start, end },
  };
}

function emptyModel(base: ReturnType<typeof header>, rules: Rules): ReportModel {
  return { ...base, invoices: [], daily: [], paymentInvoices: [], dailyPayments: [], violations: rules.violations };
}

function buildTransactions(input: ReportInput): Built {
  const skipped: Skipped[] = [];
  const sales: ReportedDocument[] = [];
  const b2c: ReportedDocument[] = [];
  const purchases: ReportedDocument[] = [];
  for (const document of input.documents) {
    const scope = scopeOf(document);
    if (typeof scope === 'object') skipped.push({ document: nameOf(document), reason: scope.skip });
    else if (scope === 'international_sale') sales.push(document);
    else if (scope === 'international_purchase') purchases.push(document);
    else b2c.push(document);
  }

  const models: ReportModel[] = [];
  const asSeller = [...sales, ...b2c];
  if (asSeller.length > 0) {
    const rules = new Rules();
    const model = emptyModel(header(input, 'SE', asSeller[0] as ReportedDocument, rules), rules);
    model.invoices = sales.map((document) => invoiceOf(document, 'international_sale', rules));
    model.daily = dailyTransactions(b2c, rules);
    models.push(model);
  }
  if (purchases.length > 0) {
    const rules = new Rules();
    const model = emptyModel(header(input, 'BY', purchases[0] as ReportedDocument, rules), rules);
    model.invoices = purchases.map((document) => invoiceOf(document, 'international_purchase', rules));
    models.push(model);
  }
  return { models, skipped };
}

/** TG-31: one total per day, currency and category, with its breakdown by rate. A credit note counts against its day. */
function dailyTransactions(documents: readonly ReportedDocument[], rules: Rules): DailyTransactionsModel[] {
  interface Acc { date: string; currency: string; category: string; documents: Set<string>; rates: Map<string, { base: bigint; tax: bigint }> }
  const totals = new Map<string, Acc>();
  for (const document of documents) {
    const name = nameOf(document);
    const sign = isCreditNote(String(document.header['doc_type'])) ? -1n : 1n;
    const date = rules.date(document.header['document_date'], 'TT-77', name);
    const currency = rules.currency(document.header['currency_code'], 'TT-78', name);
    const rows = taxRows(document, name);
    checkTotals(document, rows, rules, name, 'TT-82', 'TT-83');
    if (currency !== TAX_CURRENCY) rules.add('G6.23', `TT-83: the tax of a sale in ${currency} is reported in euros, and a daily total is kept in the currency of its sales.`, name);
    for (const row of rows) {
      const percent = rules.rate(row.rate === null ? null : formatDecimal(row.rate), `TT-86 of tax ${row.code ?? ''}`, name);
      for (const share of categoriesOf(document, row, rules, name)) {
        const key = `${date}|${currency}|${share.category}`;
        const acc = totals.get(key) ?? { date, currency, category: share.category, documents: new Set<string>(), rates: new Map() };
        acc.documents.add(name);
        const rate = acc.rates.get(percent ?? '') ?? { base: 0n, tax: 0n };
        acc.rates.set(percent ?? '', { base: rate.base + sign * share.base, tax: rate.tax + sign * share.tax });
        totals.set(key, acc);
      }
    }
  }
  return [...totals.values()]
    .sort((a, b) => (a.date + a.currency + a.category).localeCompare(b.date + b.currency + b.category))
    .map((acc) => {
      const rates = [...acc.rates.entries()].sort(([a], [b]) => Number(a) - Number(b));
      return {
        date: acc.date,
        currency: acc.currency,
        category: acc.category,
        taxExclusive: rules.amount(fromCents(rates.reduce((s, [, r]) => s + r.base, 0n)), 'TT-82'),
        taxTotal: rules.amount(fromCents(rates.reduce((s, [, r]) => s + r.tax, 0n)), 'TT-83'),
        count: acc.documents.size,
        subtotals: rates.map(([percent, r]) => ({ percent, taxable: rules.amount(fromCents(r.base), 'TT-87'), tax: rules.amount(fromCents(r.tax), 'TT-88') })),
      };
    });
}

/**
 * What a payment received settles of each rate of the taxes due on receipt:
 * the amount spread over the tax rows of the invoice by what each weighs,
 * tax included, and the rows of the taxes due on invoicing left out.
 */
function receivedOf(payment: ReportedPayment, rules: Rules, name: string): ReceivedModel[] | null {
  const rows = taxRows(payment.document, name);
  if (!rows.some((row) => row.cashBasis)) return null;
  const currency = rules.currency(payment.document.header['currency_code'], 'TT-94', name);
  if (currency !== TAX_CURRENCY) rules.add('G6.27', `TT-95: an amount received is reported in euros, and this payment settled a document in ${currency}.`, name);
  const amount = toCents(decimal(payment.amount, `the amount of a payment on ${name}`));
  const shares = spread(amount, rows.map((row) => row.base + row.tax));
  const byRate = new Map<string, bigint>();
  rows.forEach((row, i) => {
    if (!row.cashBasis) return;
    const percent = rules.rate(row.rate === null ? null : formatDecimal(row.rate), `TT-93 of tax ${row.code ?? ''}`, name) ?? '';
    byRate.set(percent, (byRate.get(percent) ?? 0n) + (shares[i] as bigint));
  });
  return [...byRate.entries()]
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([percent, units]) => ({ percent, currency, amount: rules.amount(fromCents(units), 'TT-95', name) }));
}

function buildPayments(input: ReportInput): Built {
  const skipped: Skipped[] = [];
  const kept: { payment: ReportedPayment; scope: 'b2c' | 'international_sale' }[] = [];
  for (const payment of input.payments) {
    const scope = scopeOf(payment.document);
    const name = nameOf(payment.document);
    if (typeof scope === 'object') skipped.push({ document: name, reason: scope.skip });
    else if (scope === 'international_purchase') skipped.push({ document: name, reason: 'a payment made to a supplier is reported by the supplier, not by the buyer' });
    else if (isCreditNote(String(payment.document.header['doc_type']))) skipped.push({ document: name, reason: 'a refund on a credit note is not a payment received' });
    else kept.push({ payment, scope });
  }
  const rules = new Rules();
  const invoices: PaymentInvoiceModel[] = [];
  const daily = new Map<string, Map<string, { currency: string; units: bigint }>>();
  for (const { payment, scope } of kept) {
    const name = nameOf(payment.document);
    const received = receivedOf(payment, rules, name);
    if (received === null) {
      skipped.push({ document: name, reason: 'none of its taxes falls due on receipt, so its payment is not reported' });
      continue;
    }
    const date = rules.date(payment.paidOn, 'TT-92', name);
    if (scope === 'international_sale') {
      invoices.push({
        id: rules.invoiceId(text(payment.document.header['number']), 'TT-91', name, 'input:number'),
        issueDate: rules.date(payment.document.header['document_date'], 'TT-102', name),
        date,
        subtotals: received,
      });
    } else {
      const day = daily.get(date) ?? new Map();
      for (const r of received) {
        const key = `${r.percent}|${r.currency}`;
        const acc = day.get(key) ?? { currency: r.currency, units: 0n };
        acc.units += toCents(parseDecimal(r.amount) as Decimal);
        day.set(key, acc);
      }
      daily.set(date, day);
    }
  }
  if (invoices.length === 0 && daily.size === 0) return { models: [], skipped };
  const first = kept[0] as { payment: ReportedPayment };
  const model = emptyModel(header(input, 'SE', first.payment.document, rules), rules);
  model.paymentInvoices = invoices;
  model.dailyPayments = [...daily.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, day]) => ({
      date,
      subtotals: [...day.entries()]
        .sort(([a], [b]) => Number(a.split('|')[0]) - Number(b.split('|')[0]))
        .map(([key, acc]) => ({ percent: key.split('|')[0] as string, currency: acc.currency, amount: rules.amount(fromCents(acc.units), 'TT-99') })),
    }));
  return { models: [model], skipped };
}

/** The models of the files of a period, and the documents left out of them. */
export function buildReports(input: ReportInput): Built {
  if (input.data !== 'transactions' && input.data !== 'payments') {
    throw new EreportingError(`A report carries transactions or payments, not ${String(input.data)}.`);
  }
  return input.data === 'transactions' ? buildTransactions(input) : buildPayments(input);
}

