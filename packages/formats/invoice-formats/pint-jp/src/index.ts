/**
 * A sales invoice or credit note as JP PINT, the billing specification of
 * Japan on the Peppol network: the Peppol International model (PINT) in UBL
 * 2.1, which carries what a qualified invoice (適格請求書) states.
 *
 * Give it a posted document as the books hold it — the header, the lines and
 * the tax breakdown — and it writes the file, a name for it, and every
 * published rule the file breaks. How the books become the model and the order
 * of the elements of the schema are `@ekwo-ai/invoice-formats/peppol-ubl`'s;
 * what JP PINT adds is here.
 *
 * The figures are the books' figures: nothing is worked out and nothing is
 * rounded. Sources are in the README. It reads no database, sends nothing and
 * knows no accounting.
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
  compare,
  filenameOf,
  parseDecimal,
  sum,
  writeUbl,
} from '../../peppol-ubl/src/index.js';
import { checkPintJp } from './rules.js';
import type { PintJp, PintJpInput, PintJpOptions, PintJpTaxRow } from './types.js';

export { PeppolUblError as PintJpError } from '../../peppol-ubl/src/index.js';
export type * from './types.js';

/** IBT-024: what the file claims to conform to. */
export const CUSTOMIZATION_ID = 'urn:peppol:pint:billing-1@jp-1';
/** IBT-023. */
export const PROFILE_ID = 'urn:peppol:bis:billing';

/** The currency the tax of a qualified invoice is stated in, and which has no decimal part. */
const YEN = 'JPY';

const SPECIFICATION: Specification = { customizationId: CUSTOMIZATION_ID, profileId: PROFILE_ID, wholeCurrencies: [YEN] };

const text = (value: string | null | undefined): string | null => {
  const trimmed = (value ?? '').trim();
  return trimmed === '' ? null : trimmed;
};

/** The first day two rates were charged, and the standard one since. */
const TWO_RATES = '2019-10-01';
const STANDARD: Decimal = { units: 10n, scale: 0 };

/** The books hold one letter for a taxed supply; the format has another, AA, for a rate below the standard one. */
const lowerRate = (day: string) => <T extends { category: string | null; rate: Decimal | null }>(each: T): T =>
  day >= TWO_RATES && each.category === 'S' && each.rate !== null && compare(each.rate, ZERO) > 0 && compare(each.rate, STANDARD) < 0
    ? { ...each, category: 'AA' }
    : each;

/** A number as its register writes it: no space, dot or dash, and not the country before it. */
const compact = (value: string | null | undefined): string | null =>
  text(text(value)?.replace(/[\s.-]/g, '').toUpperCase().replace(/^JP(?=T?\d)/, ''));

function partyOf(party: PartyModel, taxNumber: string | null | undefined): PartyModel {
  // A document outside the scope of the tax names both parties all the same.
  if (party.address?.country !== 'JP') return { ...party, vatId: text(taxNumber)?.replace(/[\s.]/g, '').toUpperCase() ?? null };
  const registration = compact(party.legalId);
  // The corporate number (法人番号), thirteen digits. A sole trader has none.
  const corporate = registration !== null && /^\d{13}$/.test(registration);
  return { ...party, vatId: compact(taxNumber), legalId: corporate ? registration : party.legalId, legalIdScheme: corporate ? '0188' : null };
}

const negated = (value: Decimal): Decimal => ({ units: -value.units, scale: value.scale });

/** The tax of each group in the currency of the books, from what was posted under each code. */
function accountingOf(model: DocumentModel, rows: readonly PintJpTaxRow[], options: PintJpOptions): DocumentModel['taxCurrency'] {
  const accounting = options.accounting ?? null;
  if (accounting === null || model.currency === YEN || accounting.currency.toUpperCase() !== YEN) return undefined;
  const posted = (row: PintJpTaxRow): Decimal => {
    const given = accounting.taxes[row.tax_code ?? ''] ?? '0';
    const amount = parseDecimal(given);
    if (amount === null) throw new PeppolUblError(`the tax in ${YEN} is not an amount: ${String(given)}`);
    return amount;
  };
  const relevant = lowerRate(model.issueDate);
  const subtotals = model.subtotals.map(({ category, rate }) => ({
    category,
    rate,
    tax: rows
      .map((row) => ({ ...relevant({ category: text(row.vat_category)?.toUpperCase() ?? null, rate: parseDecimal(row.tax_rate) }), row }))
      .filter((each) => each.category === category && (each.rate === null || rate === null ? each.rate === rate : compare(each.rate, rate) === 0))
      .reduce((total, each) => add(total, posted(each.row)), ZERO),
  }));
  return { currency: YEN, taxTotal: sum(subtotals.map((each) => each.tax)), rate: null, subtotals };
}

/** What a credit note is here: an invoice whose quantities and amounts are the other way round, at the same prices. */
function reversed(model: DocumentModel): DocumentModel {
  const line = (each: LineModel): LineModel => ({
    ...each,
    quantity: each.quantity === null ? null : negated(each.quantity),
    netAmount: negated(each.netAmount),
  });
  const { taxCurrency } = model;
  return {
    ...model,
    kind: 'Invoice',
    typeCode: '380',
    taxTotal: negated(model.taxTotal),
    subtotals: model.subtotals.map((each) => ({ ...each, base: negated(each.base), tax: negated(each.tax) })),
    lineTotal: negated(model.lineTotal),
    taxExclusive: negated(model.taxExclusive),
    taxInclusive: negated(model.taxInclusive),
    prepaid: model.prepaid === null ? null : negated(model.prepaid),
    payable: negated(model.payable),
    lines: model.lines.map(line),
    ...(taxCurrency === undefined
      ? {}
      : {
          taxCurrency: {
            ...taxCurrency,
            taxTotal: negated(taxCurrency.taxTotal),
            subtotals: (taxCurrency.subtotals ?? []).map((each) => ({ ...each, tax: negated(each.tax) })),
          },
        }),
  };
}

/** The model of the standard, with what JP PINT asks beyond it. */
function buildPintJpModel(input: PintJpInput, options: PintJpOptions): DocumentModel {
  const { header } = input;
  const base = buildModel(input, options);
  const lower = lowerRate(base.issueDate);
  // The day of the transaction (取引年月日): the books' tax point is the document's own day where they name no other.
  const day = base.delivery?.date ?? base.taxPointDate ?? base.issueDate;
  const model: DocumentModel = {
    ...base,
    period: { start: day, end: day },
    seller: partyOf(base.seller, header.seller_vat_number),
    buyer: partyOf(base.buyer, header.buyer_vat_number),
    lines: base.lines.map(lower),
    subtotals: base.subtotals.map(lower),
  };
  const taxCurrency = accountingOf(model, input.taxes, options);
  if (taxCurrency !== undefined) model.taxCurrency = taxCurrency;
  return base.kind === 'CreditNote' ? reversed(model) : model;
}

/**
 * Writes the document.
 *
 * Throws a `PintJpError` for what would make the file absurd: a document that
 * is not a sale, that was never numbered, that has no currency or no line, an
 * amount or a date that is not one. Everything else comes back as a violation,
 * beside a file that says what it was given.
 */
export function generatePintJp(input: PintJpInput, options: PintJpOptions = {}): PintJp {
  if (!input || !input.header) throw new PeppolUblError('no document was given');
  const model = buildPintJpModel(input, options);
  return {
    file: writeUbl(model, SPECIFICATION),
    filename: filenameOf(model.number, input.header.doc_type === 'sale_credit_note' ? 'CreditNote' : 'Invoice'),
    violations: checkPintJp(model),
  };
}
