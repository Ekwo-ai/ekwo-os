-- Ekwo OS — the lines of the invoices and credit notes, as rows a reporting
-- tool reads.
--
-- `reporting_documents` gave a BI tool each invoice and credit note, with what
-- is left to pay on it. A sales dashboard asks one level down: what was sold,
-- of which product, to which customer, at which price — and a purchasing one
-- the same of what was bought. The entry knows the account, the document its
-- total; only the line knows the product, the quantity and the price.
--
-- **One question, one answer.** `reporting_document_lines` reads the lines of
-- the documents `reporting_documents` holds, and those alone: posted invoices
-- and credit notes, sales and purchases. Summed over a document,
-- `amount_untaxed` is that document's `amount_untaxed`. A section or a note is
-- not a row: it carries no amount. Amounts are in the document's currency,
-- as on `reporting_documents`, whose `exchange_rate` turns them into the
-- company's.
--
-- **Which companies.** As every reporting view: those of the live keys issued
-- for the login that reads it (`reporting_companies()`), here holding
-- `documents.read`, the capability the policies of `documents` and
-- `document_lines` ask. A contact's name needs `contacts.read`, a product's
-- code and name `products.read`, a tax's code `settings.read`, as the policies
-- of those tables ask; the account is its identifier, joined to
-- `reporting_accounts`.
--
-- Additive: one view and its grants. Nothing else changes.

create view ekwo.reporting_document_lines
  with (security_barrier = true) as
select l.id                     as document_line_id,
       l.document_id,
       l.company_id,
       co.name                  as company_name,
       case when d.doc_type in ('sale_invoice', 'sale_credit_note') then 'sale'
            else 'purchase' end as side,
       d.doc_type::text         as document_type,
       d.number                 as document_number,
       d.document_date,
       d.accounting_date,
       d.contact_id,
       ct.name                  as contact_name,
       l.sequence               as line_sequence,
       l.name                   as line_name,
       l.product_id,
       p.code                   as product_code,
       p.name                   as product_name,
       l.quantity,
       l.unit_code,
       l.unit_price,
       l.discount_percent,
       l.amount_untaxed,
       d.currency_code,
       co.currency_code         as company_currency_code,
       d.exchange_rate,
       l.account_id,
       l.tax_id,
       t.code                   as tax_code,
       l.vat_category::text     as vat_category,
       l.vat_rate
  from ekwo.document_lines l
  join ekwo.documents d on d.id = l.document_id
  join ekwo.companies co on co.id = l.company_id
  left join ekwo.contacts ct
         on ct.id = d.contact_id
        and ct.company_id = any ((select ekwo.reporting_companies('contacts.read'))::uuid[])
  left join ekwo.products p
         on p.id = l.product_id
        and p.company_id = any ((select ekwo.reporting_companies('products.read'))::uuid[])
  left join ekwo.taxes t
         on t.id = l.tax_id
        and t.company_id = any ((select ekwo.reporting_companies('settings.read'))::uuid[])
 where l.line_type = 'product'
   and d.state = 'posted'
   and d.doc_type in ('sale_invoice', 'sale_credit_note', 'purchase_invoice', 'purchase_credit_note')
   and l.company_id = any ((select ekwo.reporting_companies('documents.read'))::uuid[]);

comment on view ekwo.reporting_document_lines is
  'One row per line of a posted invoice or credit note, the documents reporting_documents holds (document_id), sections and notes left out. Amounts are in the document''s currency (currency_code), exchange_rate turns them into the company''s; summed over a document, amount_untaxed is the document''s amount_untaxed. A credit note''s lines are positive, as the credit note is: subtract them by document_type. account_id joins reporting_accounts. Rows of the companies where a key issued for the reading login holds documents.read (reporting_companies()); contact_name needs contacts.read, product_code and product_name products.read, tax_code settings.read.';

revoke all on table ekwo.reporting_document_lines from public, anon, authenticated, service_role;
grant select on table ekwo.reporting_document_lines to ekwo_reporting;
