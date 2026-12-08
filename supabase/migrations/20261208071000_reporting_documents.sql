-- Ekwo OS — the invoices and credit notes, as rows a reporting tool reads.
--
-- `20261207160216_reporting_views` gave a BI tool the lines of the books. A
-- controller's next question is about the documents behind them: what each
-- customer was invoiced, what each supplier billed, and what is still left to
-- pay on each invoice. The lines answer the first two by account; only the
-- document knows its due date and what remains to pay on it.
--
-- **One question, one answer.** `reporting_documents` reads `documents` with
-- the filter `owed_on_documents()` reads it with: posted, of a company the
-- login was given. Summed over the invoices whose `payment_state` is
-- `not_paid` or `partially_paid`, side by side and currency by currency,
-- `amount_residual` is that function's `owed` — the figure the screens and
-- the MCP tool of the same name give. A draft is not there, nor a cancelled
-- document: neither is in the books.
--
-- **Which companies.** As every reporting view: those of the live keys issued
-- for the login that reads it (`reporting_companies()`), here holding
-- `documents.read`, the capability the policy of `documents` asks; a
-- contact's name needs `contacts.read`, as `reporting_entry_lines` asks.
--
-- Additive: one view and its grants. Nothing else changes.

create view ekwo.reporting_documents
  with (security_barrier = true) as
select d.id                     as document_id,
       d.company_id,
       co.name                  as company_name,
       case when d.doc_type in ('sale_invoice', 'sale_credit_note') then 'sale'
            else 'purchase' end as side,
       d.doc_type::text         as document_type,
       d.number                 as document_number,
       d.supplier_reference,
       d.document_date,
       d.accounting_date,
       d.due_date,
       d.contact_id,
       ct.name                  as contact_name,
       d.currency_code,
       co.currency_code         as company_currency_code,
       d.exchange_rate,
       d.amount_untaxed,
       d.amount_tax,
       d.amount_total,
       d.amount_paid,
       d.amount_residual,
       d.payment_state::text    as payment_state,
       d.reversed_document_id   as credited_document_id,
       d.entry_id
  from ekwo.documents d
  join ekwo.companies co on co.id = d.company_id
  left join ekwo.contacts ct
         on ct.id = d.contact_id
        and ct.company_id = any ((select ekwo.reporting_companies('contacts.read'))::uuid[])
 where d.state = 'posted'
   and d.doc_type in ('sale_invoice', 'sale_credit_note', 'purchase_invoice', 'purchase_credit_note')
   and d.company_id = any ((select ekwo.reporting_companies('documents.read'))::uuid[]);

comment on view ekwo.reporting_documents is
  'One row per posted invoice or credit note, sales and purchases (side), drafts and cancelled documents left out. Amounts are in the document''s currency (currency_code); exchange_rate turns them into the company''s (company_currency_code), and the entry it booked is in reporting_entry_lines (entry_id, document_id). amount_residual is what is left to pay: summed over the invoices not_paid or partially_paid, it is owed_on_documents(). credited_document_id is the invoice a credit note names. Rows of the companies where a key issued for the reading login holds documents.read (reporting_companies()); contact_name needs contacts.read.';

revoke all on table ekwo.reporting_documents from public, anon, authenticated, service_role;
grant select on table ekwo.reporting_documents to ekwo_reporting;
