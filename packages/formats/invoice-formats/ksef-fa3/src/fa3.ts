/**
 * The FA(3) file of one posted invoice or correction, and the rules of the
 * structure it breaks.
 *
 * The file follows the schema of the pattern 2025/06/25/13775 (FA (3),
 * schema version 1-0E) published in the Central Repository of Electronic
 * Document Patterns, and the annotations that schema carries for each
 * element, which cite the articles of the VAT act they implement. What the
 * schema checks — an element out of order, a pattern — is reported here
 * before the file is sent, under the name of the element; so is what the
 * annotations require and the schema cannot express, such as the provision
 * an exempt supply is exempt under.
 *
 * The figures are the books' figures. Nothing is recomputed: a price, a total,
 * a base and a tax are written as they were posted, and where they do not
 * agree, the element is named. A correction is written by the difference
 * method: every amount of a credit note is written with the sign of a
 * reduction.
 */

import { CATEGORY_CODES, GROUPS, KODY_KRAJOW_UE, PAYMENT_MEANS, STAWKA_PODATKU, TREATMENT_CODES } from './codes.js';
import { type Decimal, equal, formatDecimal, isZero, parseDecimal, significantScale, sum } from './decimal.js';
import type { KsefFa3Input, Row, Violation, WrittenFa3 } from './types.js';
import { type Element, type Node, el, leaf, optional, serialise } from './xml.js';

/** What makes the file absurd rather than wrong: thrown, never reported. */
export class KsefFa3Error extends Error {
  override name = 'KsefFa3Error';
}

/** The namespace of the structure, which is the address of its pattern. */
export const NAMESPACE = 'http://crd.gov.pl/wzor/2025/06/25/13775/';

/**
 * The country whose tax identifier, the NIP, the structure names a party by.
 * A party identified anywhere else is named by its VAT number of another
 * Member State or by another identifier.
 */
const NIP_COUNTRY = 'PL';

/** etd:TNrNIP. */
const NIP_PATTERN = /^[1-9]((\d[1-9])|([1-9]\d))\d{7}$/;
/** TNrVatUE. */
const VAT_UE_PATTERN = /^(\d|[A-Z]|\+|\*){1,12}$/;
/** TNumerKSeF, the identifier the national system gives an invoice. */
const SYSTEM_NUMBER_PATTERN =
  /^([1-9]((\d[1-9])|([1-9]\d))\d{7}|M\d{9}|[A-Z]{3}\d{7})-(20[2-9][0-9]|2[1-9][0-9]{2}|[3-9][0-9]{3})(0[1-9]|1[0-2])(0[1-9]|[1-2][0-9]|3[0-1])-([0-9A-F]{6})-?([0-9A-F]{6})-([0-9A-F]{2})$/;
/** DataWytworzeniaFa: a moment from 1 September 2025, with its offset. */
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

const text = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const out = String(value).trim();
  return out === '' ? null : out;
};

const negate = (value: Decimal): Decimal => ({ units: -value.units, scale: value.scale });

/**
 * The weights of the check digit of a NIP: the sum of the first nine digits
 * by these weights, modulo 11, is the tenth digit, and a remainder of 10
 * is no NIP.
 */
const NIP_WEIGHTS = [6, 5, 7, 2, 3, 4, 5, 6, 7];

function nipChecks(nip: string): boolean {
  if (!NIP_PATTERN.test(nip)) return false;
  const total = NIP_WEIGHTS.reduce((acc, weight, index) => acc + weight * Number(nip[index]), 0) % 11;
  return total !== 10 && total === Number(nip[9]);
}

/** Collects violations while the file is written. */
class Checks {
  readonly violations: Violation[] = [];

  add(code: string, message: string, line?: string): void {
    this.violations.push(line === undefined ? { code, message } : { code, message, line });
  }

  /** A text of the schema: at most `max` characters. Written as given; what the schema refuses is named. */
  text(value: string | null, code: string, max: number, line?: string): string | null {
    if (value !== null && value.length > max) this.add(code, `${code} is ${value.length} characters long, and the schema accepts ${max}.`, line);
    return value;
  }

  /** A decimal of the schema, at most `places` decimals. */
  decimal(value: unknown, code: string, places: number, line?: string): Decimal | null {
    const parsed = parseDecimal(text(value));
    if (parsed === null) {
      this.add(code, `${code} is not an amount in the books: ${String(value)}.`, line);
      return null;
    }
    if (significantScale(parsed) > places) this.add(code, `${code} has more than ${places} decimals: ${String(value)}.`, line);
    return parsed;
  }
}

/** An amount of TKwotowy, with the sign of the document. */
const amount = (value: Decimal, sign: 1 | -1): string => formatDecimal(sign === 1 ? value : negate(value), 2);

/** A tax identifier as the books keep it: its country prefix, if any, and its code. */
function taxIdentifier(value: string | null, country: string | null): { country: string | null; code: string } | null {
  if (value === null) return null;
  const compact = value.replace(/[\s.-]/g, '').toUpperCase();
  const prefixed = /^([A-Z]{2})(.+)$/.exec(compact);
  if (prefixed !== null) return { country: prefixed[1] as string, code: prefixed[2] as string };
  return { country, code: compact };
}

/** TAdres: the country, and two lines of address — the street, then the postal code and the city. */
function address(header: Row, side: 'seller' | 'buyer'): { country: string | null; line1: string | null; line2: string | null } {
  const line1 = text(header[`${side}_address_line1`]);
  const extra = text(header[`${side}_address_line2`]);
  const postal = text(header[`${side}_postal_code`]);
  const city = text(header[`${side}_city`]);
  const town = [postal, city].filter((each): each is string => each !== null).join(' ');
  return {
    country: text(header[`${side}_country`])?.toUpperCase() ?? null,
    line1: line1 === null ? extra : extra === null ? line1 : `${line1}, ${extra}`,
    line2: town === '' ? null : town,
  };
}

function addressNode(name: string, value: ReturnType<typeof address>, checks: Checks): Element {
  return el(name, [
    leaf('KodKraju', value.country),
    leaf('AdresL1', checks.text(value.line1, 'AdresL1', 512)),
    optional('AdresL2', checks.text(value.line2, 'AdresL2', 512)),
  ]);
}

/** The rate code of P_12 of one tax row, or the reason it has none. */
function rateCode(tax: Row): { code: string } | { reason: string } {
  const treatment = text(tax['tax_treatment']);
  const category = text(tax['vat_category'])?.toUpperCase() ?? null;
  const rate = parseDecimal(text(tax['tax_rate']));
  if (treatment === 'domestic' || (treatment === null && category === 'S')) {
    if (rate === null) return { reason: 'the tax carries no rate' };
    if (isZero(rate)) return { code: '0 KR' };
    const written = formatDecimal(rate);
    return STAWKA_PODATKU[written] === undefined || written.startsWith('0')
      ? { reason: `${written} % is not a rate of the structure (TStawkaPodatku)` }
      : { code: written };
  }
  if (treatment !== null) {
    const code = TREATMENT_CODES[treatment];
    return code === undefined ? { reason: `the treatment ${treatment} has no rate code in the structure` } : { code };
  }
  const code = category === null ? undefined : CATEGORY_CODES[category];
  if (code !== undefined) return { code };
  return {
    reason:
      category === 'K'
        ? 'an intra-Community supply of the European Union is goods (0 WDT) or services (np II), and the row says neither: its treatment is needed'
        : `the tax has neither a treatment nor a category the structure reads (${category ?? 'none'})`,
  };
}

interface TaxModel {
  row: Row;
  code: string | null;
  base: Decimal | null;
  charged: Decimal | null;
}

export function writeFa3(input: KsefFa3Input): WrittenFa3 {
  const { header } = input;
  const checks = new Checks();

  const docType = text(header['doc_type']);
  if (docType !== 'sale_invoice' && docType !== 'sale_credit_note') {
    throw new KsefFa3Error(`a ${docType ?? 'document'} is not a sale invoice or a sale credit note`);
  }
  const correction = docType === 'sale_credit_note';
  const sign: 1 | -1 = correction ? -1 : 1;
  const number = text(header['number']);
  if (number === null) throw new KsefFa3Error('a document without a number was never issued');
  const issueDate = text(header['document_date']);
  if (issueDate === null) throw new KsefFa3Error('the document has no date');
  const currency = text(header['currency_code'])?.toUpperCase() ?? null;
  if (currency === null) throw new KsefFa3Error('the document has no currency');

  // ---- the header ----------------------------------------------------------
  const generatedAt = text(input.generatedAt);
  if (generatedAt === null || !MOMENT.test(generatedAt) || generatedAt < '2025-09-01') {
    checks.add('DataWytworzeniaFa', `DataWytworzeniaFa is a moment from 1 September 2025 with its offset, and it is ${generatedAt ?? 'missing'}.`);
  }

  // ---- the seller, Podmiot1 ------------------------------------------------
  const sellerAddress = address(header, 'seller');
  const sellerId = taxIdentifier(text(header['seller_vat_number']), sellerAddress.country);
  const sellerNip = sellerId === null || (sellerId.country !== null && sellerId.country !== NIP_COUNTRY) ? null : sellerId.code;
  if (sellerNip === null) {
    checks.add('NIP', 'Podmiot1 NIP is mandatory: the company issues under its NIP, and the books hold none for it.');
  } else if (!nipChecks(sellerNip)) {
    checks.add('NIP', `The NIP of the company is ten digits whose last is their check digit, and the books hold ${sellerNip}.`);
  }
  const sellerName = text(header['seller_legal_name']) ?? text(header['seller_name']);
  if (sellerName === null) checks.add('Nazwa', 'Podmiot1 Nazwa is mandatory, and the company has no name in the books.');
  if (sellerAddress.country === null) checks.add('KodKraju', 'Podmiot1 Adres/KodKraju is mandatory, and the books hold no country for the company.');
  if (sellerAddress.line1 === null) checks.add('AdresL1', 'Podmiot1 Adres/AdresL1 is mandatory, and the books hold no address for the company.');
  const sellerEmail = text(header['seller_email']);
  const sellerPhone = text(header['seller_phone']);

  // ---- the buyer, Podmiot2 -------------------------------------------------
  const buyerAddress = address(header, 'buyer');
  const buyerId = taxIdentifier(text(header['buyer_vat_number']), buyerAddress.country);
  const buyerName = text(header['buyer_name']);
  let buyerIdentification: Node[];
  let buyerInUnion = false;
  if (buyerId === null) {
    buyerIdentification = [leaf('BrakID', '1')];
  } else if ((buyerId.country ?? NIP_COUNTRY) === NIP_COUNTRY) {
    if (!nipChecks(buyerId.code)) checks.add('NIP', `Podmiot2 NIP is ten digits whose last is their check digit, and the books hold ${buyerId.code}.`);
    buyerIdentification = [leaf('NIP', buyerId.code)];
  } else if (KODY_KRAJOW_UE.includes(buyerId.country as string)) {
    buyerInUnion = true;
    if (!VAT_UE_PATTERN.test(buyerId.code)) {
      checks.add('NrVatUE', `Podmiot2 NrVatUE is at most twelve digits, capital letters, + and *, and the books hold ${buyerId.code}.`);
    }
    buyerIdentification = [leaf('KodUE', buyerId.country), leaf('NrVatUE', buyerId.code)];
  } else {
    buyerIdentification = [optional('KodKraju', buyerId.country), leaf('NrID', checks.text(buyerId.code, 'NrID', 50))];
  }
  if (buyerName === null) checks.add('Nazwa', 'Podmiot2 Nazwa is mandatory on an invoice, and the customer has no name in the books.');
  const buyerAddressNode =
    buyerAddress.country === null || buyerAddress.line1 === null ? null : addressNode('Adres', buyerAddress, checks);
  const flag = (value: boolean | undefined): string => (value === true ? '1' : '2');

  // ---- the taxes, one P_13 group each --------------------------------------
  const taxes: TaxModel[] = input.taxes.map((row) => {
    const found = rateCode(row);
    const what = text(row['tax_code']) ?? 'a tax';
    if ('reason' in found) checks.add('P_12', `${what} has no rate code for P_12: ${found.reason}.`);
    return {
      row,
      code: 'code' in found ? found.code : null,
      base: checks.decimal(row['base_amount'], 'P_13', 2),
      charged: checks.decimal(row['tax_charged'] ?? '0', 'P_14', 2),
    };
  });
  const codeByTax = new Map<string, string | null>();
  for (const tax of taxes) {
    const id = text(tax.row['tax_id']);
    if (id !== null) codeByTax.set(id, tax.code);
  }
  for (const tax of taxes) {
    if (tax.code !== null && !GROUPS.some((group) => group.codes.includes(tax.code as string))) {
      checks.add('P_13', `${text(tax.row['tax_code']) ?? 'A tax'} at the rate code ${tax.code} falls into no group of totals this package writes.`);
    }
  }
  const totals: Node[] = [];
  const written: Decimal[] = [];
  for (const group of GROUPS) {
    const members = taxes.filter((tax) => tax.code !== null && group.codes.includes(tax.code));
    if (members.length === 0) continue;
    const base = sum(members.map((tax) => tax.base).filter((each): each is Decimal => each !== null));
    written.push(base);
    totals.push(leaf(`P_13_${group.group}`, amount(base, sign)));
    if (!group.charged) continue;
    const charged = sum(members.map((tax) => tax.charged).filter((each): each is Decimal => each !== null));
    written.push(charged);
    totals.push(leaf(`P_14_${group.group}`, amount(charged, sign)));
    if (input.accounting) {
      const local = members.map((tax) => parseDecimal(input.accounting?.taxes[text(tax.row['tax_code']) ?? ''] ?? null));
      if (local.some((each) => each === null)) {
        checks.add(`P_14_${group.group}W`, `The invoice is in ${currency}, and the books hold no tax of this group in ${input.accounting.currency}.`);
      } else {
        totals.push(leaf(`P_14_${group.group}W`, amount(sum(local as Decimal[]), sign)));
      }
    }
  }
  const total = checks.decimal(header['amount_total'], 'P_15', 2);
  // A tax outside every group is reported already; the total is compared only when every tax is in one.
  const grouped = taxes.every((tax) => tax.code !== null && GROUPS.some((group) => group.codes.includes(tax.code as string)));
  if (total !== null && grouped && !equal(total, sum(written))) {
    checks.add('P_15', `P_15 is ${formatDecimal(total, 2)}, and the bases and taxes of the groups add up to ${formatDecimal(sum(written), 2)}.`);
  }

  // ---- the lines -----------------------------------------------------------
  const lineNodes: Node[] = [];
  const codes = new Set<string>();
  let n = 0;
  for (const row of input.lines) {
    const type = text(row['line_type']);
    if (type !== null && type !== 'product') continue;
    n += 1;
    const id = String(n);
    const name = text(row['item_name']);
    const description = text(row['item_description']);
    const label = name === null ? description : description === null ? name : `${name} - ${description}`;
    if (label === null) checks.add('P_7', 'P_7 is mandatory, and the line has no name in the books.', id);
    const quantity = row['quantity'] === null || row['quantity'] === undefined ? null : checks.decimal(row['quantity'], 'P_8B', 6, id);
    const includesTax = row['unit_price_includes_tax'] === true;
    if (includesTax) {
      checks.add('P_9A', 'The price of this line was keyed with its tax in it, and P_9A is the price net of VAT, which the books do not hold for it.', id);
    }
    const price = includesTax || row['unit_price'] === null || row['unit_price'] === undefined ? null : checks.decimal(row['unit_price'], 'P_9A', 8, id);
    const net = checks.decimal(row['amount_untaxed'], 'P_11', 2, id);
    const code = codeByTax.get(text(row['tax_id']) ?? '') ?? null;
    if (code === null && !codeByTax.has(text(row['tax_id']) ?? '')) checks.add('P_12', 'The line names no tax of the document.', id);
    if (code !== null) codes.add(code);
    lineNodes.push(
      el('FaWiersz', [
        leaf('NrWierszaFa', id),
        leaf('P_7', checks.text(label, 'P_7', 512, id)),
        optional('Indeks', checks.text(text(row['seller_item_identifier']), 'Indeks', 50, id)),
        optional('P_8A', checks.text(text(row['unit_code']), 'P_8A', 256, id)),
        quantity === null ? null : leaf('P_8B', formatDecimal(sign === 1 ? quantity : negate(quantity))),
        price === null ? null : leaf('P_9A', formatDecimal(price, 2)),
        net === null ? null : leaf('P_11', amount(net, sign)),
        optional('P_12', code),
      ]),
    );
  }
  if (n === 0) throw new KsefFa3Error('the document has no line to invoice');

  // ---- annotations ---------------------------------------------------------
  const allCodes = new Set([...codes, ...taxes.map((tax) => tax.code).filter((each): each is string => each !== null)]);
  const reverseCharged = allCodes.has('oo') || allCodes.has('np II');
  if ((allCodes.has('0 WDT') || allCodes.has('np II')) && !buyerInUnion) {
    checks.add('NrVatUE', 'An intra-Community supply names the VAT number of the customer in another Member State (KodUE and NrVatUE), and the books hold none.');
  }
  const exempt = taxes.filter((tax) => tax.code === 'zw');
  const reasons = [...new Set(exempt.map((tax) => text(tax.row['exemption_reason'])).filter((each): each is string => each !== null))];
  if (exempt.length > 0 && reasons.length === 0) {
    checks.add('P_19A', 'An exempt supply names the provision it is exempt under (P_19A), and the books give its tax no reason.');
  }
  const zwolnienie =
    exempt.length === 0
      ? el('Zwolnienie', leaf('P_19N', '1'))
      : el('Zwolnienie', [leaf('P_19', '1'), leaf('P_19A', checks.text(reasons.length === 0 ? null : reasons.join('; '), 'P_19A', 256))]);
  const adnotacje = el('Adnotacje', [
    leaf('P_16', flag(input.flags?.cashAccounting)),
    leaf('P_17', '2'),
    leaf('P_18', reverseCharged ? '1' : '2'),
    leaf('P_18A', flag(input.flags?.splitPayment)),
    zwolnienie,
    el('NoweSrodkiTransportu', leaf('P_22N', '1')),
    leaf('P_23', '2'),
    el('PMarzy', leaf('P_PMarzyN', '1')),
  ]);

  // ---- a correction --------------------------------------------------------
  let correctionNodes: Node[] = [];
  if (correction) {
    const preceding = input.preceding ?? null;
    if (preceding === null) {
      checks.add('DaneFaKorygowanej', 'A correction names the invoice it corrects, and the books link this credit note to none.');
    }
    const identifier = text(preceding?.identifier);
    if (identifier !== null && !SYSTEM_NUMBER_PATTERN.test(identifier)) {
      checks.add('NrKSeFFaKorygowanej', `The identifier of the corrected invoice is not one the national system gives (TNumerKSeF): ${identifier}.`);
    }
    correctionNodes = [
      optional('PrzyczynaKorekty', checks.text(text(header['note']), 'PrzyczynaKorekty', 256)),
      el('DaneFaKorygowanej', [
        leaf('DataWystFaKorygowanej', text(preceding?.issueDate)),
        leaf('NrFaKorygowanej', text(preceding?.number)),
        ...(identifier !== null && SYSTEM_NUMBER_PATTERN.test(identifier)
          ? [leaf('NrKSeF', '1'), leaf('NrKSeFFaKorygowanej', identifier)]
          : [leaf('NrKSeFN', '1')]),
      ]),
    ];
  }

  // ---- payment -------------------------------------------------------------
  const due = correction ? null : text(header['due_date']);
  const mode = correction ? undefined : PAYMENT_MEANS[text(header['payment_means_code']) ?? ''];
  const iban = correction ? null : text(header['payee_iban'])?.replace(/\s/g, '') ?? null;
  if (iban !== null && (iban.length < 10 || iban.length > 34)) checks.add('NrRB', `NrRB is 10 to 34 characters, and the account is ${iban}.`);
  const payment: Node =
    due === null && mode === undefined && iban === null
      ? null
      : el('Platnosc', [
          due === null ? null : el('TerminPlatnosci', leaf('Termin', due)),
          optional('FormaPlatnosci', mode),
          iban === null ? null : el('RachunekBankowy', [leaf('NrRB', iban), optional('SWIFT', text(header['payee_bic']))]),
        ]);

  // ---- the file ------------------------------------------------------------
  const delivery = text(header['delivery_date']);
  if (!/[0-9]/.test(number)) checks.add('P_2', `The number ${number} (P_2) contains no digit to tell it in its series.`);
  const root = el(
    'Faktura',
    [
      el('Naglowek', [
        { name: 'KodFormularza', attributes: { kodSystemowy: 'FA (3)', wersjaSchemy: '1-0E' }, children: null, text: 'FA' },
        leaf('WariantFormularza', '3'),
        leaf('DataWytworzeniaFa', generatedAt),
        optional('SystemInfo', checks.text(text(input.systemInfo), 'SystemInfo', 256)),
      ]),
      el('Podmiot1', [
        el('DaneIdentyfikacyjne', [leaf('NIP', sellerNip), leaf('Nazwa', checks.text(sellerName, 'Nazwa', 512))]),
        addressNode('Adres', sellerAddress, checks),
        sellerEmail === null && sellerPhone === null
          ? null
          : el('DaneKontaktowe', [optional('Email', sellerEmail), optional('Telefon', checks.text(sellerPhone, 'Telefon', 16))]),
      ]),
      el('Podmiot2', [
        el('DaneIdentyfikacyjne', [...buyerIdentification, optional('Nazwa', checks.text(buyerName, 'Nazwa', 512))]),
        buyerAddressNode,
        leaf('JST', flag(input.flags?.localGovernmentUnit)),
        leaf('GV', flag(input.flags?.vatGroupMember)),
      ]),
      el('Fa', [
        leaf('KodWaluty', currency),
        leaf('P_1', issueDate),
        leaf('P_2', checks.text(number, 'P_2', 256)),
        delivery === null || delivery === issueDate ? null : leaf('P_6', delivery),
        ...totals,
        leaf('P_15', total === null ? null : amount(total, sign)),
        adnotacje,
        leaf('RodzajFaktury', correction ? 'KOR' : 'VAT'),
        ...correctionNodes,
        ...lineNodes,
        payment,
      ]),
    ],
    { xmlns: NAMESPACE },
  );

  return {
    content: `<?xml version="1.0" encoding="UTF-8"?>\n${serialise(root)}`,
    filename: `${number.replace(/[^A-Za-z0-9._-]+/g, '_')}.xml`,
    mediaType: 'application/xml',
    rodzajFaktury: correction ? 'KOR' : 'VAT',
    violations: checks.violations,
  };
}

