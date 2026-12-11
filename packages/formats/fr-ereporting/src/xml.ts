/**
 * The XML of flow 10, in the order of `ereporting.xsd` and the schemas it
 * imports. The root `Report` is in no namespace, and the schemas it imports
 * declare their elements locally without `elementFormDefault`, so every
 * element of the file is unqualified: the file carries no namespace at all.
 *
 * An empty optional term is left out; an empty mandatory term is written
 * empty, so that the file says what it was given and the violations say
 * what is missing.
 */

import { EREPORTING_PROFILE, PLATFORM_ROLE, PLATFORM_SCHEME, SIREN_SCHEME, TAX_CURRENCY } from './codes.js';
import type { DailyPaymentsModel, DailyTransactionsModel, InvoiceModel, PartyModel, PaymentInvoiceModel, ReceivedModel, ReportModel } from './report.js';

export function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

interface Element {
  name: string;
  attributes: Record<string, string | null>;
  children: Element[] | null;
  text: string;
}

type Node = Element | null;

function el(name: string, content: Node | Node[], attributes: Record<string, string | null> = {}): Element {
  const children = (Array.isArray(content) ? content : [content]).filter((c): c is Element => c !== null);
  return { name, attributes, children, text: '' };
}

/** A leaf with text. */
const leaf = (name: string, value: string | null, attributes: Record<string, string | null> = {}): Element => ({ name, attributes, children: null, text: value ?? '' });
/** A leaf left out when it has no value. */
const optional = (name: string, value: string | null): Node => (value === null || value === '' ? null : leaf(name, value));

/** Two spaces a level, one element a line: a file a person can read and a diff can show. */
function serialise(node: Element, depth = 0): string {
  const pad = '  '.repeat(depth);
  const attrs = Object.entries(node.attributes)
    .filter(([, v]) => v !== null)
    .map(([k, v]) => ` ${k}="${escapeXml(v as string)}"`)
    .join('');
  if (node.children === null) return `${pad}<${node.name}${attrs}>${escapeXml(node.text)}</${node.name}>\n`;
  return `${pad}<${node.name}${attrs}>\n${node.children.map((c) => serialise(c, depth + 1)).join('')}${pad}</${node.name}>\n`;
}

function party(name: 'Seller' | 'Buyer', model: PartyModel): Element {
  return el(name, [
    leaf('CompanyId', model.id, { schemeId: model.scheme ?? '' }),
    model.vat === null ? null : leaf('TaxRegistrationId', model.vat, { qualifyingId: 'VAT' }),
    model.country === null ? null : el('PostalAddress', leaf('CountryId', model.country)),
  ]);
}

function invoice(model: InvoiceModel): Element {
  return el('Invoice', [
    leaf('ID', model.id),
    leaf('IssueDate', model.issueDate),
    leaf('TypeCode', model.typeCode),
    leaf('CurrencyCode', model.currency),
    optional('DueDate', model.dueDate),
    el('BusinessProcess', [leaf('ID', model.process), leaf('TypeID', EREPORTING_PROFILE)]),
    model.referenced === null ? null : el('ReferencedDocument', [leaf('ID', model.referenced.id), optional('IssueDate', model.referenced.issueDate)]),
    party('Seller', model.seller),
    party('Buyer', model.buyer),
    el('MonetaryTotal', [leaf('TaxExclusiveAmount', model.taxExclusive), leaf('TaxAmount', model.taxAmount, { CurrencyCode: TAX_CURRENCY })]),
    ...model.subtotals.map((s) =>
      el('TaxSubTotal', [
        leaf('TaxableAmount', s.taxable),
        leaf('TaxAmount', s.tax),
        el('TaxCategory', [optional('Code', s.category), leaf('Percent', s.percent), optional('TaxExemptionReason', s.exemptionReason), optional('TaxExemptionReasonCode', s.exemptionCode)]),
      ]),
    ),
  ]);
}

function transactions(model: DailyTransactionsModel): Element {
  return el('Transactions', [
    leaf('Date', model.date),
    leaf('TransactionsCurrency', model.currency),
    leaf('CategoryCode', model.category),
    leaf('TaxExclusiveAmount', model.taxExclusive),
    leaf('TaxTotal', model.taxTotal),
    leaf('TransactionsCount', String(model.count)),
    ...model.subtotals.map((s) => el('TaxSubtotal', [leaf('TaxPercent', s.percent), leaf('TaxableAmount', s.taxable), leaf('TaxTotal', s.tax)])),
  ]);
}

const received = (s: ReceivedModel): Element => el('SubTotals', [leaf('TaxPercent', s.percent), leaf('CurrencyCode', s.currency), leaf('Amount', s.amount)]);

function paymentInvoice(model: PaymentInvoiceModel): Element {
  return el('Invoice', [leaf('InvoiceID', model.id), leaf('IssueDate', model.issueDate), el('Payment', [leaf('Date', model.date), ...model.subtotals.map(received)])]);
}

function dailyPayments(model: DailyPaymentsModel): Element {
  return el('Transactions', el('Payment', [leaf('Date', model.date), ...model.subtotals.map(received)]));
}

/** The file of one model, as text, with its declaration. */
export function writeReport(model: ReportModel): string {
  const period = el('ReportPeriod', [leaf('StartDate', model.period.start), leaf('EndDate', model.period.end)]);
  const document = el('ReportDocument', [
    leaf('Id', model.id),
    el('IssueDateTime', leaf('DateTimeString', model.issuedAt)),
    leaf('TypeCode', model.typeCode),
    el('Sender', [leaf('Id', model.sender?.id ?? null, { schemeId: PLATFORM_SCHEME }), leaf('Name', model.sender?.name ?? null), leaf('RoleCode', PLATFORM_ROLE)]),
    el('Issuer', [leaf('Id', model.issuer.id, { schemeId: SIREN_SCHEME }), leaf('Name', model.issuer.name), leaf('RoleCode', model.role)]),
  ]);
  const body =
    model.data === 'transactions'
      ? el('TransactionsReport', [period, ...model.invoices.map(invoice), ...model.daily.map(transactions)])
      : el('PaymentsReport', [period, ...model.paymentInvoices.map(paymentInvoice), ...model.dailyPayments.map(dailyPayments)]);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${serialise(el('Report', [document, body]))}`;
}
