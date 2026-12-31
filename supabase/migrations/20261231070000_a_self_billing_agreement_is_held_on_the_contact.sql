-- Ekwo OS — a self-billing agreement is held on the contact.
--
-- A buyer may issue the invoice of its supplier itself, where the two agreed
-- on it beforehand. The books had no place for that agreement, so nothing
-- could ask for it before the invoice left.
--
-- An agreement is what a certificate already is here: a paper of a contact,
-- with a reference, a first day and, where it has one, a last day. So it is a
-- row of `contact_tax_certificates` of another kind, not a table of its own:
--
--   1. `contact_tax_certificates.kind`: `buyer_certificate`, what every row
--      was until now, or `self_billing_agreement`.
--   2. `buyer_certificate_for()` reads the first kind only: an agreement with
--      a supplier never stands for the certificate a sale depends on.
--
-- What an agreement must contain, and how the supplier accepts each invoice,
-- is the law of the country and the text of the agreement: nothing here reads
-- it. Who asks for one is the `einvoicing` module, when it keeps the
-- electronic invoice of a purchase. Additive.

alter table ekwo.contact_tax_certificates
  add column kind text not null default 'buyer_certificate',
  add constraint contact_tax_certificates_kind_check
    check (kind in ('buyer_certificate', 'self_billing_agreement')),
  add constraint contact_tax_certificates_agreement_territory
    check (kind = 'buyer_certificate' or territory_code is null);

comment on column ekwo.contact_tax_certificates.kind is
  'What the paper is. buyer_certificate: a certificate a buyer handed over, which a sale under a tax conditioned on one depends on. self_billing_agreement: the prior agreement by which a supplier lets the company issue its invoices, without which the einvoicing module keeps no electronic invoice of a purchase from it; it names no territory.';
comment on table ekwo.contact_tax_certificates is
  'A paper of a contact a tax rule depends on, by kind. A certificate a buyer handed the company, which a tax conditioned on buyer_certificate (tax_templates.conditions) depends on: a resale certificate, an exemption certificate, a declaration of intent; post_document() refuses a sale invoice under such a tax unless its contact holds one valid on the document''s date (no_buyer_certificate). Or the agreement by which a supplier lets the company issue its invoices (self_billing_agreement). The paper itself is an attachment; what it must contain is in the law, and nothing here reads it.';
comment on column ekwo.contact_tax_certificates.contact_id is
  'The buyer who handed the certificate over, or the supplier who agreed. A merge of contacts moves it to the contact kept, as every row that names a contact.';

create or replace function ekwo.buyer_certificate_for(p_document_id uuid)
returns ekwo.contact_tax_certificates
language sql
stable
set search_path = ekwo, pg_temp
as $$
  select c.*
    from ekwo.documents d
    join ekwo.contact_tax_certificates c
      on c.company_id = d.company_id
     and c.contact_id = d.contact_id
   where d.id = p_document_id
     and c.kind = 'buyer_certificate'
     and c.valid_from <= d.document_date
     and (c.valid_to is null or c.valid_to >= d.document_date)
     and (c.territory_code is null
          or ekwo.territory_within(ekwo.document_territory(d.id, 'supply'), c.territory_code))
   order by c.valid_from desc, c.created_at desc
   limit 1;
$$;

comment on function ekwo.buyer_certificate_for(uuid) is
  'The buyer''s certificate of contact_tax_certificates (kind buyer_certificate) that covers a document: handed over by its contact, valid on its document_date, and either naming no territory or one the place of supply (document_territory(..., ''supply'')) lies inside. The most recent when several do; null when none does.';
