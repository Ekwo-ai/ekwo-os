/**
 * A sales invoice or credit note as PINT AE, the billing specification of the
 * United Arab Emirates: the Peppol International model (PINT) in UBL 2.1.
 *
 * Give it a posted document as the books hold it — the header, the lines and
 * the VAT breakdown — and it writes the file, a name for it, and every
 * published rule the file breaks. How the books become the model and the order
 * of the elements of the schema are `@ekwo-ai/invoice-formats/peppol-ubl`'s;
 * what PINT AE adds is here.
 *
 * The figures are the books' figures. What the format asks for and the books
 * do not hold is worked out from them and from nothing else: the tax of a
 * line, and the amounts in dirhams of a document in another currency. Sending
 * the file takes an accredited service provider, and this package is none.
 * Sources are in the README. It reads no database and knows no accounting.
 */

import {
  type Decimal,
  type DocumentModel,
  type LineModel,
  type PartyModel,
  PeppolUblError,
  type Specification,
  ZERO,
  add,
  buildModel,
  filenameOf,
  multiply,
  parseDecimal,
  writeUbl,
} from '../../peppol-ubl/src/index.js';
import { emirateOf } from './codes.js';
import { checkPintAe } from './rules.js';
import type { PintAe, PintAeInput, PintAeLineRow, PintAeOptions, Registration } from './types.js';

export { PeppolUblError as PintAeError } from '../../peppol-ubl/src/index.js';
export { CREDIT_REASONS, REGISTRATION_TYPES, REVERSE_CHARGE_GOODS } from './codes.js';
export type * from './types.js';

/** IBT-024: what the file claims to conform to. */
export const CUSTOMIZATION_ID = 'urn:peppol:pint:billing-1@ae-1';
/** IBT-023. */
export const PROFILE_ID = 'urn:peppol:bis:billing';

/** The dirham: the currency every tax amount is stated in, whatever the document is in. */
const DIRHAM = 'AED';
/** The electronic address of the buyer of an export who is on no network. */
const EXPORT_ENDPOINT = { scheme: '0235', id: '9900000099' };

const SPECIFICATION: Specification = { customizationId: CUSTOMIZATION_ID, profileId: PROFILE_ID, completePrice: true };

const text = (value: string | null | undefined): string | null => {
  const trimmed = (value ?? '').trim();
  return trimmed === '' ? null : trimmed;
};

const isProduct = (line: PintAeLineRow): boolean => (line.line_type ?? 'product') === 'product';

/** `a ÷ b` to `places` decimals, half away from zero, in exact arithmetic. */
function divide(a: Decimal, b: Decimal, places: number): Decimal {
  const numerator = a.units * 10n ** BigInt(b.scale + places);
  const denominator = b.units * 10n ** BigInt(a.scale);
  const negative = numerator < 0n;
  const units = (2n * (negative ? -numerator : numerator) + denominator) / (2n * denominator);
  return { units: negative ? -units : units, scale: places };
}

const ONE: Decimal = { units: 1n, scale: 0 };

/**
 * The categories of the format are a list of its own, in which an export is a
 * zero-rated supply (`Z`) and the transaction says that it is one.
 */
const zeroRated = <T extends { vat_category?: string | null }>(row: T): T =>
  text(row.vat_category)?.toUpperCase() === 'G' ? { ...row, vat_category: 'Z' } : row;

/** A line that is exempt or outside the scope of VAT, and the group it falls in, carry no rate at all. */
const rateless = <T extends { category: string | null; rate: Decimal | null }>(each: T): T =>
  each.category === 'E' || each.category === 'O' ? { ...each, rate: null } : each;

function partyOf(party: PartyModel, vatNumber: string | null | undefined, registration: Registration | null | undefined): PartyModel {
  const address = party.address;
  const national = address?.country === 'AE';
  // The TRN is fifteen digits: the country prefix the VAT identifier of the
  // European standard starts with is not part of it.
  const written = text(vatNumber)?.replace(/[\s.-]/g, '').toUpperCase() ?? null;
  const vatId = national ? (written?.replace(/^AE(?=\d)/, '') ?? null) : written;
  const typed = registration ?? null;
  const issuer = text(typed?.issuer);
  // A number from a register abroad is none of the types the format knows, and
  // it wants a type wherever a number is addressed by a tax number.
  const untyped = national || party.endpoint?.scheme !== '0235' ? party.legalId : null;
  return {
    ...party,
    vatId,
    legalId: typed === null ? untyped : typed.id,
    legalIdScheme: null,
    ...(typed === null ? {} : { legalIdAgency: { id: typed.type, name: issuer } }),
    address: address === null || address.region === null || !national ? address : { ...address, region: emirateOf(address.region) },
  };
}

/** What the format asks of a line beyond the standard. `rate` is that of the document's currency, for one dirham. */
function lineOf(line: LineModel, row: PintAeLineRow, rate: Decimal | null): LineModel {
  const hsCode = text(row.hs_code);
  const serviceCode = text(row.service_accounting_code);
  const goods = text(row.reverse_charge_goods);
  const gtin = text(row.gtin);
  const out: LineModel = {
    ...rateless(line),
    // IBT-154 is mandatory beside the name, and the books may hold one text for both.
    description: line.description ?? line.name,
    exemptionCode: line.category === 'E' ? text(row.tax_exemption_code) : null,
  };
  if (gtin !== null) out.standardItemId = { scheme: '0160', id: gtin };
  if (serviceCode !== null) out.additionalItemId = { scheme: 'SAC', id: serviceCode };
  if (hsCode !== null || serviceCode !== null || goods !== null) {
    out.commodity = {
      natureCode: goods,
      commodityCode: hsCode !== null && serviceCode !== null ? 'B' : hsCode !== null ? 'G' : serviceCode !== null ? 'S' : null,
      itemClassification: hsCode === null ? null : { listId: 'HS', code: hsCode },
    };
  }
  if (rate !== null) {
    // BTAE-08 and BTAE-10: the tax of the line and the line with it, in dirhams.
    const charged = line.category === 'S' && line.rate !== null ? multiply(line.netAmount, line.rate) : ZERO;
    const tax = divide({ units: charged.units, scale: charged.scale + 2 }, rate, 2);
    out.priceExtension = {
      currency: DIRHAM,
      amount: add(divide(line.netAmount, rate, 2), tax),
      tax: line.category === 'E' ? null : tax,
    };
  }
  return out;
}

/** The model of the standard, with what PINT AE asks beyond it. */
function buildPintAeModel(input: PintAeInput, options: PintAeOptions): DocumentModel {
  const { header } = input;
  const products = input.lines.filter(isProduct);
  const base = buildModel({ header, lines: products.map(zeroRated), taxes: input.taxes.map(zeroRated) }, options);
  const accounting = options.accounting ?? null;

  // Units of the document's currency for one dirham, where the books say it.
  let rate: Decimal | null = null;
  if (base.currency === DIRHAM) rate = ONE;
  else if (accounting !== null && accounting.currency.toUpperCase() === DIRHAM) {
    rate = parseDecimal(accounting.rate);
    if (rate === null || rate.units <= 0n) throw new PeppolUblError(`the exchange rate is not a positive decimal: ${String(accounting.rate)}`);
  }

  // BTAE-02, position 8: a supply the books zero-rate as an export, to somebody abroad.
  const destination = base.delivery?.address?.country ?? base.buyer.address?.country ?? null;
  const exported =
    products.some((line) => text(line.vat_category)?.toUpperCase() === 'G') && destination !== null && destination !== base.seller.address?.country;

  const seller = partyOf(base.seller, header.seller_vat_number, options.sellerRegistration);
  const buyer = partyOf(
    { ...base.buyer, endpoint: base.buyer.endpoint ?? (exported ? EXPORT_ENDPOINT : null) },
    header.buyer_vat_number,
    options.buyerRegistration,
  );

  // Where the goods went: the delivery address of the document, else — for an
  // export, which has to say it — the address of the buyer. The books hold no
  // subdivision of a delivery address; it is the buyer's where the city is.
  const home = buyer.address;
  let delivery = base.delivery;
  if (delivery?.address != null) {
    const { address } = delivery;
    const same = home !== null && address.country === home.country && address.city?.toLowerCase() === home.city?.toLowerCase();
    delivery = { ...delivery, address: { ...address, region: same ? home.region : null } };
  } else if (exported && home !== null) {
    const { line1, city, postalCode, region, country } = home;
    delivery = { date: delivery?.date ?? null, address: { line1, city, postalCode, region, country } };
  }

  const invoice = base.kind === 'Invoice';
  // 480 and 81 are the invoice and the credit note that carry no tax at all.
  const untaxed = base.lines.every((line) => line.category === 'E' || line.category === 'O');
  const reasons = invoice
    ? []
    : [...new Set([...(options.creditReasons ?? []), ...products.map((line) => line.credit_reason)].map(text).filter((each) => each !== null))];

  const model: DocumentModel = {
    ...base,
    typeCode: untaxed ? (invoice ? '480' : '81') : base.typeCode,
    profileExecutionId: exported ? '00000001' : '00000000',
    // IBT-007 is optional, never on a credit note, and otherwise only before the date of the invoice.
    taxPointDate: invoice && base.taxPointDate !== null && base.taxPointDate < base.issueDate ? base.taxPointDate : null,
    creditReasons: reasons,
    // A volume discount credits no invoice in particular, and the format refuses one beside it.
    preceding: reasons.length > 0 && reasons.every((each) => each === 'VD') ? null : base.preceding,
    seller,
    buyer,
    delivery,
    subtotals: base.subtotals.map(rateless),
    lines: base.lines.map((line, i) => lineOf(line, products[i] as PintAeLineRow, rate)),
  };
  const uuid = text(header.document_id);
  if (uuid !== null) model.uuid = uuid;
  if (rate !== null && accounting !== null && base.currency !== DIRHAM) {
    const taxTotal = parseDecimal(accounting.taxTotal);
    if (taxTotal === null) throw new PeppolUblError(`the tax in ${DIRHAM} is not an amount: ${String(accounting.taxTotal)}`);
    model.taxCurrency = { currency: DIRHAM, taxTotal, rate: divide(ONE, rate, 6) };
    // BTAE-20, the total with VAT in dirhams, is a supporting document of its own type.
    const total = divide(base.taxInclusive, rate, 2);
    model.additionalDocuments = [
      { id: DIRHAM, uuid: null, typeCode: 'aedtotal-incl-vat', description: `${DIRHAM} ${plain(total)}` },
    ];
  }
  return model;
}

/** Two decimals, as an amount is written. */
function plain(value: Decimal): string {
  const digits = String(value.units < 0n ? -value.units : value.units).padStart(3, '0');
  return `${value.units < 0n ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/**
 * Writes the document.
 *
 * Throws a `PintAeError` for what would make the file absurd: a document that
 * is not a sale, that was never numbered, that has no currency or no line, an
 * amount or a date that is not one. Everything else comes back as a violation,
 * beside a file that says what it was given.
 */
export function generatePintAe(input: PintAeInput, options: PintAeOptions = {}): PintAe {
  const model = buildPintAeModel(input, options);
  return {
    file: writeUbl(model, SPECIFICATION),
    filename: filenameOf(model.number, model.kind),
    violations: checkPintAe(model),
  };
}
