-- Ekwo — the `einvoicing` module, version 1.3.0: self-billing, the invoice a
-- buyer issues in the name of its supplier.
--
-- `record_issue()` kept the file of a posted sale and refused everything else.
-- It now keeps the file of a posted purchase too, where the company may issue
-- it, and `check_self_billing()` is the one place that says whether it may:
--
--   * the supplier agreed to it beforehand: its contact holds a
--     `self_billing_agreement` (`contact_tax_certificates.kind`) valid on the
--     date of the document, or `self_billing_agreement_missing`. A credit
--     note is read on the date of the invoice it credits: an agreement that
--     ended since does not keep a wrong invoice from being corrected;
--   * the supplier did not invoice it already: a purchase that carries the
--     supplier's own number (`supplier_reference`) is an invoice received, or
--     `supplier_already_invoiced`.
--
-- The profile stays the one of the company's pack. Which brick writes a
-- purchase in that profile is a fact about formats, in `@ekwo-ai/core`. A
-- fiscal record and a clearance are still those of a sale alone.
--
-- `check_self_billing()` reads a column of the socle migration 20261231070000,
-- which `ekwo migrate` applies before any module. Names of the socle are
-- written `public.`, as the module's first migrations wrote them; the
-- installer reads the file for the socle's schema of the day.

create or replace function einvoicing.check_self_billing(p_document_id uuid)
returns void
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_doc  public.documents%rowtype;
  v_what text;
  v_day  date;
begin
  select * into v_doc from public.documents d where d.id = p_document_id;
  if not found then
    raise exception 'unknown_document: document % does not exist', p_document_id
      using errcode = 'P0002';
  end if;
  v_what := v_doc.doc_type || ' ' || coalesce(v_doc.number, v_doc.id::text);
  if v_doc.doc_type not in ('purchase_invoice', 'purchase_credit_note') then
    raise exception 'document_not_a_purchase: % is not a purchase invoice or a purchase credit note, and only a purchase is issued by its buyer',
      v_what;
  end if;
  if nullif(btrim(v_doc.supplier_reference), '') is not null then
    raise exception 'supplier_already_invoiced: % carries the number % its supplier gave it, so the supplier has issued it already, and one supply is not invoiced twice',
      v_what, v_doc.supplier_reference;
  end if;

  select coalesce(max(o.document_date), v_doc.document_date) into v_day
    from public.documents o
   where o.id = v_doc.reversed_document_id
     and v_doc.doc_type = 'purchase_credit_note';
  if not exists (
    select 1
      from public.contact_tax_certificates a
     where a.company_id = v_doc.company_id
       and a.contact_id = v_doc.contact_id
       and a.kind = 'self_billing_agreement'
       and a.valid_from <= v_day
       and (a.valid_to is null or a.valid_to >= v_day)
  ) then
    raise exception 'self_billing_agreement_missing: % would be issued by its buyer, and its supplier holds no self-billing agreement valid on %; record the one the two parties signed on the contact (contact_tax_certificates, ekwo contact certificate add --kind self_billing_agreement), or let the supplier invoice',
      v_what, v_day;
  end if;
end;
$$;

comment on function einvoicing.check_self_billing(uuid) is
  'Refuses, by name, a purchase its buyer may not issue in the name of the supplier: a document that is not a purchase invoice or credit note (document_not_a_purchase), one that carries the supplier''s own number (supplier_already_invoiced), one whose contact holds no self_billing_agreement of contact_tax_certificates valid on its date — for a credit note, the date of the invoice it credits (self_billing_agreement_missing). Returns nothing when it may. record_issue() asks it for every purchase; what the agreement says, and the acceptance of each invoice by the supplier, are not read.';

revoke execute on function einvoicing.check_self_billing(uuid) from public, anon;
grant execute on function einvoicing.check_self_billing(uuid) to authenticated, service_role;

create or replace function einvoicing.record_issue(
  p_document_id   uuid,
  p_profile       text,
  p_brick         text,
  p_specification text,
  p_filename      text,
  p_media_type    text,
  p_content       text,
  p_checksum      text,
  p_violations    jsonb default '[]'::jsonb,
  p_artefact      einvoicing.artefact default 'einvoice'
)
returns einvoicing.issues
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_doc      public.documents%rowtype;
  v_what     text;
  v_profile  text;
  v_issue    einvoicing.issues%rowtype;
  v_next     integer;
  v_bad      jsonb;
  v_artefact einvoicing.artefact := coalesce(p_artefact, 'einvoice');
begin
  -- A document of a company the caller may not know of is answered as one
  -- that does not exist, before any capability is asked about it.
  select * into v_doc from public.documents d where d.id = p_document_id;
  if not found or not public.may_know_of_company(v_doc.company_id) then
    raise exception 'unknown_document: document % does not exist', p_document_id
      using errcode = 'P0002';
  end if;
  perform einvoicing.require(v_doc.company_id, 'einvoicing.send', 'issuing an electronic invoice');
  if not public.is_installer() and not public.has_capability(v_doc.company_id, 'documents.read') then
    raise exception 'not_allowed: issuing the electronic invoice of a document needs documents.read'
      using errcode = '42501';
  end if;

  v_what := v_doc.doc_type || ' ' || coalesce(v_doc.number, v_doc.id::text);
  -- A sale is issued by the company as its seller. A purchase is issued by
  -- the company as its buyer, in the name of the supplier, once
  -- check_self_billing() finds nothing against it; the fiscal record of an
  -- issuer is of its sales alone.
  if v_doc.doc_type not in ('sale_invoice', 'sale_credit_note')
     and (v_artefact = 'fiscal_record' or v_doc.doc_type not in ('purchase_invoice', 'purchase_credit_note')) then
    raise exception 'document_not_a_sale: % is not a document this company issues: a sale invoice or a sale credit note, or, under a self-billing agreement, a purchase invoice or a purchase credit note',
      v_what;
  end if;
  if v_doc.state <> 'posted' then
    raise exception 'document_not_posted: % is %, and only a posted document is issued: post it first, and the file says what the books say',
      v_what, v_doc.state;
  end if;

  if v_doc.doc_type in ('purchase_invoice', 'purchase_credit_note') then
    perform einvoicing.check_self_billing(p_document_id);
  end if;

  if v_artefact = 'fiscal_record' then
    -- The file of a fiscal record exists because a record was chained: it is
    -- kept by append_fiscal_record(), in the same transaction, and by nobody
    -- else, so a file never stands for a record the chain does not hold.
    if current_setting('einvoicing.fiscal_append', true) is distinct from p_document_id::text then
      raise exception 'fiscal_record_outside_chain: the file of a fiscal record is kept by einvoicing.append_fiscal_record(), which chains the record it is the file of';
    end if;
    select d.einvoice_fiscalisation ->> 'format' into v_profile
      from public.companies c
      left join public.country_defaults d on d.country = c.fiscal_country
     where c.id = v_doc.company_id;
    if v_profile is null then
      raise exception 'no_fiscalisation_regime: the country pack of this company declares no fiscalisation regime, so % has no fiscal record to keep',
        v_what;
    end if;
    if p_profile is distinct from v_profile then
      raise exception 'fiscal_format_mismatch: the fiscal record of % is written as %, the format of this company''s country pack, not as %',
        v_what, v_profile, coalesce(p_profile, 'nothing');
    end if;
  else
    -- The format is the country's, read where the socle compiled it, on the day
    -- of issue. A file written in another profile is refused rather than kept
    -- under this one's name.
    select d.einvoice_profile into v_profile
      from public.companies c
      left join public.country_defaults d on d.country = c.fiscal_country
     where c.id = v_doc.company_id;
    if v_profile is null then
      raise exception 'no_einvoicing_profile: the country pack of this company declares no e-invoicing profile, so there is no format to issue % in. A pack says which one in its einvoicing section.',
        v_what;
    end if;
    if p_profile is distinct from v_profile then
      raise exception 'einvoice_profile_mismatch: % is issued as %, the profile of this company''s country pack, not as %',
        v_what, v_profile, coalesce(p_profile, 'nothing');
    end if;
  end if;

  if p_violations is null or jsonb_typeof(p_violations) <> 'array' then
    raise exception 'bad_violations: the rules a file breaks are a list, empty when it breaks none';
  end if;
  select v into v_bad
    from jsonb_array_elements(p_violations) v
   where jsonb_typeof(v) <> 'object'
      or jsonb_typeof(v -> 'code') is distinct from 'string'
      or jsonb_typeof(v -> 'message') is distinct from 'string'
   limit 1;
  if found then
    raise exception 'bad_violations: each broken rule is an object with a code and a message, as the brick named it; got %', v_bad;
  end if;
  if p_content is null or p_content = '' or nullif(btrim(p_filename), '') is null
     or nullif(btrim(p_brick), '') is null or nullif(btrim(p_media_type), '') is null then
    raise exception 'bad_einvoice: a file, its name, its media type and the brick that wrote it are all needed';
  end if;

  -- One writer per document at a time: two issues cannot take one number.
  perform pg_advisory_xact_lock(hashtextextended('einvoicing:' || p_document_id::text, 0));

  -- The same file twice is one issue. What the brick writes from the same
  -- books is the same bytes, so asking again returns what was kept.
  select * into v_issue from einvoicing.issues i
   where i.document_id = p_document_id and i.checksum = lower(p_checksum);
  if found then
    return v_issue;
  end if;

  select coalesce(max(i.sequence), 0) + 1 into v_next
    from einvoicing.issues i where i.document_id = p_document_id and i.artefact = v_artefact;

  insert into einvoicing.issues
    (company_id, document_id, artefact, sequence, profile, brick, specification, filename, media_type,
     content, byte_size, checksum, violations, sendable, issued_by)
  values
    (v_doc.company_id, p_document_id, v_artefact, v_next, p_profile, p_brick, p_specification, p_filename, p_media_type,
     p_content, octet_length(p_content), lower(p_checksum), p_violations,
     jsonb_array_length(p_violations) = 0, public.acting_user())
  returning * into v_issue;

  return v_issue;
end;
$$;

comment on function einvoicing.record_issue(uuid, text, text, text, text, text, text, text, jsonb, einvoicing.artefact) is
  'Keeps the file a brick wrote for a posted sale invoice or credit note, or for a posted purchase the company issues in the name of its supplier, with the rules it breaks: its electronic invoice (artefact einvoice, the default) or the file of a fiscal record (fiscal_record, of a sale alone, kept by append_fiscal_record() alone). Refuses any other document (document_not_a_sale), one that is not posted (document_not_posted), a purchase check_self_billing() refuses (supplier_already_invoiced, self_billing_agreement_missing), a company whose pack declares no profile or no regime (no_einvoicing_profile, no_fiscalisation_regime), a file written in another format than the pack''s (einvoice_profile_mismatch, fiscal_format_mismatch) and a checksum that is not the SHA-256 of the text (einvoice_checksum_mismatch). The same file twice returns the first issue. Needs einvoicing.send and documents.read.';

update public.modules
   set version     = '1.3.0',
       description = 'The electronic invoice of a posted sale, or of a purchase issued under a self-billing agreement, in the profile its country pack declares, and the fiscal record or clearance its pack''s fiscalisation regime requires: the exact files with the rules they break, the chain, the validations, and every sending with what came back. Knows no country, names no provider, and writes nothing to the ledger.'
 where code = 'einvoicing';
