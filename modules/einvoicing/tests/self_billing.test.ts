import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDocument,
  einvoiceChecksum,
  issueEinvoice,
  recordTaxCertificate,
  renderDocumentPdf,
  validateEinvoice,
  type Backend,
  type EinvoiceTransport,
} from '@ekwo-ai/core';
import { readCii } from '@ekwo-ai/invoice-formats/factur-x';
import { extractFacturX } from '@ekwo-ai/invoice-formats/factur-x/pdf';
import { ENGLISH_LABELS } from '@ekwo-ai/invoice-formats/invoice-pdf';
import { pdfText } from '../../../packages/formats/invoice-formats/invoice-pdf/test/pdf-text.js';
import { asUser, EVERY_FEATURE_SINCE, expectError, freshDatabase, one } from '../../../tests/helpers/db.js';
import { backendFor } from '../../../tests/mcp/helpers.js';
import { leafAccount } from '../../corporate-tax/tests/helpers.js';
import { packIssuing, sale, seller, type Seller } from './helpers.js';

// The invoice a buyer issues in the name of its supplier: a posted purchase,
// issued only where the supplier agreed to it beforehand and did not invoice
// it already. What the file says is the brick's, held to the published
// verdicts in its own package; here is whether the company may issue it, who
// it goes to, and which account it asks to be paid into.
//
// No country is named: the companies are of the first pack that declares each
// profile, and the purchase is booked at that pack's own purchase tax.

const PEPPOL = 'peppol-bis-3';
const FACTUR_X = 'factur-x-en16931';
/** A profile whose brick writes no invoice a buyer issues. */
const SALES_ONLY = 'xrechnung';

/** Where the supplier is paid, and where the company is: neither may stand for the other. */
const SUPPLIER_ACCOUNT = 'BE68539007547034';
const COMPANY_ACCOUNT = 'GB82WEST12345698765432';

let db: PGlite;
let buyer: Seller;
let backend: Backend;
let suppliers = 0;

/** A supplier the network reaches, paid into an account of its own. */
async function supplier(s: Seller = buyer): Promise<string> {
  suppliers += 1;
  const { id } = await one<{ id: string }>(
    db,
    `insert into contacts (company_id, name, contact_type, country, tax_number, address_line1, postal_code, city,
                           peppol_scheme, peppol_identifier, iban)
     values ($1, $2, 'supplier', $3, $4, 'Invented Avenue 2', '2000', 'Demo Town', '0088', '5412345000013', $5)
     returning id`,
    [s.companyId, `Demo Producer ${suppliers}`, s.pack.manifest.country, `${s.pack.manifest.country}888888888`, SUPPLIER_ACCOUNT],
  );
  return id;
}

const agree = (contactId: string, from: string, to?: string, s: Seller = buyer): Promise<unknown> =>
  recordTaxCertificate(s === buyer ? backend : backendFor(db, s.accountantId), {
    company_id: s.companyId,
    contact_id: contactId,
    kind: 'self_billing_agreement',
    reference: 'AGREEMENT-12',
    valid_from: from,
    ...(to === undefined ? {} : { valid_to: to }),
  });

interface Purchase {
  s?: Seller;
  docType?: 'purchase_invoice' | 'purchase_credit_note';
  date?: string;
  supplierReference?: string;
  account?: string;
  credits?: string;
  post?: boolean;
  /** Booked under a tax the buyer owes, instead of one its supplier charges. */
  owed?: boolean;
}

async function purchase(contactId: string, input: Purchase = {}): Promise<string> {
  const s = input.s ?? buyer;
  const tax = s.pack.taxes.find(
    (each) =>
      each.scope === 'purchase' && each.amount_type === 'percent' && each.valid_to === null && !each.price_include &&
      (input.owed === true
        ? each.treatment === 'domestic_reverse_charge' && each.rate > 0
        : each.treatment === 'domestic' && each.rate > 0 && each.vat_category === 'S'),
  );
  if (tax === undefined) throw new Error(`packs/${s.pack.slug} has no such tax on a domestic purchase`);
  const { id } = await one<{ id: string }>(
    db,
    `insert into documents (company_id, doc_type, contact_id, document_date, due_date, buyer_reference,
                            payment_means_code, supplier_reference, payee_iban, reversed_document_id)
     values ($1, $2, $3, $4::date, $4::date + 30, 'Agreement 12', '30', $5, $6, $7) returning id`,
    [
      s.companyId, input.docType ?? 'purchase_invoice', contactId, input.date ?? '2026-06-15',
      input.supplierReference ?? null, input.account ?? null, input.credits ?? null,
    ],
  );
  await db.query(
    `insert into document_lines (document_id, company_id, sequence, name, quantity, unit_price, tax_id, account_id)
     values ($1, $2, 10, 'Surplus of June', 3, 33.33, (select id from taxes where company_id = $2 and code = $3),
             account_id_by_code($2, $4))`,
    [id, s.companyId, tax.code, leafAccount(s.pack, 'expense')],
  );
  if (input.post !== false) await db.query(`select post_document($1)`, [id]);
  return id;
}

const issues = async (documentId: string): Promise<number> =>
  (await one<{ n: number }>(db, `select count(*)::int as n from einvoicing.issues where document_id = $1`, [documentId])).n;

let ownVersion: string;

beforeAll(async () => {
  db = await freshDatabase();
  buyer = await seller(db, packIssuing(PEPPOL), 'Demo Community');
  await db.query(
    `with account as (
       insert into bank_accounts (company_id, name, iban, currency_code)
       select $1, 'Own account', $2, currency_code from companies where id = $1 returning id)
     update companies set default_bank_account_id = (select id from account) where id = $1`,
    [buyer.companyId, COMPANY_ACCOUNT],
  );
  // Until the release that brings agreements redefines ekwo_schema_version(),
  // this database says the version it will be.
  ownVersion = (
    await one<{ definition: string }>(db, `select pg_get_functiondef('ekwo.ekwo_schema_version()'::regprocedure) as definition`)
  ).definition;
  await db.query(
    `create or replace function ekwo.ekwo_schema_version() returns text language sql immutable as $$ select '${EVERY_FEATURE_SINCE}'::text $$`,
  );
  backend = backendFor(db, buyer.accountantId);
}, 300_000);

afterAll(async () => {
  await db?.close();
});

describe('a purchase its supplier agreed to have invoiced', () => {
  it('is issued in Peppol BIS Self-Billing 3.0, and kept under the profile of the pack', async () => {
    const contactId = await supplier();
    await agree(contactId, '2026-01-01');
    const documentId = await purchase(contactId);
    const issued = await issueEinvoice(backend, { document_id: documentId, include_file: true });
    expect(issued['violations']).toEqual([]);
    expect(issued['issue']).toMatchObject({
      profile: PEPPOL,
      brick: '@ekwo-ai/invoice-formats/peppol-self-billing',
      specification: expect.stringContaining(':selfbilling:3.0'),
      sendable: true,
    });
    expect(issued['file']).toContain('<cbc:InvoiceTypeCode>389</cbc:InvoiceTypeCode>');
    // The same books, the same file, one issue.
    await issueEinvoice(backend, { document_id: documentId });
    expect(await issues(documentId)).toBe(1);
  });

  it('is sent from the company to its supplier', async () => {
    const contactId = await supplier();
    await agree(contactId, '2026-01-01');
    const seen: unknown[] = [];
    const transport: EinvoiceTransport = {
      channel: 'service',
      service: 'A transport of the test',
      send: async (_file, envelope) => {
        seen.push([envelope.sender, envelope.recipient]);
        return { reference: 'T-1' };
      },
      status: async () => ({ state: 'submitted' }),
      receive: async () => [],
      lookup: async () => ({ reachable: true }),
    };
    const sent = await issueEinvoice(backend, { document_id: await purchase(contactId), send: true }, transport);
    expect(sent['transmission']).toMatchObject({ state: 'submitted', reference: 'T-1' });
    expect(seen).toEqual([[{ scheme: '0088', id: '5412345000020' }, { scheme: '0088', id: '5412345000013' }]]);
  });

  it('pays the supplier into the account of the document, else of its contact, never the company\'s', async () => {
    const contactId = await supplier();
    await agree(contactId, '2026-01-01');
    const file = async (input: Purchase): Promise<string> =>
      String((await validateEinvoice(backend, { document_id: await purchase(contactId, input), include_file: true }))['file']);
    const ofContact = await file({});
    expect(ofContact).toContain(SUPPLIER_ACCOUNT);
    expect(ofContact).not.toContain(COMPANY_ACCOUNT);
    const ofDocument = await file({ account: 'DE89370400440532013000' });
    expect(ofDocument).toContain('DE89370400440532013000');
    expect(ofDocument).not.toContain(SUPPLIER_ACCOUNT);

    await db.query(`update contacts set iban = null, account_scheme = null, account_identifier = null where id = $1`, [contactId]);
    const none = await validateEinvoice(backend, { document_id: await purchase(contactId), include_file: true });
    expect(none['file']).not.toContain(COMPANY_ACCOUNT);
    expect((none['violations'] as { code: string }[]).map((each) => each.code)).toEqual(['BR-61']);
  });

  it('is corrected by a credit note after the agreement ended, read on the date of the invoice', async () => {
    const contactId = await supplier();
    await agree(contactId, '2026-01-01', '2026-06-30');
    const invoice = await purchase(contactId, { date: '2026-06-15' });
    const note = await purchase(contactId, { docType: 'purchase_credit_note', date: '2026-07-10', credits: invoice });
    const issued = await issueEinvoice(backend, { document_id: note, include_file: true });
    expect(issued['violations']).toEqual([]);
    expect(issued['file']).toContain('<cbc:CreditNoteTypeCode>261</cbc:CreditNoteTypeCode>');
    // One that credits nothing has only its own date.
    const alone = await purchase(contactId, { docType: 'purchase_credit_note', date: '2026-07-10' });
    await expect(issueEinvoice(backend, { document_id: alone })).rejects.toThrow(/^self_billing_agreement_missing:/);
  });
});

describe('the PDF of a purchase', () => {
  /** What a reader extracts, without its spaces: an IBAN is printed in groups. */
  const page = async (documentId: string) => {
    const rendered = await renderDocumentPdf(backend, { document_id: documentId, labels: ENGLISH_LABELS });
    return { rendered, text: (await pdfText(rendered.file)).flat().join('\n').replace(/[ \u00a0]/g, '') };
  };

  it('is the invoice the supplier agreed to, with its tax and the supplier\'s account', async () => {
    const contactId = await supplier();
    await agree(contactId, '2026-01-01');
    const { rendered, text } = await page(await purchase(contactId));
    expect(rendered.title).toBe(`${ENGLISH_LABELS.invoice} ${rendered.number}`);
    expect(text).toContain('Self-billing');
    expect(text).toContain('Taxsummary');
    expect(text).toContain(`${buyer.pack.manifest.country}888888888`);
    expect(text).toContain(SUPPLIER_ACCOUNT);
    expect(text).not.toContain(COMPANY_ACCOUNT);
    // A draft is shown as one; the electronic invoice asks for a posted document.
    expect((await page(await purchase(contactId, { post: false }))).rendered.title).toBe(ENGLISH_LABELS.draftInvoice);
  });

  it('says why no tax is charged where the buyer owes it', async () => {
    const contactId = await supplier();
    await agree(contactId, '2026-01-01');
    const documentId = await purchase(contactId, { owed: true });
    const { mention } = await one<{ mention: string }>(
      db, `select text as mention from document_legal_mentions where document_id = $1 and applies_when = 'reverse_charge'`, [documentId],
    );
    const { rate } = await one<{ rate: number }>(db, `select tax_rate::float8 as rate from document_tax_summary where document_id = $1`, [documentId]);
    const { text } = await page(documentId);
    expect(text.replace(/\n/g, '')).toContain(mention.replace(/\s/g, ''));
    expect(text.split('\n')).not.toContain(`${rate}%`);
  });

  it('is a credit note after the agreement ended, read on the date of the invoice', async () => {
    const contactId = await supplier();
    await agree(contactId, '2026-01-01', '2026-06-30');
    const invoice = await purchase(contactId, { date: '2026-06-15' });
    const note = await purchase(contactId, { docType: 'purchase_credit_note', date: '2026-07-10', credits: invoice });
    expect((await page(note)).rendered.title).toMatch(new RegExp(`^${ENGLISH_LABELS.creditNote} `));
  });

  it('is refused without an agreement, and where the supplier invoiced', async () => {
    const contactId = await supplier();
    await expect(page(await purchase(contactId))).rejects.toThrow(/^supplier_has_vat_number:/);
    await agree(contactId, '2026-01-01');
    await expect(page(await purchase(contactId, { supplierReference: 'F-2026-7' }))).rejects.toThrow(/^supplier_already_invoiced:/);
  });

  it('carries its Factur-X, once it is posted', async () => {
    const contactId = await supplier();
    await agree(contactId, '2026-01-01');
    const pdf = (documentId: string) => renderDocumentPdf(backend, { document_id: documentId, factur_x: true });
    const rendered = await pdf(await purchase(contactId));
    expect(rendered.factur_x).toEqual({ profile: 'en16931', violations: [] });
    const carried = await extractFacturX(rendered.file);
    expect(readCii(carried!.xml).invoice).toMatchObject({ typeCode: '389', number: rendered.number });
    await expect(pdf(await purchase(contactId, { post: false }))).rejects.toThrow(/^document_not_posted:/);
  });
});

describe('a purchase issued in Factur-X', () => {
  let platform: Seller;
  let contactId: string;
  const written = async (input: Purchase = {}): Promise<Record<string, unknown>> =>
    validateEinvoice(backendFor(db, platform.accountantId), { document_id: await purchase(contactId, { s: platform, ...input }), include_file: true });

  beforeAll(async () => {
    platform = await seller(db, packIssuing(FACTUR_X), 'Demo Platform');
    await db.query(
      `with account as (
         insert into bank_accounts (company_id, name, iban, currency_code)
         select $1, 'Own account', $2, currency_code from companies where id = $1 returning id)
       update companies set default_bank_account_id = (select id from account) where id = $1`,
      [platform.companyId, COMPANY_ACCOUNT],
    );
    contactId = await supplier(platform);
    await agree(contactId, '2026-01-01', '2026-06-30', platform);
  });

  it('names the supplier as the seller, the company as the buyer, and the supplier\'s account', async () => {
    const answer = await written();
    expect(answer['violations']).toEqual([]);
    expect(answer['filename']).toMatch(/^self-billed-invoice-.*\.cii\.xml$/);
    const { invoice } = readCii(String(answer['file']));
    const country = platform.pack.manifest.country;
    expect(invoice).toMatchObject({
      kind: 'invoice',
      typeCode: '389',
      seller: { vatId: `${country}888888888` },
      buyer: { name: 'Demo Platform', vatId: `${country}999999999` },
    });
    expect(answer['file']).toContain(SUPPLIER_ACCOUNT);
    expect(answer['file']).not.toContain(COMPANY_ACCOUNT);
  });

  it('is a credit note of its own type, which names the invoice it credits', async () => {
    const invoice = await purchase(contactId, { s: platform });
    const { number } = await one<{ number: string }>(db, `select number from documents where id = $1`, [invoice]);
    const answer = await written({ docType: 'purchase_credit_note', date: '2026-07-10', credits: invoice });
    expect(answer['violations']).toEqual([]);
    expect(readCii(String(answer['file'])).invoice).toMatchObject({ kind: 'credit_note', typeCode: '261' });
    expect(answer['file']).toContain(`<ram:IssuerAssignedID>${number}</ram:IssuerAssignedID>`);
  });

  it('charges nothing where the buyer owes the tax, and says why', async () => {
    const answer = await written({ owed: true });
    expect(answer['violations']).toEqual([]);
    expect(answer['file']).toContain('<ram:CategoryCode>AE</ram:CategoryCode>');
    expect(answer['file']).toContain('<ram:TaxTotalAmount currencyID="EUR">0.00</ram:TaxTotalAmount>');
  });

  it('asks to be paid into no account where the books hold none of the supplier\'s', async () => {
    await db.query(`update contacts set iban = null, account_scheme = null, account_identifier = null where id = $1`, [contactId]);
    const answer = await written();
    expect(answer['file']).not.toContain(COMPANY_ACCOUNT);
    expect((answer['violations'] as { code: string }[]).map((each) => each.code)).toEqual(['BR-61']);
  });
});

describe('a purchase this company may not issue', () => {
  const refused = async (documentId: string, name: RegExp): Promise<void> => {
    await expect(validateEinvoice(backend, { document_id: documentId })).rejects.toThrow(name);
    await expect(issueEinvoice(backend, { document_id: documentId })).rejects.toThrow(name);
    // The database says so itself, to a client that skips the core.
    const direct = await asUser(db, buyer.accountantId, () =>
      expectError(db, `select einvoicing.record_issue($1, $2, 'brick', null, 'f.xml', 'application/xml', 'x', $3)`, [
        documentId, PEPPOL, einvoiceChecksum('x'),
      ]),
    );
    expect(direct).toMatch(name);
    expect(await issues(documentId)).toBe(0);
  };

  it('has no agreement, or one that does not hold on its date', async () => {
    const contactId = await supplier();
    await refused(await purchase(contactId), /^self_billing_agreement_missing:/);
    await agree(contactId, '2026-01-01', '2026-06-14');
    await agree(contactId, '2026-06-16');
    await refused(await purchase(contactId), /^self_billing_agreement_missing:/);
    await agree(contactId, '2026-06-15', '2026-06-15');
    expect((await validateEinvoice(backend, { document_id: await purchase(contactId) }))['sendable']).toBe(true);
  });

  it('is not covered by the agreement of another supplier, nor by a certificate', async () => {
    const [contactId, other] = [await supplier(), await supplier()];
    await agree(other, '2026-01-01');
    await recordTaxCertificate(backend, { company_id: buyer.companyId, contact_id: contactId, reference: 'EXAMPLE-0001', valid_from: '2026-01-01' });
    await refused(await purchase(contactId), /^self_billing_agreement_missing:/);
  });

  it('was invoiced by its supplier already', async () => {
    const contactId = await supplier();
    await agree(contactId, '2026-01-01');
    await refused(await purchase(contactId, { supplierReference: 'F-2026-7' }), /^supplier_already_invoiced:/);
  });

  it('is a draft, or not a purchase', async () => {
    const contactId = await supplier();
    await agree(contactId, '2026-01-01');
    await refused(await purchase(contactId, { post: false }), /^document_not_posted:/);
    const order = (await createDocument(backend, {
      company_id: buyer.companyId, doc_type: 'purchase_order', contact_id: contactId, document_date: '2026-06-15',
      lines: [{ name: 'Surplus', quantity: '1', unit_price: '10.00' }],
    })) as { document: { id: string } };
    await refused(order.document.id, /^document_not_a_sale:/);
    expect(await expectError(db, `select einvoicing.check_self_billing($1)`, [await sale(db, buyer)])).toMatch(/^document_not_a_purchase:/);
  });

  it('is issued in a profile no brick writes a self-billed invoice in', async () => {
    const other = await seller(db, packIssuing(SALES_ONLY), 'Platform Community');
    const contactId = await supplier(other);
    await agree(contactId, '2026-01-01', undefined, other);
    await expect(validateEinvoice(backendFor(db, other.accountantId), { document_id: await purchase(contactId, { s: other }) })).rejects.toThrow(/^format_without_self_billing:/);
  });

  it('is asked of a schema that holds no agreement', async () => {
    const contactId = await supplier();
    const documentId = await purchase(contactId);
    const now = `select pg_get_functiondef('ekwo.ekwo_schema_version()'::regprocedure) as definition`;
    const { definition } = await one<{ definition: string }>(db, now);
    await db.query(ownVersion.replace(/'\d+\.\d+\.\d+'/, `'0.38.0'`));
    try {
      const older = backendFor(db, buyer.accountantId);
      await expect(validateEinvoice(older, { document_id: documentId })).rejects.toThrow(/^schema_too_old_for:/);
    } finally {
      await db.query(definition);
    }
  });
});
