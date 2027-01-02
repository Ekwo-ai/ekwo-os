/**
 * Which brick writes which profile, and how each is fed from the books.
 *
 * A country pack says which e-invoicing profile its companies issue in —
 * `peppol-bis-3`, `factur-x-en16931`, `xrechnung`, a PINT — and the socle
 * compiles it into `country_defaults.einvoice_profile`, which
 * `document_header` publishes. A profile is a format, not a country: the
 * mapping below names no country and would be the same for any pack that
 * declared the same profile.
 *
 * **A profile without a brick is refused by name**, `format_without_brick`,
 * and never written in the nearest format that exists: a file in another
 * profile is a file the network or the platform refuses, after it has left.
 * Adding a profile is adding an entry here and a brick under
 * `packages/formats/`, nothing else.
 *
 * Every writer reads the same three rows the views publish and nothing else,
 * plus one fact the views do not carry and the books do: which invoice a
 * credit note credits (BG-3), read from `documents.reversed_document_id`.
 * Nothing is defaulted on the way: a value the books do not hold is a value
 * the file does not hold, and the rule that wanted it is reported.
 */

import { CUSTOMIZATION_ID, PeppolUblError, generatePeppolUbl, isOutsideScope } from '@ekwo-ai/invoice-formats/peppol-ubl';
import type { DocumentHeaderRow, DocumentLineRow, DocumentTaxRow } from '@ekwo-ai/invoice-formats/peppol-ubl';
import { computeTotals, generateCiiXml, GUIDELINES } from '@ekwo-ai/invoice-formats/factur-x';
import type { Invoice, InvoiceLine, Party, VatCategory } from '@ekwo-ai/invoice-formats/factur-x';
import {
  CUSTOMIZATION_ID as SELF_BILLING_CUSTOMIZATION_ID,
  asSale,
  generateSelfBilling,
} from '@ekwo-ai/invoice-formats/peppol-self-billing';
import type { SelfBillingHeaderRow } from '@ekwo-ai/invoice-formats/peppol-self-billing';
import { MYINVOIS, MyInvoisError } from '@ekwo-ai/invoice-formats/myinvois';
import { AeatUblError, CUSTOMIZATION_ID as AEAT_CUSTOMIZATION_ID, generateAeatUbl } from '@ekwo-ai/invoice-formats/aeat-ubl';
import type { AeatHeaderRow, AeatLineRow, AeatTaxRow } from '@ekwo-ai/invoice-formats/aeat-ubl';
import { CUSTOMIZATION_ID as XRECHNUNG_CUSTOMIZATION_ID, XRechnungError, generateXRechnung } from '@ekwo-ai/invoice-formats/xrechnung';
import { CUSTOMIZATION_ID as PINT_AE_CUSTOMIZATION_ID, PintAeError, generatePintAe } from '@ekwo-ai/invoice-formats/pint-ae';
import { CUSTOMIZATION_ID as PINT_AUNZ_CUSTOMIZATION_ID, PintAunzError, generatePintAunz } from '@ekwo-ai/invoice-formats/pint-aunz';
import { CUSTOMIZATION_ID as PINT_SG_CUSTOMIZATION_ID, PintSgError, generatePintSg } from '@ekwo-ai/invoice-formats/pint-sg';
import { CUSTOMIZATION_ID as PINT_JP_CUSTOMIZATION_ID, PintJpError, generatePintJp } from '@ekwo-ai/invoice-formats/pint-jp';
import type { PintJpTaxRow } from '@ekwo-ai/invoice-formats/pint-jp';
import type { PintSgHeaderRow } from '@ekwo-ai/invoice-formats/pint-sg';
import type { PintAeHeaderRow, PintAeLineRow, Registration, RegistrationType } from '@ekwo-ai/invoice-formats/pint-ae';
import type { MyInvoisInput, PartyIdentifiers, RegistrationScheme } from '@ekwo-ai/invoice-formats/myinvois';
import { EslogError, SPECIFICATION_ID as ESLOG_SPECIFICATION_ID, generateEslog } from '@ekwo-ai/invoice-formats/eslog';
import type { EslogLineRow, EslogTaxRow } from '@ekwo-ai/invoice-formats/eslog';
import { FATTURAPA, FatturaPAError } from '@ekwo-ai/invoice-formats/fatturapa';
import { KSEF_FA3, KsefFa3Error } from '@ekwo-ai/invoice-formats/ksef-fa3';
import { BooksError, type Row } from '../books/backend.js';
import { addDecimals } from '../books/format.js';

/** One rule of the format a file breaks, named as the brick or the published rule names it. */
export interface EinvoiceViolation {
  code: string;
  message: string;
  line?: string;
}

/** A posted sale as the books publish it: three views, and the invoice a credit note credits. */
export interface EinvoiceSource {
  header: Row;
  lines: Row[];
  taxes: Row[];
  /**
   * The invoice a credit note credits. `identifier` is the one the tax
   * authority gave it when it cleared it, read for a format that reads the
   * regime and null where it cleared none.
   */
  preceding: { number: string; issueDate: string | null; documentId?: string; identifier?: string | null } | null;
  /** The moment the file is issued, ISO 8601 with its offset, for a format that carries it. */
  issuedAt?: string;
  /**
   * Where the document is in another currency than its company's: the
   * company's currency, the rate the document was posted at — units of the
   * document's currency for one unit of the company's, as
   * `documents.exchange_rate` holds it — and, by tax code, the tax as its
   * entry posted it in the company's currency. Null or absent for a
   * document in the company's currency.
   */
  accounting?: { currency: string; rate: string; taxes: Record<string, string> } | null;
  /**
   * On a purchase, the account its supplier is paid into: the one the document
   * names, else the contact's. The account of the header may be the company's
   * own. Null where the books hold none; absent on a sale.
   */
  supplierAccount?: SupplierAccount | null;
}

/** An account a supplier is paid into: as its scheme writes it, and again as an IBAN where it is one. */
export interface SupplierAccount {
  account: string;
  iban: string | null;
  bic: string | null;
}

/** What a writer hands back. */
export interface WrittenEinvoice {
  content: string;
  filename: string;
  violations: EinvoiceViolation[];
}

/** One profile a brick writes. */
export interface EinvoiceFormat {
  profile: string;
  /** The package of `packages/formats/` that writes it, by its published name. */
  brick: string;
  syntax: string;
  mediaType: string;
  /** What the file declares it follows: a customization identifier, a guideline. */
  specification: string;
  /**
   * The brick reads what the pack's fiscalisation regime gives the taxes and
   * the lines (`tax_attributes`, `line_attributes`), and the identifier the
   * authority gave the invoice a credit note credits. Left out, it reads the
   * three views alone.
   */
  readsRegime?: boolean;
  write(source: EinvoiceSource): WrittenEinvoice;
  /**
   * How the same profile carries the invoice a buyer issues in the name of its
   * supplier, from a purchase. Left out, no brick of this release writes one,
   * and a purchase is refused by name (`format_without_self_billing`).
   */
  selfBilling?: Pick<EinvoiceFormat, 'brick' | 'specification' | 'write'>;
}

// ---------------------------------------------------------------------------
// Peppol BIS Billing 3.0 — UBL 2.1, by @ekwo-ai/invoice-formats/peppol-ubl
//
// The brick was written for exactly this: it reads the three views as they
// are, writes the figures as posted, and names every rule the file breaks. So
// the adapter is one call, and the preceding invoice of a credit note.
// ---------------------------------------------------------------------------

/** The invoice a credit note credits (BG-3), as the bricks written in UBL take it. */
const precedingInvoice = (source: EinvoiceSource): { precedingInvoice?: { number: string; issueDate?: string } } =>
  source.preceding === null
    ? {}
    : {
        precedingInvoice:
          source.preceding.issueDate === null
            ? { number: source.preceding.number }
            : { number: source.preceding.number, issueDate: source.preceding.issueDate },
      };

const PEPPOL_BIS_3: EinvoiceFormat = {
  profile: 'peppol-bis-3',
  brick: '@ekwo-ai/invoice-formats/peppol-ubl',
  syntax: 'UBL 2.1',
  mediaType: 'application/xml',
  specification: CUSTOMIZATION_ID,
  write(source) {
    try {
      const written = generatePeppolUbl(
        {
          header: source.header as unknown as DocumentHeaderRow,
          lines: source.lines as unknown as DocumentLineRow[],
          taxes: source.taxes as unknown as DocumentTaxRow[],
        },
        precedingInvoice(source),
      );
      return { content: written.file, filename: written.filename, violations: written.violations };
    } catch (error) {
      if (error instanceof PeppolUblError) {
        throw new BooksError(`einvoice_unwritable: ${error.message}`);
      }
      throw error;
    }
  },
  // Peppol BIS Self-Billing 3.0, by the brick built on the same writer.
  selfBilling: {
    brick: '@ekwo-ai/invoice-formats/peppol-self-billing',
    specification: SELF_BILLING_CUSTOMIZATION_ID,
    write(source) {
      try {
        const written = generateSelfBilling(
          {
            header: source.header as unknown as SelfBillingHeaderRow,
            lines: source.lines as unknown as DocumentLineRow[],
            taxes: source.taxes as unknown as DocumentTaxRow[],
          },
          { ...precedingInvoice(source), ...(source.supplierAccount ? { supplierAccount: source.supplierAccount } : {}) },
        );
        return { content: written.file, filename: written.filename, violations: written.violations };
      } catch (error) {
        if (error instanceof PeppolUblError) {
          throw new BooksError(`einvoice_unwritable: ${error.message}`);
        }
        throw error;
      }
    },
  },
};

// ---------------------------------------------------------------------------
// Factur-X, EN 16931 profile — UN/CEFACT CII D16B, by @ekwo-ai/invoice-formats/factur-x
//
// The older brick. It takes a plain invoice object of JavaScript numbers,
// computes its own totals and fills in what it is not given: a
// unit, a payment means, a delivery date, the sentence of an exemption.
// Decision 0050 names it as the brick to move to the contract of the views;
// until it is, this adapter holds it to the books from the outside:
//
//   * everything it would default is given from the books, or not given and
//     reported — never left for it to invent;
//   * what it computes is compared with what was posted, total by total and
//     group by group, and a difference is a broken rule. A file that disagrees
//     with the ledger by a cent is worse than a file that is refused.
//
// The file kept is the CII XML. The PDF/A-3 that carries it is rendered on
// demand by `renderDocumentPdf()` (books/document-pdf.ts), which hands this
// writer's XML and the visual invoice to the brick's `/pdf` entry.
// ---------------------------------------------------------------------------

/** A decimal as text without the zeros that say nothing: `100.50`, `100.5` and `100.500` are one amount. */
function canonical(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const text = String(value).trim();
  if (!/^-?\d+(\.\d+)?$/.test(text)) return text;
  const negative = text.startsWith('-');
  const [whole = '0', fraction = ''] = (negative ? text.slice(1) : text).split('.');
  const digits = whole.replace(/^0+(?=\d)/, '');
  const decimals = fraction.replace(/0+$/, '');
  const body = decimals === '' ? digits : `${digits}.${decimals}`;
  return negative && body !== '0' ? `-${body}` : body;
}

/** The brick's figure, as the two decimals it writes, in the same canonical form. */
const written = (value: number): string | null => canonical(value.toFixed(2));

const text = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const out = String(value).trim();
  return out === '' ? null : out;
};

/** The rule an exempting category breaks when nothing says why (BR-E-10, BR-AE-10, BR-IC-10, BR-G-10, BR-O-10). */
const REASON_RULE: Partial<Record<string, string>> = { E: 'E', AE: 'AE', K: 'IC', G: 'G', O: 'O' };
const CATEGORIES = new Set<string>(['S', 'Z', 'E', 'AE', 'K', 'G', 'O']);

function partyOf(
  header: Row,
  side: 'seller' | 'buyer',
  violations: EinvoiceViolation[],
): Party {
  const name = text(header[`${side}_legal_name`]) ?? text(header[`${side}_name`]);
  const country = text(header[`${side}_country`]);
  if (name === null) {
    violations.push({ code: side === 'seller' ? 'BR-06' : 'BR-07', message: `The ${side} has no name in the books.` });
  }
  if (country === null) {
    violations.push({
      code: side === 'seller' ? 'BR-09' : 'BR-11',
      message: `The postal address of the ${side} has no country in the books.`,
    });
  }
  const party: Party = {
    name: name ?? '',
    address: {
      line1: text(header[`${side}_address_line1`]) ?? '',
      postalCode: text(header[`${side}_postal_code`]) ?? '',
      city: text(header[`${side}_city`]) ?? '',
      country: country ?? '',
    },
  };
  const line2 = text(header[`${side}_address_line2`]);
  if (line2 !== null) party.address.line2 = line2;
  const region = text(header[`${side}_region`]);
  if (region !== null) party.address.subdivision = region;
  const vat = text(header[`${side}_vat_number`]);
  if (vat !== null) party.vatId = vat;
  // BT-30 / BT-47, without a scheme: the books name none for a registration
  // number, and the Peppol writer reads the same column the same way.
  const registration = text(header[`${side}_registration_number`]);
  if (registration !== null) party.legalId = { value: registration };
  const scheme = text(header[`${side}_peppol_scheme`]);
  const identifier = text(header[`${side}_peppol_identifier`]);
  if (scheme !== null && identifier !== null) party.electronicAddress = { scheme, value: identifier };
  return party;
}

/**
 * The net price of a line, as the brick's number: the price as keyed less its
 * discount, or, where it was keyed with its tax in it, the one the base of the
 * line makes ({@link netUnitPrice}).
 */
function netPrice(line: Row): number {
  if (line['unit_price_includes_tax'] === true) return Number(line['net_unit_price'] ?? 0);
  const price = Number(line['unit_price'] ?? 0);
  const discount = Number(line['discount_percent'] ?? 0);
  return discount === 0 ? price : (price * (100 - discount)) / 100;
}

/** `selfBilled`: the source is a purchase {@link writeSelfBilledFacturX} turned into the sale of its supplier. */
function writeFacturX(source: EinvoiceSource, selfBilled = false): WrittenEinvoice {
  const { header } = source;
  const violations: EinvoiceViolation[] = [];

  const number = text(header['number']);
  const issueDate = text(header['document_date']);
  const currency = text(header['currency_code']);
  const docType = text(header['doc_type']);
  if (docType !== 'sale_invoice' && docType !== 'sale_credit_note') {
    throw new BooksError(`einvoice_unwritable: a ${docType ?? 'document'} is not a sale invoice or a sale credit note`);
  }
  if (number === null) throw new BooksError('einvoice_unwritable: a document without a number was never issued');
  if (issueDate === null) throw new BooksError('einvoice_unwritable: the document has no date');
  if (currency === null) throw new BooksError('einvoice_unwritable: the document has no currency');

  const seller = partyOf(header, 'seller', violations);
  const buyer = partyOf(header, 'buyer', violations);
  // Wholly outside the scope of VAT, an invoice of EN 16931 names neither
  // party by a VAT identifier (BR-O-02): one question, asked of the brick that
  // answers it for UBL. The books keep both numbers; the file names the seller
  // by its registration number (BT-30), which BR-CO-26 takes in its place.
  if (isOutsideScope(source.lines as unknown as DocumentLineRow[])) {
    delete seller.vatId;
    delete buyer.vatId;
  }
  if (seller.vatId === undefined && seller.legalId === undefined) {
    violations.push({
      code: 'BR-CO-26',
      message: 'The seller has neither a VAT number nor a registration number in the books.',
    });
  }

  // The day the supply happened. The books state it, or derive it when the
  // document is posted (the tax point); the brick would write the date of the
  // invoice instead, which is a fact nobody stated.
  const delivery = text(header['delivery_date']) ?? text(header['tax_point_date']);
  if (delivery === null) {
    violations.push({
      code: 'delivery-date-missing',
      message:
        'The books state no date of delivery and no tax point for this document, and Factur-X writes one on every invoice (BT-72): the brick would put the date of the invoice there.',
    });
  }

  // The sentence of each exempting group, from the breakdown and nowhere else.
  const reasons: Partial<Record<VatCategory, string>> = {};
  for (const tax of source.taxes) {
    const category = text(tax['vat_category']);
    const reason = text(tax['exemption_reason']);
    if (category === null || REASON_RULE[category] === undefined) continue;
    if (reason !== null) reasons[category as Exclude<VatCategory, 'S' | 'Z'>] = reason;
    else {
      violations.push({
        code: `BR-${REASON_RULE[category] as string}-10`,
        message: `The VAT group ${category} charges nothing and the books carry no sentence saying why; the brick would write one of its own.`,
      });
    }
  }

  const lines: InvoiceLine[] = [];
  for (const row of source.lines) {
    if (text(row['line_type']) !== null && text(row['line_type']) !== 'product') continue;
    const id = String(row['sequence'] ?? lines.length + 1);
    const category = text(row['vat_category']);
    if (category === null || !CATEGORIES.has(category)) {
      violations.push({
        code: 'BR-CO-04',
        message: category === null ? 'The line carries no VAT category.' : `${category} is not a VAT category of EN 16931.`,
        line: id,
      });
    }
    if (row['unit_price_includes_tax'] === true && text(row['net_unit_price']) === null) {
      violations.push({
        code: 'BR-26',
        message: 'The price of this line was keyed with its tax in it, and the line has no quantity to work its net price out from (BT-146).',
        line: id,
      });
    }
    const line: InvoiceLine = {
      id,
      name: text(row['item_name']) ?? '',
      quantity: Number(row['quantity'] ?? 0),
      unitPrice: netPrice(row),
      vatRate: Number(row['vat_rate'] ?? 0),
      netAmount: Number(row['amount_untaxed'] ?? 0),
    };
    if (category !== null && CATEGORIES.has(category)) line.vatCategory = category as VatCategory;
    const unit = text(row['unit_code']);
    if (unit !== null) line.unitCode = unit;
    const description = text(row['item_description']);
    if (description !== null) line.description = description;
    const sellerItem = text(row['seller_item_identifier']);
    if (sellerItem !== null) line.sellerItemId = sellerItem;
    lines.push(line);
  }
  if (lines.length === 0) throw new BooksError('einvoice_unwritable: the document has no line to invoice');

  const credit = docType === 'sale_credit_note';
  const kind = selfBilled ? (credit ? 'self-billed-credit-note' : 'self-billed-invoice') : credit ? 'credit-note' : 'invoice';
  const invoice: Invoice = {
    number,
    type: kind,
    issueDate,
    currency,
    seller,
    buyer,
    lines,
    exemptionReasons: reasons,
  };
  if (delivery !== null) invoice.deliveryDate = delivery;
  // Where the goods went (BG-15), from the columns the Peppol writer reads.
  const shipTo = {
    line1: text(header['delivery_address_line1']),
    postalCode: text(header['delivery_postal_code']),
    city: text(header['delivery_city']),
    country: text(header['delivery_country']),
  };
  if (Object.values(shipTo).some((value) => value !== null)) {
    if (shipTo.country === null) {
      violations.push({ code: 'BR-57', message: 'The delivery address has no country in the books.' });
    }
    invoice.deliveryAddress = {
      line1: shipTo.line1 ?? '',
      postalCode: shipTo.postalCode ?? '',
      city: shipTo.city ?? '',
      country: shipTo.country ?? '',
    };
  }
  const due = text(header['due_date']);
  if (due !== null) invoice.dueDate = due;
  for (const [field, column] of [
    ['buyerReference', 'buyer_reference'],
    ['orderReference', 'order_reference'],
    ['contractReference', 'contract_reference'],
    ['note', 'note'],
  ] as const) {
    const value = text(header[column]);
    if (value !== null) invoice[field] = value;
  }
  if (source.preceding !== null) {
    invoice.precedingInvoice =
      source.preceding.issueDate === null
        ? { number: source.preceding.number }
        : { number: source.preceding.number, issueDate: source.preceding.issueDate };
  }

  // Payment: a means is a code the books hold or nothing. An account without
  // a code is not written, because the brick would call it a transfer.
  const means = text(header['payment_means_code']);
  // BT-84 is a payment account identifier in any scheme. The pair is read
  // first; a database without it has payee_iban alone, which is an IBAN.
  const payee = payeeAccount(header);
  const iban = payee?.value ?? null;
  const terms = text(header['payment_terms']);
  const reference = text(header['payment_reference']);
  if (iban !== null && means === null) {
    violations.push({
      code: 'payment-means-missing',
      message: 'The books hold an account to pay into and no payment means code (BT-81): the account is not written.',
    });
  }
  if (iban === null && (means === '30' || means === '58')) {
    violations.push({ code: 'BR-61', message: `Payment means ${means} is a credit transfer, and the books hold no account to transfer to.` });
  }
  if (means !== null || terms !== null || reference !== null) {
    invoice.payment = {};
    if (means !== null) {
      invoice.payment.meansCode = means;
      if (payee !== null) {
        if (payee.scheme === 'iban') invoice.payment.iban = payee.value;
        else invoice.payment.accountId = payee.value;
      }
      // payee_bic is the bank's identifier when its scheme is bic, and null otherwise.
      const bic = text(header['payee_bic']);
      if (bic !== null) invoice.payment.bic = bic;
    }
    if (terms !== null) invoice.payment.terms = terms;
    if (reference !== null) invoice.payment.reference = reference;
  }
  const paid = canonical(header['amount_paid']);
  if (paid !== null && paid !== '0') invoice.prepaidAmount = Number(paid);

  const residual = canonical(header['amount_residual']);
  if (docType === 'sale_invoice' && due === null && terms === null && residual !== null && residual !== '0') {
    violations.push({
      code: 'BR-CO-25',
      message: 'An amount is due and the books state neither a due date nor payment terms.',
    });
  }

  // The brick's arithmetic against the ledger's, figure by figure.
  const totals = computeTotals(invoice);
  for (const [what, books, brick] of [
    ['total without VAT (BT-109)', header['amount_untaxed'], totals.taxBasisTotal],
    ['total VAT (BT-110)', header['amount_tax'], totals.taxTotal],
    ['total with VAT (BT-112)', header['amount_total'], totals.grandTotal],
    ['amount due (BT-115)', header['amount_residual'], totals.duePayable],
  ] as const) {
    if (canonical(books) !== null && canonical(books) !== written(brick)) {
      violations.push({
        code: 'totals-disagree',
        message: `The ${what} the file would carry, ${brick.toFixed(2)}, is not the ${String(books)} the books posted.`,
      });
    }
  }
  const posted = new Map<string, { base: number; tax: number }>();
  for (const tax of source.taxes) {
    const category = text(tax['vat_category']) ?? '';
    const rate = category === 'S' ? canonical(tax['tax_rate']) ?? '0' : '0';
    const key = `${category}|${rate}`;
    const group = posted.get(key) ?? { base: 0, tax: 0 };
    group.base += Number(tax['base_amount'] ?? 0);
    group.tax += Number(tax['tax_charged'] ?? 0);
    posted.set(key, group);
  }
  for (const group of totals.breakdown) {
    const key = `${group.category}|${canonical(group.rate) ?? '0'}`;
    const books = posted.get(key);
    if (books === undefined || written(books.base) !== written(group.basis) || written(books.tax) !== written(group.tax)) {
      violations.push({
        code: 'breakdown-disagree',
        message: `The VAT group ${group.category} at ${group.rate} % would carry ${group.basis.toFixed(2)} and ${group.tax.toFixed(2)} of VAT, which is not what the books posted for it${books === undefined ? ' — they posted no such group' : `: ${books.base.toFixed(2)} and ${books.tax.toFixed(2)}`}.`,
      });
    }
  }

  const safe = number.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return {
    content: generateCiiXml(invoice, { profile: 'en16931' }),
    filename: `${kind}-${safe === '' ? 'document' : safe}.cii.xml`,
    violations,
  };
}

/**
 * The invoice a buyer issues in the name of its supplier (BT-3 `389`, `261`):
 * the purchase as the sale its supplier would have invoiced, by the function
 * the Peppol brick turns it with, paid into the supplier's account alone.
 */
function writeSelfBilledFacturX(source: EinvoiceSource): WrittenEinvoice {
  const docType = text(source.header['doc_type']);
  if (docType !== 'purchase_invoice' && docType !== 'purchase_credit_note') {
    throw new BooksError(`einvoice_unwritable: a ${docType ?? 'document'} is not a document its buyer issues: only a purchase invoice and a purchase credit note are`);
  }
  const account = source.supplierAccount ?? null;
  const sale = asSale(source.header as unknown as SelfBillingHeaderRow, docType === 'purchase_invoice' ? 'sale_invoice' : 'sale_credit_note', undefined);
  const header: Row = {
    ...sale,
    payee_iban: account?.iban ?? null,
    payee_bic: account?.bic ?? null,
    payee_account_scheme: account === null ? null : account.iban === null ? 'account-number' : 'iban',
    payee_account_identifier: account?.iban ?? account?.account ?? null,
  };
  return writeFacturX({ ...source, header }, true);
}

const FACTUR_X_EN16931: EinvoiceFormat = {
  profile: 'factur-x-en16931',
  brick: '@ekwo-ai/invoice-formats/factur-x',
  syntax: 'UN/CEFACT CII D16B',
  mediaType: 'application/xml',
  specification: GUIDELINES.en16931,
  write: (source) => writeFacturX(source),
  selfBilling: {
    brick: '@ekwo-ai/invoice-formats/factur-x',
    specification: GUIDELINES.en16931,
    write: writeSelfBilledFacturX,
  },
};

// ---------------------------------------------------------------------------
// MyInvois — UBL 2.1 in its JSON syntax, by @ekwo-ai/invoice-formats/myinvois
//
// The document a tax authority validates before the invoice is issued. The
// brick reads the three views as they are and names every rule of the SDK the
// document breaks; what it asks beyond the views is read from the books and
// from the pack, never defaulted here:
//
//   * the tax type of each tax and the classification of each line are the
//     attributes the pack's fiscalisation regime gives them (`readsRegime`),
//     merged into the rows before this adapter sees them;
//   * the identifiers of both parties are `companies.identifiers` and
//     `contacts.identifiers`, published as `seller_identifiers` and
//     `buyer_identifiers`, by the scheme the format names them (`TIN`, `SST`,
//     `TTX`, and `BRN`, `NRIC`, `PASSPORT`, `ARMY` for the registration where
//     `registration_number` does not hold it); the supplier's activity is
//     `activity_code` with `activity_description`, the buyer's telephone
//     `buyer_phone`;
//   * the moment of issuance is the moment the file is written, and the
//     document a credit note adjusts is the invoice it credits with the
//     identifier the authority gave it, where it cleared one;
//   * a payment means of the books (UNTDID 4461) is written as the payment
//     mode of the same meaning in the format's list, where there is one.
//
// A document in another currency than its company's carries the rate it was
// posted at, inverted to the way the format states it, and its tax as the
// entry posted it in the company's currency (`EinvoiceSource.accounting`),
// which the brick writes as the tax currency.
//
// The version is the brick's default, 1.1, which the host signs before it
// submits; the core signs nothing and sends nothing. What the books do not
// hold — a mode with no counterpart — the brick reports by name.
// ---------------------------------------------------------------------------

/** UNTDID 4461 payment means, by the payment mode of the format's list that says the same thing. */
const PAYMENT_MODES: Partial<Record<string, string>> = {
  '10': '01', // In cash — Cash
  '20': '02', // Cheque — Cheque
  '30': '03', // Credit transfer — Bank Transfer
  '31': '03', // Debit transfer — Bank Transfer
  '42': '03', // Payment to bank account — Bank Transfer
  '58': '03', // SEPA credit transfer — Bank Transfer
  '54': '04', // Credit card — Credit Card
  '55': '05', // Debit card — Debit Card
};

const REGISTRATION_SCHEMES: readonly RegistrationScheme[] = ['BRN', 'NRIC', 'PASSPORT', 'ARMY'];

/** The identifiers of one side, by scheme, as the view publishes them. */
function identifiersOf(header: Row, side: 'seller' | 'buyer'): Record<string, string> {
  const raw = header[`${side}_identifiers`];
  const parsed: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  return Object.fromEntries(
    Object.entries(parsed as Record<string, unknown>)
      .map(([scheme, value]) => [scheme, text(value)] as const)
      .filter((entry): entry is readonly [string, string] => entry[1] !== null),
  );
}

function partyIdentifiers(identifiers: Record<string, string>): PartyIdentifiers {
  const party: PartyIdentifiers = {};
  if (identifiers['TIN'] !== undefined) party.tin = identifiers['TIN'];
  if (identifiers['SST'] !== undefined) party.sst = identifiers['SST'];
  const scheme = REGISTRATION_SCHEMES.find((each) => identifiers[each] !== undefined);
  if (scheme !== undefined) party.registration = { scheme, id: identifiers[scheme] as string };
  return party;
}

/**
 * The inverse of a rate, to `places` decimals, half away from zero, in exact
 * decimal arithmetic. MyInvois states the rate as ringgit for one unit of
 * the document's currency; the books hold it the other way round, to eight
 * decimals, and its inverse is written to as many.
 */
export function invertRate(rate: string, places = 8): string {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(rate.trim());
  if (match === null) throw new BooksError(`einvoice_unwritable: the exchange rate ${rate} is not a positive decimal`);
  const fraction = match[2] ?? '';
  const units = BigInt(`${match[1] as string}${fraction}`);
  if (units === 0n) throw new BooksError('einvoice_unwritable: an exchange rate of zero has no inverse');
  const numerator = 10n ** BigInt(fraction.length + places);
  const scaled = (2n * numerator + units) / (2n * units);
  const digits = scaled.toString().padStart(places + 1, '0');
  const whole = digits.slice(0, digits.length - places);
  const decimals = digits.slice(digits.length - places).replace(/0+$/, '');
  return decimals === '' ? whole : `${whole}.${decimals}`;
}

/** Half a cent: what a line may differ from its quantity times its net price. */
const HALF_A_CENT = { units: 5n, scale: 3 };

/**
 * The net price of a line whose price was keyed with its tax in it (BT-146):
 * its base, as posted, divided by its quantity. The amounts of the books stay
 * what they are; the price is written with the fewest decimals, two at least,
 * that give the base back within half a cent, so that the file agrees with itself
 * (PEPPOL-EN16931-R120 allows two cents). A discount is in the base already.
 *
 * Null where there is nothing to divide by, or what was given is not a decimal.
 */
export function netUnitPrice(base: unknown, quantity: unknown): string | null {
  const net = decimalOf(base);
  const count = decimalOf(quantity);
  if (net === null || count === null || count.units === 0n) return null;
  const size = (value: bigint) => (value < 0n ? -value : value);
  const negative = net.units < 0n !== count.units < 0n;
  const divisor = size(count.units) * 10n ** BigInt(net.scale);
  for (let places = 2; ; places += 1) {
    // Half up, on the size of the quotient.
    const numerator = size(net.units) * 10n ** BigInt(count.scale + places);
    const price = (2n * numerator + divisor) / (2n * divisor);
    // |price × quantity − base|, on the scale of all three.
    const gap = size(price * divisor - numerator);
    const scale = count.scale + net.scale + places;
    if (gap * 10n ** BigInt(HALF_A_CENT.scale) < HALF_A_CENT.units * 10n ** BigInt(scale)) {
      const digits = price.toString().padStart(places + 1, '0');
      return `${negative && price !== 0n ? '-' : ''}${digits.slice(0, -places)}.${digits.slice(-places)}`;
    }
  }
}

function decimalOf(value: unknown): { units: bigint; scale: number } | null {
  const match = /^(-?\d+)(?:\.(\d+))?$/.exec(typeof value === 'number' || typeof value === 'string' ? String(value).trim() : '');
  if (match === null) return null;
  const fraction = match[2] ?? '';
  return { units: BigInt(`${match[1] as string}${fraction}`), scale: fraction.length };
}

/** A discounted line of MyInvois states its price before the discount, which a base does not say. */
const withoutDiscountedNetPrice = (line: Row): Row =>
  Number(line['discount_percent'] ?? 0) === 0 ? line : { ...line, net_unit_price: null };

function writeMyInvois(source: EinvoiceSource): WrittenEinvoice {
  const { header } = source;
  if (source.issuedAt === undefined) {
    throw new BooksError('einvoice_unwritable: MyInvois carries the moment of issuance, and none was given');
  }
  const seller = identifiersOf(header, 'seller');
  const buyer = identifiersOf(header, 'buyer');
  const activity = text(header['seller_activity_code']);
  const input: MyInvoisInput = {
    header,
    lines: source.lines.map(withoutDiscountedNetPrice),
    taxes: source.taxes,
    issuedAt: source.issuedAt,
    supplier: {
      ...partyIdentifiers(seller),
      ...(seller['TTX'] === undefined ? {} : { tourismTax: seller['TTX'] }),
      ...(activity === null ? {} : { activity: { msic: activity, description: text(header['seller_activity_description']) ?? '' } }),
    },
    buyer: partyIdentifiers(buyer),
  };
  // A document in another currency: its rate, and its tax as the entry posted it in the company's currency.
  const accounting = source.accounting ?? null;
  if (accounting !== null) {
    input.taxCurrency = accounting.currency;
    input.exchangeRate = invertRate(accounting.rate);
    input.taxes = source.taxes.map((tax) => ({ ...tax, tax_charged_in_tax_currency: accounting.taxes[String(tax['tax_code'])] ?? null }));
  }
  const mode = PAYMENT_MODES[text(header['payment_means_code']) ?? ''];
  if (mode !== undefined) input.paymentMode = mode;
  const credited = source.preceding;
  if (credited !== null && text(credited.identifier) !== null) {
    input.adjusts = [{ number: credited.number, uuid: credited.identifier as string }];
  }
  try {
    const written = MYINVOIS.write(input);
    return { content: written.content, filename: written.filename, violations: written.violations };
  } catch (error) {
    if (error instanceof MyInvoisError) throw new BooksError(`einvoice_unwritable: ${error.message}`);
    throw error;
  }
}

const MYINVOIS_JSON: EinvoiceFormat = {
  profile: 'myinvois',
  brick: MYINVOIS.brick,
  syntax: 'UBL 2.1 (JSON)',
  mediaType: 'application/json',
  specification: MYINVOIS.specification,
  readsRegime: true,
  write: writeMyInvois,
};

// ---------------------------------------------------------------------------
// FatturaPA — the XML of the Sistema di Interscambio, by @ekwo-ai/invoice-formats/fatturapa
//
// The file a tax authority checks, then delivers or rejects. The brick reads
// the three views as they are and names every check of the SdI's list the
// file breaks; what it asks beyond the views is read from the books and from
// the pack, never defaulted here:
//
//   * the Natura of each tax that charges nothing and the RegimeFiscale of
//     the supplier are the attributes the pack's fiscalisation regime gives
//     the taxes (`readsRegime`), `fatturapa_natura` and
//     `fatturapa_regime_fiscale`;
//   * the Codice Fiscale of both parties, and the Codice Destinatario or the
//     PEC address the customer is reached at, are `companies.identifiers` and
//     `contacts.identifiers` by the schemes `CF`, `SDI` and `PEC`;
//   * a credit note names the invoice it credits by its number and date.
//
// The progressive of the file name is the brick's, derived from the number;
// the core signs nothing and transmits nothing.
// ---------------------------------------------------------------------------

function writeFatturaPA(source: EinvoiceSource): WrittenEinvoice {
  const { header } = source;
  const seller = identifiersOf(header, 'seller');
  const buyer = identifiersOf(header, 'buyer');
  const credited = source.preceding;
  try {
    const written = FATTURAPA.write({
      header,
      lines: source.lines,
      taxes: source.taxes,
      seller: { fiscalCode: seller['CF'] ?? null },
      buyer: { fiscalCode: buyer['CF'] ?? null, destinationCode: buyer['SDI'] ?? null, pec: buyer['PEC'] ?? null },
      preceding: credited === null ? null : { number: credited.number, issueDate: credited.issueDate },
    });
    return { content: written.content, filename: written.filename, violations: written.violations };
  } catch (error) {
    if (error instanceof FatturaPAError) throw new BooksError(`einvoice_unwritable: ${error.message}`);
    throw error;
  }
}

const FATTURAPA_XML: EinvoiceFormat = {
  profile: 'fatturapa',
  brick: FATTURAPA.brick,
  syntax: FATTURAPA.syntax,
  mediaType: 'application/xml',
  specification: FATTURAPA.specification,
  readsRegime: true,
  write: writeFatturaPA,
};

// ---------------------------------------------------------------------------
// The invoice of the public e-invoicing solution of the AEAT — EN 16931 in
// UBL as annex I of Orden HAC/1028/2026 extends it, by @ekwo-ai/invoice-formats/aeat-ubl
//
// The brick reads the three views as the Peppol one does, and what the annex
// adds from the attributes the pack's fiscalisation regime gives the taxes
// and the lines (`readsRegime`): the national tax and the regime key, where
// the pack carries them; the brick says what it reads when they are absent.
// Why a credit note corrects (`rectification_type`, R1 to R4) is not in the
// books, so a credit note written from them names the rule that wants it.
// ---------------------------------------------------------------------------

const AEAT_UBL: EinvoiceFormat = {
  profile: 'aeat-ubl',
  brick: '@ekwo-ai/invoice-formats/aeat-ubl',
  syntax: 'UBL 2.1',
  mediaType: 'application/xml',
  specification: AEAT_CUSTOMIZATION_ID,
  readsRegime: true,
  write(source) {
    try {
      const written = generateAeatUbl(
        {
          header: source.header as unknown as AeatHeaderRow,
          lines: source.lines as unknown as AeatLineRow[],
          taxes: source.taxes as unknown as AeatTaxRow[],
        },
        source.preceding === null
          ? {}
          : {
              precedingInvoice:
                source.preceding.issueDate === null
                  ? { number: source.preceding.number }
                  : { number: source.preceding.number, issueDate: source.preceding.issueDate },
            },
      );
      return { content: written.file, filename: written.filename, violations: written.violations };
    } catch (error) {
      if (error instanceof AeatUblError) throw new BooksError(`einvoice_unwritable: ${error.message}`);
      throw error;
    }
  },
};

// ---------------------------------------------------------------------------
// FA(3) — the structured invoice a national system receives, checks and
// numbers before it is issued, by @ekwo-ai/invoice-formats/ksef-fa3
//
// The brick reads the three views as they are, each tax with its treatment
// (`tax_treatment`), from which it codes the operation of every line, and
// names every rule of the structure the file breaks. What it asks beyond
// the views is read from the books, never defaulted here:
//
//   * the moment the file is generated is the moment of issue (`issuedAt`);
//   * a credit note names the invoice it corrects by its number and date,
//     and by the identifier the system gave it, which the module keeps on its
//     clearance (`readsRegime`);
//   * an invoice in another currency carries its tax in the company's
//     currency, as the entry posted it (`accounting`).
//
// The core signs nothing, opens no session and transmits nothing.
// ---------------------------------------------------------------------------

function writeKsefFa3(source: EinvoiceSource): WrittenEinvoice {
  const credited = source.preceding;
  try {
    const written = KSEF_FA3.write({
      header: source.header,
      lines: source.lines,
      taxes: source.taxes,
      generatedAt: source.issuedAt ?? '',
      preceding: credited === null ? null : { number: credited.number, issueDate: credited.issueDate, identifier: credited.identifier ?? null },
      accounting: source.accounting ?? null,
    });
    return { content: written.content, filename: written.filename, violations: written.violations };
  } catch (error) {
    if (error instanceof KsefFa3Error) throw new BooksError(`einvoice_unwritable: ${error.message}`);
    throw error;
  }
}

const KSEF_FA3_XML: EinvoiceFormat = {
  profile: KSEF_FA3.format,
  brick: KSEF_FA3.brick,
  syntax: KSEF_FA3.syntax,
  mediaType: 'application/xml',
  specification: KSEF_FA3.specification,
  readsRegime: true,
  write: writeKsefFa3,
};

// ---------------------------------------------------------------------------
// XRechnung 3.0 — a national specification of EN 16931 in UBL, by
// @ekwo-ai/invoice-formats/xrechnung
//
// The brick reads the three views as the Peppol one does. The one fact it
// asks beyond them is the tax number of a seller without a VAT identifier
// (BT-32), read from `companies.identifiers` by the scheme the format names
// it, `FC`.
// ---------------------------------------------------------------------------

const XRECHNUNG: EinvoiceFormat = {
  profile: 'xrechnung',
  brick: '@ekwo-ai/invoice-formats/xrechnung',
  syntax: 'UBL 2.1',
  mediaType: 'application/xml',
  specification: XRECHNUNG_CUSTOMIZATION_ID,
  write(source) {
    const credited = source.preceding;
    try {
      const written = generateXRechnung(
        {
          header: source.header as unknown as DocumentHeaderRow,
          lines: source.lines as unknown as DocumentLineRow[],
          taxes: source.taxes as unknown as DocumentTaxRow[],
        },
        {
          sellerTaxNumber: identifiersOf(source.header, 'seller')['FC'] ?? null,
          ...(credited === null
            ? {}
            : { precedingInvoice: { number: credited.number, ...(credited.issueDate === null ? {} : { issueDate: credited.issueDate }) } }),
        },
      );
      return { content: written.file, filename: written.filename, violations: written.violations };
    } catch (error) {
      if (error instanceof XRechnungError) throw new BooksError(`einvoice_unwritable: ${error.message}`);
      throw error;
    }
  },
};

// ---------------------------------------------------------------------------
// PINT AE — UBL 2.1, by @ekwo-ai/invoice-formats/pint-ae
//
// The rows are again the three views, and three things come from elsewhere:
//
//   - the registration of each party, in its `identifiers` under the code of
//     its type (TL, EID, PAS, CD), with the authority that issued a licence
//     under TL_AUTHORITY and the country of a passport under PAS_COUNTRY. A
//     licence whose number is the company's `registration_number` needs only
//     its authority;
//   - what a line is sold as (`hs_code`, `service_accounting_code`, `gtin`,
//     `reverse_charge_goods`) and why it is credited (`credit_reason`), in the
//     attributes of the line, prefilled from its product;
//   - the rate and the tax in the company's currency, as the entry posted them.
// ---------------------------------------------------------------------------

const PINT_AE_REGISTRATIONS: readonly RegistrationType[] = ['TL', 'EID', 'PAS', 'CD'];

function pintAeRegistration(header: Row, side: 'seller' | 'buyer'): Registration | null {
  const held = identifiersOf(header, side);
  const issuer = (type: RegistrationType): string | null =>
    (type === 'TL' ? held['TL_AUTHORITY'] : type === 'PAS' ? held['PAS_COUNTRY'] : undefined) ?? null;
  const type = PINT_AE_REGISTRATIONS.find((each) => held[each] !== undefined);
  if (type !== undefined) return { type, id: held[type] as string, issuer: issuer(type) };
  const number = text(header[`${side}_registration_number`]);
  return number === null || held['TL_AUTHORITY'] === undefined ? null : { type: 'TL', id: number, issuer: issuer('TL') };
}

const PINT_AE: EinvoiceFormat = {
  profile: 'pint-ae',
  brick: '@ekwo-ai/invoice-formats/pint-ae',
  syntax: 'UBL 2.1',
  mediaType: 'application/xml',
  specification: PINT_AE_CUSTOMIZATION_ID,
  readsRegime: true,
  write(source) {
    const credited = source.preceding;
    const accounting = source.accounting ?? null;
    try {
      const written = generatePintAe(
        {
          header: source.header as unknown as PintAeHeaderRow,
          lines: source.lines as unknown as PintAeLineRow[],
          taxes: source.taxes as unknown as DocumentTaxRow[],
        },
        {
          sellerRegistration: pintAeRegistration(source.header, 'seller'),
          buyerRegistration: pintAeRegistration(source.header, 'buyer'),
          accounting:
            accounting === null
              ? null
              : { currency: accounting.currency, rate: accounting.rate, taxTotal: addDecimals(Object.values(accounting.taxes)) },
          ...(credited === null
            ? {}
            : { precedingInvoice: { number: credited.number, ...(credited.issueDate === null ? {} : { issueDate: credited.issueDate }) } }),
        },
      );
      return { content: written.file, filename: written.filename, violations: written.violations };
    } catch (error) {
      if (error instanceof PintAeError) throw new BooksError(`einvoice_unwritable: ${error.message}`);
      throw error;
    }
  },
};

// ---------------------------------------------------------------------------
// e-SLOG 2.0 — EN 16931 in the XML of UN/EDIFACT INVOIC, by
// @ekwo-ai/invoice-formats/eslog
//
// The rows are again the three views, each tax with its treatment, and three
// things come from elsewhere:
//
//   - the tax number of a party that is not identified for VAT, in its
//     `identifiers` under the qualifier the format gives it, `AHP`;
//   - the rate the buyer owes the tax at under the domestic reverse charge
//     (`reverse_charge_rate`), in the attributes of the line, prefilled from
//     its product;
//   - the tax in the company's currency, as the entry posted it.
// ---------------------------------------------------------------------------

const ESLOG: EinvoiceFormat = {
  profile: 'eslog-2.0',
  brick: '@ekwo-ai/invoice-formats/eslog',
  syntax: 'e-SLOG 2.0 (UN/EDIFACT INVOIC D.01B in XML)',
  mediaType: 'application/xml',
  specification: ESLOG_SPECIFICATION_ID,
  readsRegime: true,
  write(source) {
    const credited = source.preceding;
    const accounting = source.accounting ?? null;
    try {
      const written = generateEslog(
        {
          header: source.header as unknown as DocumentHeaderRow,
          lines: source.lines as unknown as EslogLineRow[],
          taxes: source.taxes as unknown as EslogTaxRow[],
        },
        {
          sellerTaxNumber: identifiersOf(source.header, 'seller')['AHP'] ?? null,
          buyerTaxNumber: identifiersOf(source.header, 'buyer')['AHP'] ?? null,
          accounting: accounting === null ? null : { currency: accounting.currency, taxTotal: addDecimals(Object.values(accounting.taxes)) },
          ...(credited === null
            ? {}
            : { precedingInvoice: { number: credited.number, ...(credited.issueDate === null ? {} : { issueDate: credited.issueDate }) } }),
        },
      );
      return { content: written.file, filename: written.filename, violations: written.violations };
    } catch (error) {
      if (error instanceof EslogError) throw new BooksError(`einvoice_unwritable: ${error.message}`);
      throw error;
    }
  },
};

// ---------------------------------------------------------------------------
// PINT A-NZ — UBL 2.1, by @ekwo-ai/invoice-formats/pint-aunz
//
// The rows are the three views. A party is named by the business number of its
// country, which is its `registration_number` where that is one, and is kept
// in its `identifiers` under ABN or NZBN where the registration number is
// another register's. The tax in the company's currency is as the entry posted
// it.
// ---------------------------------------------------------------------------

const PINT_AUNZ: EinvoiceFormat = {
  profile: 'pint-aunz',
  brick: '@ekwo-ai/invoice-formats/pint-aunz',
  syntax: 'UBL 2.1',
  mediaType: 'application/xml',
  specification: PINT_AUNZ_CUSTOMIZATION_ID,
  write(source) {
    const credited = source.preceding;
    const accounting = source.accounting ?? null;
    try {
      const written = generatePintAunz(
        {
          header: source.header as unknown as DocumentHeaderRow,
          lines: source.lines as unknown as DocumentLineRow[],
          taxes: source.taxes as unknown as DocumentTaxRow[],
        },
        {
          sellerNumbers: identifiersOf(source.header, 'seller'),
          buyerNumbers: identifiersOf(source.header, 'buyer'),
          accounting: accounting === null ? null : { currency: accounting.currency, taxTotal: addDecimals(Object.values(accounting.taxes)) },
          ...(credited === null
            ? {}
            : { precedingInvoice: { number: credited.number, ...(credited.issueDate === null ? {} : { issueDate: credited.issueDate }) } }),
        },
      );
      return { content: written.file, filename: written.filename, violations: written.violations };
    } catch (error) {
      if (error instanceof PintAunzError) throw new BooksError(`einvoice_unwritable: ${error.message}`);
      throw error;
    }
  },
};

// ---------------------------------------------------------------------------
// PINT SG — UBL 2.1, by @ekwo-ai/invoice-formats/pint-sg
//
// The rows are the three views. The category of an exempt supply is the
// exemption code the pack gives its tax, the unique identifier is the
// document's own, and the totals in the company's currency come from the rate
// and the tax of the entry.
// ---------------------------------------------------------------------------

const PINT_SG: EinvoiceFormat = {
  profile: 'pint-sg',
  brick: '@ekwo-ai/invoice-formats/pint-sg',
  syntax: 'UBL 2.1',
  mediaType: 'application/xml',
  specification: PINT_SG_CUSTOMIZATION_ID,
  write(source) {
    const credited = source.preceding;
    const accounting = source.accounting ?? null;
    try {
      const written = generatePintSg(
        {
          header: source.header as unknown as PintSgHeaderRow,
          lines: source.lines as unknown as DocumentLineRow[],
          taxes: source.taxes as unknown as DocumentTaxRow[],
        },
        {
          accounting:
            accounting === null
              ? null
              : { currency: accounting.currency, rate: accounting.rate, taxTotal: addDecimals(Object.values(accounting.taxes)) },
          ...(credited === null
            ? {}
            : { precedingInvoice: { number: credited.number, ...(credited.issueDate === null ? {} : { issueDate: credited.issueDate }) } }),
        },
      );
      return { content: written.file, filename: written.filename, violations: written.violations };
    } catch (error) {
      if (error instanceof PintSgError) throw new BooksError(`einvoice_unwritable: ${error.message}`);
      throw error;
    }
  },
};

// ---------------------------------------------------------------------------
// PINT JP — UBL 2.1, by @ekwo-ai/invoice-formats/pint-jp
//
// The rows are the three views. A document in another currency states the tax
// of each rate in the company's, as the entry posted it.
// ---------------------------------------------------------------------------

const PINT_JP: EinvoiceFormat = {
  profile: 'pint-jp',
  brick: '@ekwo-ai/invoice-formats/pint-jp',
  syntax: 'UBL 2.1',
  mediaType: 'application/xml',
  specification: PINT_JP_CUSTOMIZATION_ID,
  write(source) {
    const credited = source.preceding;
    try {
      const written = generatePintJp(
        {
          header: source.header as unknown as DocumentHeaderRow,
          lines: source.lines as unknown as DocumentLineRow[],
          taxes: source.taxes as unknown as PintJpTaxRow[],
        },
        {
          accounting: source.accounting ?? null,
          ...(credited === null
            ? {}
            : { precedingInvoice: { number: credited.number, ...(credited.issueDate === null ? {} : { issueDate: credited.issueDate }) } }),
        },
      );
      return { content: written.file, filename: written.filename, violations: written.violations };
    } catch (error) {
      if (error instanceof PintJpError) throw new BooksError(`einvoice_unwritable: ${error.message}`);
      throw error;
    }
  },
};

/** Every profile a brick of this release writes, by the name a pack declares it under. */
export const EINVOICE_FORMATS: Readonly<Record<string, EinvoiceFormat>> = {
  [PEPPOL_BIS_3.profile]: PEPPOL_BIS_3,
  [FACTUR_X_EN16931.profile]: FACTUR_X_EN16931,
  [MYINVOIS_JSON.profile]: MYINVOIS_JSON,
  [FATTURAPA_XML.profile]: FATTURAPA_XML,
  [AEAT_UBL.profile]: AEAT_UBL,
  [KSEF_FA3_XML.profile]: KSEF_FA3_XML,
  [XRECHNUNG.profile]: XRECHNUNG,
  [PINT_AE.profile]: PINT_AE,
  [ESLOG.profile]: ESLOG,
  [PINT_AUNZ.profile]: PINT_AUNZ,
  [PINT_SG.profile]: PINT_SG,
  [PINT_JP.profile]: PINT_JP,
};

/**
 * The format of a profile, or the refusal that names what is missing: no
 * profile in the pack (`no_einvoicing_profile`), or a profile no brick of this
 * release writes (`format_without_brick`).
 */
export function einvoiceFormat(profile: string | null | undefined): EinvoiceFormat {
  if (profile === null || profile === undefined || profile.trim() === '') {
    throw new BooksError(
      'no_einvoicing_profile: the country pack of this company declares no e-invoicing profile, so there is no format to issue in.',
      { hint: 'A pack says which profile its companies issue in, in its einvoicing section; describe_pack (ekwo pack describe) shows it.' },
    );
  }
  const format = EINVOICE_FORMATS[profile];
  if (format === undefined) {
    throw new BooksError(
      `format_without_brick: the country pack of this company issues in ${profile}, and no brick of packages/formats/ writes ${profile} yet. ` +
        `This release writes ${Object.keys(EINVOICE_FORMATS).join(' and ')}; a file in one of those is not a ${profile} file, and none is written in its place.`,
    );
  }
  return format;
}

/**
 * The account a document asks to be paid into (EN 16931 BT-84) and its
 * scheme: `payee_account_scheme` and `payee_account_identifier` where the
 * schema has them, `payee_iban` — an IBAN by its name — where it does not.
 * Never an IBAN by default when the header named another scheme.
 */
export function payeeAccount(header: Record<string, unknown>): { scheme: string; value: string } | null {
  const value = text(header['payee_account_identifier']);
  if (value !== null) return { scheme: text(header['payee_account_scheme']) ?? 'account-number', value };
  const iban = text(header['payee_iban']);
  return iban === null ? null : { scheme: 'iban', value: iban };
}
