import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  generateSelfBilling,
  type DocumentLineRow,
  type DocumentTaxRow,
  type SelfBillingHeaderRow,
} from '@ekwo-ai/invoice-formats/peppol-self-billing';
import { freshDatabase, one, rows } from './helpers/db.js';
import { newCompany } from './helpers/factory.js';
import { packWhere } from './helpers/packs.js';

/**
 * Where a posted purchase and the invoice its buyer issues meet: a purchase
 * booked by `post_document()`, read through the three views and nothing else,
 * then the brick. The one thing the views cannot say is the account of the
 * supplier — `document_header` gives the company's own where the document
 * names none — and this is where that is seen on real rows.
 *
 * A pack that issues in Peppol BIS Billing 3.0 and whose golden year buys
 * something at a positive rate is enough: the brick names no country.
 */

const pack = packWhere(
  'declares the profile peppol-bis-3, and buys with tax in its golden year',
  (each) =>
    each.documents.einvoice_profile === 'peppol-bis-3' &&
    (each.golden?.documents.some((document) => document.type === 'purchase_invoice' && document.lines.every((line) => line.tax !== null)) ?? false),
);

describe('a purchase of the books, as Peppol BIS Self-Billing 3.0', () => {
  const golden = pack.golden as NonNullable<typeof pack.golden>;
  const model = golden.documents.find(
    (document) => document.type === 'purchase_invoice' && document.lines.every((line) => line.tax !== null),
  ) as (typeof golden.documents)[number];
  let db: PGlite;
  let companyId: string;

  beforeAll(async () => {
    db = await freshDatabase();
    ({ companyId } = await newCompany(db, {
      country: pack.manifest.country,
      chart: golden.chart,
      language: golden.language,
      fiscalYear: golden.fiscalYear,
    }));
    await db.query(
      `update companies
          set legal_name = 'Demo Community', tax_number = $2, address_line1 = 'Invented Street 1', postal_code = '1000',
              city = 'Demo City', peppol_scheme = '0088', peppol_identifier = '5412345000020'
        where id = $1`,
      [companyId, `${pack.manifest.country}999999999`],
    );
    // The company is paid into an account of its own, which is not the supplier's.
    await db.query(
      `with account as (
         insert into bank_accounts (company_id, name, iban, currency_code)
         select $1, 'Own account', 'GB82WEST12345698765432', currency_code from companies where id = $1
         returning id)
       update companies set default_bank_account_id = (select id from account) where id = $1`,
      [companyId],
    );
  }, 300_000);

  afterAll(async () => {
    await db?.close();
  });

  async function purchase(docType: 'purchase_invoice' | 'purchase_credit_note'): Promise<{
    header: SelfBillingHeaderRow;
    lines: DocumentLineRow[];
    taxes: DocumentTaxRow[];
  }> {
    const supplier = await one<{ id: string }>(
      db,
      `insert into contacts (company_id, name, contact_type, country, tax_number, address_line1, postal_code, city, peppol_scheme, peppol_identifier)
       values ($1, 'Demo Producer', 'supplier', $2, $3, 'Invented Avenue 2', '2000', 'Demo Town', '0088', '5412345000013')
       returning id`,
      [companyId, pack.manifest.country, `${pack.manifest.country}888888888`],
    );
    const document = await one<{ id: string }>(
      db,
      `insert into documents (company_id, doc_type, contact_id, document_date, due_date, buyer_reference, payment_means_code)
       values ($1, $2, $3, $4::date, $4::date + 30, 'Agreement 12', '30') returning id`,
      [companyId, docType, supplier.id, model.date],
    );
    for (const [index, line] of model.lines.entries()) {
      await db.query(
        `insert into document_lines (document_id, company_id, sequence, name, quantity, unit_price, discount_percent, tax_id, account_id)
         values ($1, $2, $3, $4, 3, 33.33, 12.5, (select id from taxes where company_id = $2 and code = $5), account_id_by_code($2, $6))`,
        [document.id, companyId, (index + 1) * 10, line.name, line.tax, line.account],
      );
    }
    await db.query(`select post_document($1)`, [document.id]);
    return {
      header: await one<SelfBillingHeaderRow>(
        db,
        `select h.*, h.document_date::text as document_date, h.due_date::text as due_date,
                h.delivery_date::text as delivery_date, h.tax_point_date::text as tax_point_date
           from document_header h where h.document_id = $1`,
        [document.id],
      ),
      lines: await rows<DocumentLineRow>(db, `select * from document_line_items where document_id = $1 order by sequence`, [document.id]),
      taxes: await rows<DocumentTaxRow>(db, `select * from document_tax_summary where document_id = $1 order by tax_code`, [document.id]),
    };
  }

  const supplierAccount = { account: 'BE68 5390 0754 7034' };

  it('is written with nothing wrong in it, the supplier in its place and the figures as posted', async () => {
    const read = await purchase('purchase_invoice');
    const { file, violations } = generateSelfBilling(read, { supplierAccount });
    expect(violations).toEqual([]);
    expect(file).toContain('<cbc:InvoiceTypeCode>389</cbc:InvoiceTypeCode>');
    expect(file).toContain(`<cbc:ID>${read.header.number}</cbc:ID>`);

    const [supplier, customer] = ['Supplier', 'Customer'].map(
      (who) => new RegExp(`<cac:Accounting${who}Party>[\\s\\S]*?</cac:Accounting${who}Party>`).exec(file)?.[0] ?? '',
    );
    expect(supplier).toContain('Demo Producer');
    expect(supplier).toContain('5412345000013');
    expect(customer).toContain('Demo Community');
    expect(customer).toContain('5412345000020');

    const total = (element: string): number => Number(new RegExp(`<cbc:${element} currencyID="[A-Z]{3}">([0-9.]+)<`).exec(file)?.[1]);
    expect(total('TaxExclusiveAmount')).toBe(Number(read.header.amount_untaxed));
    expect(total('TaxInclusiveAmount')).toBe(Number(read.header.amount_total));
    expect(total('TaxInclusiveAmount')).toBeGreaterThan(0);
  });

  it('never carries the account of the company, which is what the header gives', async () => {
    const read = await purchase('purchase_invoice');
    expect(read.header.payee_iban).toBe('GB82WEST12345698765432');
    const { file, violations } = generateSelfBilling(read);
    expect(file).not.toContain('GB82WEST12345698765432');
    expect(violations.map((each) => each.code)).toEqual(['BR-61']);
  });

  it('is a self-billed credit note where the purchase is one', async () => {
    const { file, violations } = generateSelfBilling(await purchase('purchase_credit_note'), { supplierAccount });
    expect(violations).toEqual([]);
    expect(file).toContain('<cbc:CreditNoteTypeCode>261</cbc:CreditNoteTypeCode>');
  });
});
