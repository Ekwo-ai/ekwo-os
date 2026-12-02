-- Ekwo OS — what the invoices of a company are still owed, per side and
-- currency, in one read.
--
-- A screen that says what customers owe and what is owed to suppliers adds
-- up the invoices still unpaid: the list narrowed to *unpaid*, its foot, and
-- the part of it past its due date. Asked through the list, that is every
-- document of both sides downloaded to add two amounts each.
-- `owed_on_documents()` answers the same question in the database.
--
-- **The rule is the list's, exactly.** A document counts when it is an
-- invoice — a credit note, a quote and an order do not — posted, and whose
-- `payment_state` says it is still owed, in full or in part (`not_paid`,
-- `partially_paid`). What it is owed is `amount_residual`, what is left of
-- its total once the matching has settled part of it. It is past due on
-- `p_on` when the day it was to be paid by — its `due_date`, or its own date
-- when it names none — is before `p_on`. A draft sent from the phone, which
-- names no contact, is a draft and never counts.
--
-- **Per currency, never added.** A company invoices in more than one
-- currency; each side answers one row per currency its unpaid invoices carry,
-- and two rows are never added together. A side with nothing owed has no row.
--
-- **Read as the caller.** `security invoker`, through the policies of
-- `documents`, and refused by name to whoever does not hold `documents.read`,
-- the capability the list of documents is read with — the same answer the
-- list would give that person, rather than a silent nothing.

create function ekwo.owed_on_documents(
  p_company_id uuid,
  p_on         date default current_date
)
returns table (
  side          text,
  currency_code text,
  invoices      integer,
  owed          numeric,
  overdue       numeric
)
language plpgsql
stable
security invoker
set search_path = ekwo, pg_temp
as $$
#variable_conflict use_column
begin
  if p_on is null then
    raise exception 'invalid_date: the day what is owed is read on is required'
      using errcode = '22023';
  end if;

  if not exists (select 1 from companies c where c.id = p_company_id) then
    raise exception 'unknown_company: %', p_company_id;
  end if;

  if not is_installer() and not coalesce(has_capability(p_company_id, 'documents.read'), false) then
    raise exception 'not_allowed: reading what the documents of this company are owed needs documents.read'
      using errcode = '42501';
  end if;

  return query
    select case when d.doc_type = 'sale_invoice' then 'sale' else 'purchase' end,
           d.currency_code::text,
           count(*)::integer,
           sum(d.amount_residual),
           coalesce(sum(d.amount_residual)
                      filter (where coalesce(d.due_date, d.document_date) < p_on), 0)
      from documents d
     where d.company_id = p_company_id
       and d.doc_type in ('sale_invoice', 'purchase_invoice')
       and d.state = 'posted'
       and d.payment_state in ('not_paid', 'partially_paid')
     group by 1, 2
     order by 1 desc, 2;
end;
$$;

comment on function ekwo.owed_on_documents(uuid, date) is
  'What the invoices of a company are still owed on a day, one row per side (sale, purchase) and currency: invoices is how many invoices are posted and not paid in full (payment_state not_paid or partially_paid; credit notes, quotes, orders and drafts are not counted), owed the sum of their amount_residual, overdue the part of it whose due_date — or document_date when there is none — is before p_on. Amounts are in the currency_code of the row and never added across rows; a side with nothing owed has no row. Invoker: the caller''s documents.read, refused by name without it.';

revoke execute on function ekwo.owed_on_documents(uuid, date) from public, anon;
grant execute on function ekwo.owed_on_documents(uuid, date) to authenticated, service_role;
