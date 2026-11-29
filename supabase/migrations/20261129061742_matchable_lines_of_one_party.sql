-- The lines of one party are read by its contacts, not by walking every open
-- line of the company.
--
-- `matchable_lines(company, contact)` kept the lines of one party with
-- `commercial_entity(i.contact_id) = commercial_entity(p_contact_id)`: two
-- calls of a function that reads `contacts`, for every open line of the
-- company, to keep the few of one party. On a company with two thousand
-- open lines, a signed-in member waited four seconds for it, and
-- `suggest_sure_pairs()`, which reads it twice, passed the eight seconds a
-- request is given: the page of a contact answered `canceling statement due
-- to statement timeout`.
--
-- The party is now named once — the contact's commercial entity and every
-- contact under it — and a line is kept when its contact is one of them. The
-- rows are the same: a contact's commercial entity is the top of its chain
-- of parents, so the contacts whose entity it is are that top and all that
-- descends from it. A chain that loops gives the contacts of the loop once
-- (`union`), and `commercial_entity()` still refuses it by name.
--
-- No table, no column, no signature changes; the privileges stay as granted.

create or replace function matchable_lines(
  p_company_id uuid,
  p_contact_id uuid default null
)
returns table (
  line_id              uuid,
  account_id           uuid,
  account_type         text,
  side                 text,
  amount_open          numeric,
  entry_date           date,
  party                uuid,
  entry_id             uuid,
  reversed_entry_id    uuid,
  document_id          uuid,
  reversed_document_id uuid,
  document_number      text,
  payment_reference    text,
  entry_reference      text
)
language sql
stable
security invoker
as $$
  -- Open receivable and payable lines that name somebody, in the company's
  -- currency: a branch and its parent are one party, as for `reconcile()`.
  -- Row level security answers the read of the company: one the caller
  -- cannot read gives nothing.
  with recursive party as (
    select commercial_entity(p_contact_id) as id where p_contact_id is not null
    union
    select k.id from contacts k join party p on k.parent_id = p.id
  )
  select i.line_id, i.account_id, a.account_type::text, i.side, i.amount_open, i.entry_date,
         commercial_entity(i.contact_id),
         l.entry_id, e.reversed_entry_id,
         d.id, d.reversed_document_id, d.number, d.payment_reference, e.reference
  from companies c
  cross join lateral open_items(c.id, null, null, true) i
  join entry_lines l on l.id = i.line_id
  join entries e     on e.id = l.entry_id
  join accounts a    on a.id = i.account_id
  left join documents d on d.id = i.document_id
  where c.id = p_company_id
    and i.contact_id is not null
    and (l.currency_code is null or l.currency_code = c.currency_code or coalesce(l.amount_currency, 0) = 0)
    and (p_contact_id is null or i.contact_id in (select id from party));
$$;
