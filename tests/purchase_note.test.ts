import type { PGlite } from '@electric-sql/pglite';
import { ENGLISH_LABELS } from '@ekwo-ai/invoice-formats/invoice-pdf';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderDocumentPdf, type DocumentPdf } from '../packages/core/src/index.js';
import { leafAccount } from '../modules/corporate-tax/tests/helpers.js';
import { seller, standardTaxOf, type Seller } from '../modules/einvoicing/tests/helpers.js';
import type { Pack } from '../packages/cli/src/index.js';
import { pdfText } from '../packages/formats/invoice-formats/invoice-pdf/test/pdf-text.js';
import { freshDatabase, one } from './helpers/db.js';
import { packWhere } from './helpers/packs.js';

/**
 * The purchase note: the PDF of a purchase whose supplier issues no invoice.
 *
 * What the page says is the brick's, tested in its package. Here is which
 * purchase gets one, read from the books: no number of the supplier's, no VAT
 * number on its contact, and no tax that applies — charged or
 * self-assessed — and into which account it says the supplier is paid.
 *
 * The pack is whichever one books a purchase at zero and another under a tax
 * the buyer owes; every code comes from it.
 */

type PackTax = Pack['taxes'][number];

const purchaseTax = (pack: Pack, test: (tax: PackTax) => boolean): PackTax | undefined =>
  pack.taxes.find((tax) => tax.scope === 'purchase' && tax.amount_type === 'percent' && tax.valid_to === null && !tax.price_include && test(tax));
const atZero = (pack: Pack): PackTax | undefined => purchaseTax(pack, (tax) => tax.rate === 0 && tax.treatment === 'exempt');
const charged = (pack: Pack): PackTax | undefined => purchaseTax(pack, (tax) => tax.rate > 0 && tax.treatment === 'domestic');
const selfAssessed = (pack: Pack): PackTax | undefined => purchaseTax(pack, (tax) => tax.rate > 0 && tax.treatment === 'domestic_reverse_charge');

const pack = packWhere(
  'books a purchase at zero, one that charges tax and one the buyer owes the tax of',
  (p) => standardTaxOf(p) !== undefined && atZero(p) !== undefined && charged(p) !== undefined && selfAssessed(p) !== undefined,
);

const SUPPLIER_ACCOUNT = 'BE68539007547034';
const COMPANY_ACCOUNT = 'GB82WEST12345698765432';

let db: PGlite;
let s: Seller;

async function supplier(input: { vat?: string; iban?: string | null } = {}): Promise<string> {
  const { id } = await one<{ id: string }>(
    db,
    `insert into contacts (company_id, name, contact_type, is_company, country, tax_number, iban)
     values ($1, 'Invented Producer', 'supplier', false, $2, $3, $4) returning id`,
    [s.companyId, pack.manifest.country, input.vat ?? null, input.iban === undefined ? SUPPLIER_ACCOUNT : input.iban],
  );
  return id;
}

interface Purchase {
  contactId?: string;
  docType?: string;
  /** A code of the pack, or null for a line under no tax. */
  tax?: string | null;
  supplierReference?: string;
  account?: string;
  price?: string;
  post?: boolean;
}

async function purchase(input: Purchase = {}): Promise<string> {
  const { id } = await one<{ id: string }>(
    db,
    `insert into documents (company_id, doc_type, contact_id, document_date, due_date, supplier_reference, payee_iban)
     values ($1, $2, $3, '2026-06-15', '2026-07-15', $4, $5) returning id`,
    [s.companyId, input.docType ?? 'purchase_invoice', input.contactId ?? (await supplier()), input.supplierReference ?? null, input.account ?? null],
  );
  await db.query(
    `insert into document_lines (document_id, company_id, sequence, name, quantity, unit_price, tax_id, account_id)
     values ($1, $2, 10, 'Surplus of June', 1, $5::numeric, (select id from taxes where company_id = $2 and code = $3),
             account_id_by_code($2, $4))`,
    [id, s.companyId, input.tax === undefined ? atZero(pack)!.code : input.tax, leafAccount(pack, 'expense'), input.price ?? '42.00'],
  );
  if (input.post !== false) await db.query(`select post_document($1)`, [id]);
  return id;
}

const render = (documentId: string, factur_x?: boolean): Promise<DocumentPdf> =>
  renderDocumentPdf(s.backend, { document_id: documentId, factur_x, labels: ENGLISH_LABELS });

/** What a reader of the PDF extracts, without its spaces: an IBAN is printed in groups. */
const printed = async (documentId: string): Promise<string> => (await pdfText((await render(documentId)).file)).flat().join('\n').replace(/[ \u00a0]/g, '');
const words = (text: string): string => text.replace(/ /g, '');

beforeAll(async () => {
  db = await freshDatabase();
  s = await seller(db, pack, 'Demo Community', { enable: false });
  await db.query(
    `with account as (
       insert into bank_accounts (company_id, name, iban, currency_code)
       select $1, 'Own account', $2, currency_code from companies where id = $1 returning id)
     update companies set default_bank_account_id = (select id from account) where id = $1`,
    [s.companyId, COMPANY_ACCOUNT],
  );
}, 300_000);

afterAll(async () => {
  await db?.close();
});

describe('a purchase whose supplier issues no invoice', () => {
  it.each([
    ['at zero', () => atZero(pack)!.code],
    ['under no tax', () => null],
  ])('is a purchase note, booked %s', async (_, tax) => {
    const documentId = await purchase({ tax: tax() });
    const rendered = await render(documentId);
    expect(rendered).toMatchObject({ doc_type: 'purchase_invoice', state: 'posted', factur_x: null, verification_url: null });
    expect(rendered.number).not.toBeNull();
    expect(rendered.title).toBe(`${ENGLISH_LABELS.purchaseNote} ${rendered.number}`);
    const page = await printed(documentId);
    expect(page).toContain(words(ENGLISH_LABELS.notAnInvoice));
    expect(page).toContain('InventedProducer');
    expect(page).not.toContain(words(ENGLISH_LABELS.taxSummary));
  });

  it('is a draft before it is posted, and a correction when it credits', async () => {
    expect((await render(await purchase({ post: false }))).title).toBe(ENGLISH_LABELS.draftPurchaseNote);
    expect((await render(await purchase({ docType: 'purchase_credit_note' }))).title).toMatch(new RegExp(`^${ENGLISH_LABELS.purchaseNoteCorrection} `));
  });

  it('pays the supplier into the account of the document, else of its contact, never the company\'s', async () => {
    const ofContact = await printed(await purchase());
    expect(ofContact).toContain(SUPPLIER_ACCOUNT);
    expect(ofContact).not.toContain(COMPANY_ACCOUNT);
    const ofDocument = await printed(await purchase({ account: 'DE89370400440532013000' }));
    expect(ofDocument).toContain('DE89370400440532013000');
    expect(ofDocument).not.toContain(SUPPLIER_ACCOUNT);
    const none = await printed(await purchase({ contactId: await supplier({ iban: null }) }));
    expect(none).not.toContain(COMPANY_ACCOUNT);
    expect(none).not.toContain('IBAN');
  });
});

describe('a purchase that gets no purchase note', () => {
  it('was invoiced by its supplier', async () => {
    await expect(render(await purchase({ supplierReference: 'F-2026-7' }))).rejects.toThrow(/^supplier_already_invoiced:/);
  });

  it('is from a supplier who holds a VAT number', async () => {
    const contactId = await supplier({ vat: `${pack.manifest.country}888888888` });
    await expect(render(await purchase({ contactId }))).rejects.toThrow(/^supplier_has_vat_number:/);
    // A company without the module einvoicing invoices nobody, whatever its supplier agreed to.
    await db.query(
      `insert into contact_tax_certificates (company_id, contact_id, kind, reference, valid_from) values ($1, $2, 'self_billing_agreement', 'A-1', '2026-01-01')`,
      [s.companyId, contactId],
    );
    await expect(render(await purchase({ contactId }))).rejects.toThrow(/^supplier_has_vat_number:/);
  });

  it('is booked under a tax, charged by the supplier or owed by the buyer', async () => {
    for (const tax of [charged(pack)!, selfAssessed(pack)!]) {
      await expect(render(await purchase({ tax: tax.code })), tax.code).rejects.toThrow(/^taxed_purchase_note:/);
      // A tax too small to be a cent is still one.
      await expect(render(await purchase({ tax: tax.code, price: '0.01' })), tax.code).rejects.toThrow(/^taxed_purchase_note:/);
    }
  });

  it('is asked as a Factur-X invoice, or is an order', async () => {
    await expect(render(await purchase(), true)).rejects.toThrow(/^document_not_a_sale:/);
    await expect(render(await purchase({ docType: 'purchase_order', post: false }))).rejects.toThrow(/^invoice_pdf_unrenderable: not_a_sale_document:/);
  });
});
