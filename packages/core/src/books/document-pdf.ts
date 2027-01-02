/**
 * The PDF of a sale invoice or credit note, for every surface at once — and
 * of a purchase, as the invoice the company issues in the name of its
 * supplier or as the purchase note of a supplier who issues none.
 *
 * The command line (`ekwo doc pdf`) and the MCP server (`render_invoice_pdf`)
 * call this with their own `Backend`, acting as the person signed in. It reads
 * the four views a document is printed from — `document_header`,
 * `document_line_items`, `document_tax_summary`, `document_legal_mentions` —
 * and hands the rows to `@ekwo-ai/invoice-formats/invoice-pdf`, which renders them and knows
 * nothing of a database. Here is what only a client can do: read the views,
 * fetch the logo the company names by URL, apply the accent colour and the
 * side of the logo the company chose, and, when asked, write the CII of
 * the same document with the Factur-X adapter of the e-invoicing formats and
 * embed it, so that the PDF is a Factur-X invoice.
 *
 * Where the country has a fiscalisation regime and the document was
 * validated by the authority, or has its fiscal record in the chain, the PDF
 * carries the QR code of its verification link and what the pack says to
 * print beside it: `readVerification()` reads both from the `einvoicing`
 * module, and the brick draws them without knowing any authority.
 *
 * Nothing is recorded. A posted document reproduces from the books; the copy
 * that was sent to a customer is another thing, and keeping it is not done
 * here.
 */

import { embedFacturX } from '@ekwo-ai/invoice-formats/factur-x/pdf';
import {
  EKWO_CREDIT,
  ENGLISH_LABELS,
  forLanguage,
  InvoicePdfError,
  renderFacturXPdf,
  renderInvoicePdf,
  type DocumentHeaderRow,
  type DocumentLegalMentionRow,
  type DocumentLineRow,
  type DocumentTaxRow,
  type InvoiceLabels,
  type InvoicePdfInput,
  type InvoiceTheme,
  type InvoiceVerification,
  type PageSize,
  type QrErrorCorrection,
} from '@ekwo-ai/invoice-formats/invoice-pdf';
import { fiscalRegime, type ClearancePrinted, type FiscalRegime } from '../einvoicing/fiscalisation.js';
import { EINVOICE_FORMATS, type EinvoiceViolation } from '../einvoicing/formats.js';
import { precedingOf, readEinvoiceSource, supplierAccountOf } from '../einvoicing/issue.js';
import { BooksError, backendSupports, type Backend, type Row } from './backend.js';
import { onlyVisible } from './shared.js';

/** Every column of `document_header`, dates and figures as the text the database holds. */
const HEADER = [
  'document_id', 'company_id', 'doc_type', 'state', 'payment_state', 'number', 'supplier_reference',
  'document_date::text', 'accounting_date::text', 'due_date::text', 'delivery_date::text', 'currency_code',
  'amount_untaxed::text', 'amount_tax::text', 'amount_total::text', 'amount_paid::text', 'amount_residual::text',
  'payment_terms', 'payment_means_code', 'payment_reference', 'buyer_reference', 'order_reference',
  'contract_reference', 'project_reference', 'note', 'payee_iban', 'payee_bic',
  'payee_account_scheme', 'payee_account_identifier',
  'seller_name', 'seller_legal_name', 'seller_legal_form', 'seller_vat_number', 'seller_registration_number',
  'seller_address_line1', 'seller_address_line2', 'seller_postal_code', 'seller_city', 'seller_country',
  'seller_region', 'seller_email', 'seller_phone', 'seller_website', 'seller_logo_url',
  'seller_share_capital::text', 'seller_share_capital_currency', 'seller_activity_code', 'seller_activity_scheme',
  'document_template',
  'buyer_id', 'buyer_name', 'buyer_vat_number', 'buyer_registration_number', 'buyer_address_line1',
  'buyer_address_line2', 'buyer_postal_code', 'buyer_city', 'buyer_country', 'buyer_region', 'buyer_email',
  'country', 'number_format', 'numbering_gapless', 'legal_payment_days', 'late_payment_reference', 'tax_point_rule',
  'einvoice_profile', 'einvoice_mandatory_from::text', 'party_scheme', 'vat_scheme',
  'language', 'tax_point_date::text', 'delivery_address_line1', 'delivery_postal_code', 'delivery_city',
  'delivery_country', 'seller_peppol_scheme', 'seller_peppol_identifier', 'buyer_peppol_scheme',
  'buyer_peppol_identifier',
];

/** Every column of `document_line_items`. */
const LINES = [
  'document_line_id', 'document_id', 'company_id', 'sequence', 'line_type', 'item_name', 'item_description',
  'seller_item_identifier', 'product_id', 'product_kind', 'quantity::text', 'unit_code', 'unit_price::text',
  'discount_percent::text', 'amount_untaxed::text', 'tax_id', 'vat_category', 'vat_rate::text', 'account_id',
  'tax_treatment', 'tax_exemption_code', 'tax_cash_basis', 'unit_price_includes_tax', 'amount_incl_tax::text',
];

/** Every column of `document_tax_summary`. */
const TAXES = [
  'document_id', 'company_id', 'doc_type', 'tax_id', 'tax_code', 'tax_name', 'vat_category', 'tax_rate::text',
  'base_amount::text', 'tax_amount::text', 'tax_charged::text', 'exemption_code', 'exemption_reason',
  'legal_reference',
];

/** Every column of `document_legal_mentions`. */
const MENTIONS = [
  'document_id', 'company_id', 'country', 'code', 'applies_when', 'language', 'text', 'text_i18n', 'sequence',
  'legal_reference',
];

/** The four views of one document, and the document it corrects, which no view carries. */
export async function readDocumentForPdf(
  backend: Backend,
  documentId: string,
): Promise<Omit<InvoicePdfInput, 'logo'>> {
  const header = onlyVisible(
    await backend.select<Row>({
      table: 'document_header',
      columns: HEADER,
      where: [{ column: 'document_id', op: 'eq', value: documentId }],
    }),
    `document ${documentId}`,
  );
  const where = [{ column: 'document_id', op: 'eq' as const, value: documentId }];
  const [lines, taxes, mentions, corrects] = await Promise.all([
    backend.select<Row>({ table: 'document_line_items', columns: LINES, where, order: [{ column: 'sequence' }] }),
    backend.select<Row>({ table: 'document_tax_summary', columns: TAXES, where, order: [{ column: 'tax_code' }] }),
    backend.select<Row>({
      table: 'document_legal_mentions',
      columns: MENTIONS,
      where,
      order: [{ column: 'sequence' }, { column: 'code' }],
    }),
    backend.select<{ reversed_document_id: string | null }>({
      table: 'documents',
      columns: ['reversed_document_id'],
      where: [{ column: 'id', op: 'eq', value: documentId }],
    }),
  ]);
  return {
    header: header as unknown as DocumentHeaderRow,
    lines: lines as unknown as DocumentLineRow[],
    taxes: taxes as unknown as DocumentTaxRow[],
    mentions: mentions as unknown as DocumentLegalMentionRow[],
    preceding: await precedingOf(backend, corrects[0]?.reversed_document_id ?? null),
  };
}

/**
 * The accent colour, the side of the logo and the typeface the company chose,
 * as the brick's theme; a column left null keeps the brick's default.
 */
export async function readInvoiceTheme(backend: Backend, companyId: string): Promise<InvoiceTheme> {
  const [company] = await backend.select<Row>({
    table: 'companies',
    columns: ['invoice_accent_color', 'invoice_logo_position', 'invoice_typeface'],
    where: [{ column: 'id', op: 'eq', value: companyId }],
  });
  const accent = company?.['invoice_accent_color'];
  const side = company?.['invoice_logo_position'];
  const typeface = company?.['invoice_typeface'];
  return {
    ...(typeof accent === 'string' ? { accent } : {}),
    ...(side === 'left' || side === 'right' ? { logoPosition: side } : {}),
    ...(typeface === 'classic' || typeface === 'elegant' ? { typeface } : {}),
  };
}

/** Every word of the invoice layout, by key: what a pack may name for the PDF to print. */
export const INVOICE_LABEL_KEYS: readonly string[] = Object.keys(ENGLISH_LABELS).filter((key) => key !== 'units');

/**
 * The words of an invoice the law of the document's country names, in the
 * document's language (`country_defaults.invoice_labels`), or nothing where
 * the pack names none in it — or where the schema is older than the column.
 * They go over the words of the layout, so the order is the pack's word, then
 * the layout's for the language, then English.
 */
async function readCountryLabels(
  backend: Backend,
  country: unknown,
  language: unknown,
): Promise<Partial<InvoiceLabels>> {
  if (typeof country !== 'string' || country === '') return {};
  if (!(await backendSupports(backend, 'invoice_labels_by_pack'))) return {};
  const rows = await backend.select<{ invoice_labels: Record<string, Partial<InvoiceLabels>> | null }>({
    table: 'country_defaults',
    columns: ['invoice_labels'],
    where: [{ column: 'country', op: 'eq', value: country }],
  });
  return forLanguage(rows[0]?.invoice_labels ?? {}, typeof language === 'string' ? language : null)?.value ?? {};
}

/** The module that keeps the validations and the fiscal records, by its code. */
const EINVOICING = 'einvoicing';

/** What an invoice prints of its validation where the pack says nothing more: the layout's own words. */
const DEFAULT_PRINTED: ClearancePrinted = {
  heading: 'clearanceVerification',
  fields: [
    { field: 'identifier', label: 'clearanceIdentifier' },
    { field: 'validated_at', label: 'clearanceValidatedAt' },
  ],
};

const MOMENTS = new Set(['validated_at', 'submitted_at']);
const LEVELS = new Set(['L', 'M', 'Q', 'H']);

/** How the pack draws the QR code: its level, its size and its quiet zone, where it prescribes them. */
function qrOf(regime: FiscalRegime): Pick<InvoiceVerification, 'errorCorrection' | 'sizeMm' | 'quietZoneMm'> {
  const qr = regime.qr;
  if (qr === null) return {};
  const quiet = qr.quiet_zone_mm?.recommended ?? qr.quiet_zone_mm?.min;
  return {
    ...(LEVELS.has(qr.error_correction) ? { errorCorrection: qr.error_correction as QrErrorCorrection } : {}),
    ...(Number.isFinite(qr.size_mm?.min) ? { sizeMm: qr.size_mm.min } : {}),
    ...(quiet === undefined || quiet === null ? {} : { quietZoneMm: quiet }),
  };
}

/**
 * What the PDF of a document prints of its verification by the tax
 * authority, or null where there is none to print: the company does not use
 * the `einvoicing` module, its country has no regime, or the document has no
 * link to print yet.
 *
 * Under a clearance regime, the latest submission of the document, once
 * validated with a link: the QR code of the link and the columns the pack's
 * `clearance.printed` names. Under a chained regime, the document's latest
 * record in the chain, where it is the record of its issue: the QR code of
 * the link the brick computed, the words the pack's `qr.label` prescribes and
 * the mention of the mode the record was sent in. Nothing is computed here
 * that the books did not record.
 */
export async function readVerification(backend: Backend, documentId: string, companyId: string): Promise<InvoiceVerification | null> {
  const [enabled] = await backend.rpc<unknown>('module_enabled', { p_company_id: companyId, p_code: EINVOICING });
  if (enabled !== true) return null;
  const regime = await fiscalRegime(backend, companyId);
  if (regime === null) return null;
  const where = [{ column: 'document_id', op: 'eq' as const, value: documentId }];

  if (regime.kind === 'clearance') {
    const [latest] = await backend.select<Row>({
      schema: EINVOICING,
      table: 'clearances',
      columns: ['state', 'identifier', 'validated_at::text', 'reference', 'submitted_at::text', 'verification_url'],
      where,
      order: [{ column: 'attempt', ascending: false }],
      limit: 1,
    });
    const url = latest?.['verification_url'];
    if (latest === undefined || latest['state'] !== 'validated' || typeof url !== 'string' || url === '') return null;
    const printed = regime.clearance?.printed ?? DEFAULT_PRINTED;
    return {
      url,
      heading: printed.heading ?? null,
      fields: printed.fields
        .filter((entry) => latest[entry.field] !== null && latest[entry.field] !== undefined)
        .map((entry) => ({
          label: entry.label,
          value: String(latest[entry.field]),
          kind: MOMENTS.has(entry.field) ? ('datetime' as const) : ('text' as const),
        })),
      ...qrOf(regime),
    };
  }

  if (regime.hash !== null) {
    const [latest] = await backend.select<Row>({
      schema: EINVOICING,
      table: 'fiscal_chain',
      columns: ['kind', 'mode', 'verification_url'],
      where,
      order: [{ column: 'recorded_at', ascending: false }, { column: 'seq', ascending: false }],
      limit: 1,
    });
    const url = latest?.['verification_url'];
    if (latest === undefined || latest['kind'] !== 'alta' || typeof url !== 'string' || url === '') return null;
    const mode = String(latest['mode']);
    return {
      url,
      heading: regime.qr?.label ?? null,
      notes: regime.mention.filter((entry) => entry.modes.length === 0 || (entry.modes as string[]).includes(mode)).map((entry) => entry.text),
      ...qrOf(regime),
    };
  }
  return null;
}

/** What a logo fetch may be handed: the global `fetch`, or a test's. */
export type LogoFetch = (url: string, init: { signal: AbortSignal; redirect: 'follow' | 'error' }) => Promise<{
  ok: boolean;
  status: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

const LOGO_MAX_BYTES = 2 * 1024 * 1024;
const LOGO_TIMEOUT_MS = 10_000;

/**
 * Why a logo URL is not fetched, or null when it may be. Only `http` and
 * `https`, and never a host that names this machine or a private network: the
 * URL is a value a member of the company typed, and the server that fetches it
 * may be somebody else's.
 */
export function logoUrlRefusal(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'it is not a URL';
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return `${parsed.protocol} is not http or https`;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return `${host} is a local name`;
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4 !== null) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) {
      return `${host} is a private or local address`;
    }
  }
  if (host.includes(':') && (host === '::1' || host === '::' || /^f[cd]/.test(host) || /^fe[89ab]/.test(host) || host.startsWith('::ffff:'))) {
    return `${host} is a private or local address`;
  }
  return null;
}

/**
 * The bytes of the logo at `url`, or why there are none. A logo that cannot be
 * had is not a reason to refuse an invoice: the PDF is rendered with the
 * company's name instead, and the reason is said.
 */
export async function fetchLogo(url: string, fetchImpl: LogoFetch): Promise<{ bytes: Uint8Array } | { skipped: string }> {
  const refusal = logoUrlRefusal(url);
  if (refusal !== null) return { skipped: `the logo URL is not fetched: ${refusal}` };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOGO_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, { signal: controller.signal, redirect: 'error' });
    if (!response.ok) return { skipped: `the logo URL answered ${response.status}` };
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > LOGO_MAX_BYTES) return { skipped: `the logo is ${bytes.byteLength} bytes, over ${LOGO_MAX_BYTES}` };
    const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    if (!png && !jpeg) return { skipped: 'the logo is neither a PNG nor a JPEG' };
    return { bytes };
  } catch (error) {
    return { skipped: `the logo could not be fetched: ${error instanceof Error ? error.message : String(error)}` };
  } finally {
    clearTimeout(timer);
  }
}

export interface DocumentPdfArgs {
  document_id: string;
  /** Embed the CII of the document (Factur-X, EN 16931 profile): the PDF becomes a PDF/A-3 Factur-X invoice. */
  factur_x?: boolean | undefined;
  page_size?: PageSize | undefined;
  /**
   * Words over the set `@ekwo-ai/invoice-formats/invoice-pdf` carries for the document's
   * language, and over the words the country's pack names in it.
   */
  labels?: Partial<InvoiceLabels> | undefined;
}

export interface DocumentPdf {
  document_id: string;
  doc_type: string;
  number: string | null;
  state: string | null;
  language: string | null;
  /** The language the words of the layout were printed in: the document's, or `en` where no set of words exists for it yet. */
  labels_language: string;
  /**
   * The words printed as the law of the document's country names them
   * (`documents.invoice_labels` of its pack, in the document's language), by
   * key of the layout. Empty where the pack names none in that language.
   */
  pack_labels: string[];
  filename: string;
  title: string;
  media_type: 'application/pdf';
  byte_size: number;
  page_count: number;
  /** `embedded`, `none` (the company names no logo), or why the one it names was not used. */
  logo: string;
  /** The link the QR code of the authority's verification encodes, or null where the PDF carries none. */
  verification_url: string | null;
  /** Null without --factur-x; otherwise the rules of EN 16931 the embedded XML breaks, as the e-invoicing adapter names them. */
  factur_x: { profile: 'en16931'; violations: EinvoiceViolation[] } | null;
  file: Uint8Array;
}

const isPurchase = (header: DocumentHeaderRow): boolean => header.doc_type === 'purchase_invoice' || header.doc_type === 'purchase_credit_note';

const held = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';

/**
 * A purchase as the piece the company writes for it, which is refused by name
 * where the supplier gave it a number of its own (`supplier_reference`): the
 * supplier has issued its piece. Where the supplier agreed to have the company
 * invoice in its name, it is that invoice, with its taxes and the mentions the
 * country requires, and the page says so; otherwise a purchase note.
 *
 * The account printed is the supplier's: the header gives the company's
 * own where the document names none.
 */
async function asPurchase(backend: Backend, input: InvoicePdfInput, documentId: string): Promise<InvoicePdfInput> {
  const { header } = input;
  const what = `${header.doc_type} ${header.number ?? documentId}`;
  if (held(header.supplier_reference)) {
    throw new BooksError(
      `supplier_already_invoiced: ${what} carries the number ${String(header.supplier_reference)} its supplier gave it, so the supplier has issued its piece and none is written beside it.`,
    );
  }
  const selfBilled = await agreedToSelfBilling(backend, documentId, String(header.company_id));
  if (!selfBilled) assertPurchaseNote(input, what);
  const account = await supplierAccountOf(backend, documentId);
  return {
    ...input,
    header: {
      ...header,
      payee_iban: account?.iban ?? null,
      payee_bic: account?.bic ?? null,
      payee_account_scheme: null,
      payee_account_identifier: account?.account ?? null,
    },
    ...(selfBilled ? { selfBilled } : { mentions: [] }),
  };
}

/**
 * Whether the supplier of a purchase agreed to have the company invoice it, on
 * the day that counts: `einvoicing.check_self_billing()` says so, here as for
 * the electronic invoice. Without the module, or on a schema that holds no
 * agreement, nobody did. Any other refusal of the function is the caller's.
 */
async function agreedToSelfBilling(backend: Backend, documentId: string, companyId: string): Promise<boolean> {
  if (!(await backendSupports(backend, 'self_billing_agreements'))) return false;
  const [enabled] = await backend.rpc<unknown>('module_enabled', { p_company_id: companyId, p_code: EINVOICING });
  if (enabled !== true) return false;
  try {
    await backend.rpcVoid('check_self_billing', { p_document_id: documentId }, EINVOICING);
    return true;
  } catch (error) {
    if (error instanceof BooksError && error.message.startsWith('self_billing_agreement_missing:')) return false;
    throw error;
  }
}

/**
 * Refuses a purchase that gets no purchase note: the piece the company hands a
 * supplier who issues no invoice — a private person who sells it something. It
 * is not an invoice, so it is refused, by name, wherever an invoice is the piece:
 *
 *   - the supplier holds a VAT number: it invoices, or agrees to have the
 *     company invoice in its name;
 *   - a tax applies to a line, charged or self-assessed: its rate is not
 *     zero. An exempt line is at zero, and one under no tax has no rate. The
 *     amount is not read: on a small purchase it may round to zero.
 *
 * Whether a supplier without a VAT number ought to have one is not known
 * here. The mentions are those of an invoice, and are left out.
 */
function assertPurchaseNote({ header, taxes }: InvoicePdfInput, what: string): void {
  if (held(header.buyer_vat_number)) {
    throw new BooksError(
      `supplier_has_vat_number: the supplier of ${what} holds the VAT number ${String(header.buyer_vat_number)}, and a purchase note is for a supplier who issues no invoice.`,
      { hint: 'The supplier invoices; or, where it agreed to have the company invoice in its name, the agreement is recorded on the contact (ekwo contact certificate add --kind self_billing_agreement, with the module einvoicing enabled) and this renders that invoice.' },
    );
  }
  const taxed = taxes.find((tax) => /[1-9]/.test(String(tax.tax_rate ?? '')));
  if (taxed !== undefined) {
    throw new BooksError(
      `taxed_purchase_note: ${what} is booked under ${String(taxed.tax_code)}, which applies a tax, and a purchase note states none.`,
      { hint: 'A purchase from a supplier who charges no tax is booked under a tax of the pack at zero, or under none.' },
    );
  }
}

/**
 * Renders the PDF of a sale invoice or credit note from the views, and
 * records nothing; a purchase is rendered as the invoice the company issues in
 * the name of its supplier, as a purchase note, or refused (`asPurchase`). With `factur_x`, the document must be a posted sale, or a
 * posted purchase the company invoices in the name of its supplier: the
 * CII is written from the books by the same adapter `einvoicing` uses, its
 * broken rules are returned, and the XML is embedded all the same — a check
 * that found something, which the caller reports.
 */
export async function renderDocumentPdf(
  backend: Backend,
  args: DocumentPdfArgs,
  deps: { fetch?: LogoFetch | undefined } = {},
): Promise<DocumentPdf> {
  const read: InvoicePdfInput = await readDocumentForPdf(backend, args.document_id);
  const purchase = isPurchase(read.header);
  const input = purchase ? await asPurchase(backend, read, args.document_id) : read;
  if (purchase && input.selfBilled !== true && args.factur_x === true) {
    throw new BooksError(
      `document_not_a_sale: ${read.header.doc_type} ${read.header.number ?? args.document_id} is rendered as a purchase note, which is not an invoice and carries no Factur-X.`,
      { hint: 'Without --factur-x the purchase note is rendered.' },
    );
  }
  const { header } = input;

  let logo = 'none';
  const url = typeof header.seller_logo_url === 'string' ? header.seller_logo_url.trim() : '';
  if (url !== '') {
    if (deps.fetch === undefined) logo = 'the logo URL is not fetched: no fetch was given';
    else {
      const fetched = await fetchLogo(url, deps.fetch);
      if ('bytes' in fetched) {
        input.logo = fetched.bytes;
        logo = 'embedded';
      } else logo = fetched.skipped;
    }
  }

  const verification = purchase ? null : await readVerification(backend, args.document_id, String(header.company_id));
  if (verification !== null) input.verification = verification;

  const countryLabels = await readCountryLabels(backend, header.country, header.language);
  const labels = { ...countryLabels, ...args.labels };
  const options = {
    theme: await readInvoiceTheme(backend, String(header.company_id)),
    ...(args.page_size === undefined ? {} : { pageSize: args.page_size }),
    ...(Object.keys(labels).length === 0 ? {} : { labels }),
    producer: '@ekwo-ai/core',
    credit: EKWO_CREDIT,
  };

  let factur: DocumentPdf['factur_x'] = null;
  let rendered;
  try {
    if (args.factur_x === true) {
      if (header.state !== 'posted') {
        throw new BooksError(
          `document_not_posted: ${String(header.doc_type)} ${String(header.number ?? args.document_id)} is ${String(header.state)}, and a Factur-X invoice is written from a posted document only.`,
          { hint: 'post_document (ekwo post <document>) books it; without --factur-x the PDF of a draft is rendered and titled as one.' },
        );
      }
      const format = EINVOICE_FORMATS['factur-x-en16931'];
      if (format === undefined) throw new BooksError('format_without_brick: no brick writes factur-x-en16931 in this release.');
      const source = await readEinvoiceSource(backend, args.document_id);
      const writer = purchase ? format.selfBilling : format;
      if (writer === undefined) throw new BooksError('format_without_self_billing: no brick writes a self-billed invoice in factur-x-en16931 in this release.');
      const written = writer.write(purchase ? { ...source, supplierAccount: await supplierAccountOf(backend, args.document_id) } : source);
      factur = { profile: 'en16931', violations: written.violations };
      rendered = await renderFacturXPdf(input, { ...options, xml: written.content, profile: 'en16931', embed: embedFacturX });
    } else {
      rendered = await renderInvoicePdf(input, options);
    }
  } catch (error) {
    if (error instanceof InvoicePdfError) {
      throw new BooksError(`invoice_pdf_unrenderable: ${error.message}`);
    }
    throw error;
  }

  return {
    document_id: args.document_id,
    doc_type: String(header.doc_type),
    number: (header.number as string | null | undefined) ?? null,
    state: (header.state as string | null | undefined) ?? null,
    language: (header.language as string | null | undefined) ?? null,
    labels_language: rendered.labelsLanguage,
    pack_labels: Object.keys(countryLabels).sort(),
    filename: rendered.filename,
    title: rendered.title,
    media_type: 'application/pdf',
    byte_size: rendered.file.byteLength,
    page_count: rendered.pageCount,
    logo,
    verification_url: verification?.url ?? null,
    factur_x: factur,
    file: rendered.file,
  };
}
