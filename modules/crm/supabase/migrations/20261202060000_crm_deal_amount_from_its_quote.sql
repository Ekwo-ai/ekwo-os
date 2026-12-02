-- Ekwo — the `crm` module: a deal without an amount of its own reads the
-- amount of its latest quote.
--
-- A deal carries an amount somebody typed (`crm.deals.amount`) and, since
-- `20261118145000_crm_deal_documents`, the documents made for it. The two were
-- read apart: a deal whose quote was written, sent and attached still showed
-- no amount on the board, and counted for nothing in the totals of its stage,
-- until somebody typed the figure of the quote a second time.
--
-- `crm.deal_amount()` is the one reading of what a deal is worth:
--
-- - the amount typed on the deal, in the deal's currency, when there is one —
--   it is a person's estimate and nothing replaces it;
-- - otherwise the total of the latest document the deal carries that an
--   answer is given to (a quote, an order: `quote_status()` is not null) and
--   that is neither declined nor cancelled, in that document's currency — a
--   quote still empty, of a total of zero, says nothing of the deal;
-- - otherwise nothing, as before.
--
-- Nothing is stored: the amount of the quote is read where it is, so a quote
-- corrected, replaced by a later version or declined changes what the deal
-- reads at once. `amount_document_id` names the document the amount comes
-- from, null when it was typed on the deal or when there is none, so a screen
-- can say which.
--
-- `crm.board()`, `crm.card_of()` and `crm.deal_of_document()` read the amount
-- through it — the cards of a board and the totals of its stages from the
-- same rows. Each keeps its shape and gains one key, `amount_document_id`;
-- a reader written before finds every key it read. No table, no column.
--
-- Names of the socle are written `public.`, as the module's files are; the
-- installer reads them for the socle's schema of the day.

create or replace function crm.deal_amount(p_deal crm.deals)
returns table (amount numeric, currency_code character(3), amount_document_id uuid)
language sql
stable
as $$
  select coalesce(p_deal.amount, q.amount_total),
         case when p_deal.amount is not null then p_deal.currency_code
              else coalesce(q.currency_code, p_deal.currency_code) end,
         case when p_deal.amount is null then q.id end
    from (select 1) nothing
    left join lateral (
      select d.id, d.amount_total, d.currency_code
        from crm.deal_documents l
        join public.documents d on d.id = l.document_id and d.company_id = l.company_id
       where l.deal_id = p_deal.id and l.company_id = p_deal.company_id
         and public.quote_status(d) is not null
         and public.quote_status(d) not in ('declined', 'cancelled')
         and d.amount_total <> 0
       order by d.document_date desc, d.created_at desc, d.id desc
       limit 1) q on true;
$$;

comment on function crm.deal_amount(crm.deals) is
  'What a deal is worth, as one row: the amount typed on the deal in the deal''s currency when there is one; otherwise the total of the latest document it carries that an answer is given to and that is neither declined nor cancelled, in that document''s currency, with amount_document_id naming it; otherwise a null amount. Stored nowhere. The one reading crm.board(), crm.card_of() and crm.deal_of_document() share.';

revoke execute on function crm.deal_amount(crm.deals) from public, anon;
grant execute on function crm.deal_amount(crm.deals) to authenticated, service_role;

create or replace function crm.card_of(p_company_id uuid, p_contact_id uuid)
returns jsonb
language plpgsql
stable
as $$
declare
  v_contact public.contacts%rowtype;
  v_out     jsonb;
begin
  perform crm.require(p_company_id, 'crm.read', 'reading a card');
  select * into v_contact from public.contacts c where c.id = p_contact_id and c.company_id = p_company_id;
  if not found then
    raise exception 'crm_unknown_contact: contact % is not a contact of company %', p_contact_id, p_company_id;
  end if;

  select jsonb_build_object(
    'contact', jsonb_build_object(
      'id', v_contact.id, 'name', v_contact.name, 'is_company', v_contact.is_company,
      'contact_type', v_contact.contact_type, 'parent_id', v_contact.parent_id,
      'email', v_contact.email, 'phone', v_contact.phone, 'city', v_contact.city,
      'country', v_contact.country, 'language', v_contact.language,
      'vat_number', v_contact.vat_number, 'active', v_contact.active),
    'organisation', (select jsonb_build_object('id', o.id, 'name', o.name, 'contact_type', o.contact_type)
                       from public.contacts o
                      where o.id = v_contact.parent_id and o.company_id = p_company_id),
    'card', (select to_jsonb(k) || jsonb_build_object(
                      'first_interaction_at', i.first_interaction_at,
                      'last_interaction_at', i.last_interaction_at,
                      'interactions', coalesce(i.interactions, 0))
               from crm.cards k
               left join crm.interactions_of(p_company_id, array[p_contact_id]) i on true
              where k.contact_id = p_contact_id and k.company_id = p_company_id),
    'segments', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'slug', s.slug, 'name', s.name,
                                                               'kind', s.kind, 'joined_at', m.joined_at)
                                           order by s.slug)
                            from crm.segment_members m
                            join crm.segments s on s.id = m.segment_id and s.company_id = m.company_id
                           where m.contact_id = p_contact_id and m.company_id = p_company_id
                             and m.left_at is null), '[]'::jsonb),
    -- An organisation's deals include those with its people.
    'deals', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'title', d.title, 'contact_id', d.contact_id,
                                                            'pipeline_id', d.pipeline_id, 'stage_id', d.stage_id,
                                                            'stage', st.name, 'amount', v.amount,
                                                            'currency_code', v.currency_code,
                                                            'amount_document_id', v.amount_document_id,
                                                            'expected_on', d.expected_on, 'owner', d.owner,
                                                            'documents', crm.deal_documents_of(p_company_id, d.id))
                                         order by d.created_at)
                         from crm.deals d
                         join crm.stages st on st.id = d.stage_id
                        cross join lateral crm.deal_amount(d) v
                        where d.company_id = p_company_id and d.closed_at is null
                          and (d.contact_id = p_contact_id
                               or d.contact_id in (select c.id from public.contacts c
                                                    where c.parent_id = p_contact_id and c.company_id = p_company_id))),
                      '[]'::jsonb),
    'activities', coalesce((select jsonb_agg(to_jsonb(a) order by a.occurred_at desc, a.created_at desc)
                              from (select * from crm.activities a
                                     where a.company_id = p_company_id and a.contact_id = p_contact_id
                                     order by a.occurred_at desc, a.created_at desc
                                     limit 20) a), '[]'::jsonb)
  ) into v_out;
  return v_out;
end;
$$;

comment on function crm.card_of(uuid, uuid) is
  'Everything on one contact, as one JSON object: the contact as the socle holds it, its organisation, its card — with first_interaction_at, last_interaction_at and interactions computed by crm.interactions_of() — the segments it is in now, the open deals with it — and, for an organisation, with its people — each with its amount as crm.deal_amount() reads it (amount_document_id names the document it comes from, null when it was typed on the deal), the documents it carries and their quote_status (crm.deal_documents_of()), and its 20 latest activities. Needs crm.read.';

create or replace function crm.board(
  p_company_id     uuid,
  p_pipeline_id    uuid default null,
  p_include_closed boolean default false
)
returns jsonb
language plpgsql
stable
as $$
declare
  v_out jsonb;
begin
  perform crm.require(p_company_id, 'crm.read', 'reading a board');
  if p_pipeline_id is not null
     and not exists (select 1 from crm.pipelines p where p.id = p_pipeline_id and p.company_id = p_company_id) then
    raise exception 'crm_unknown_pipeline: pipeline % is not a pipeline of company %', p_pipeline_id, p_company_id;
  end if;

  with shown as (
    -- The deals on the board: the open ones, and the closed ones when asked.
    -- The amount is the one `crm.deal_amount()` reads, so a card and the totals above it agree.
    select d.id, d.pipeline_id, d.stage_id, d.contact_id, d.title, d.expected_on, d.owner, d.external_url,
           d.closed_at, d.closed_outcome, d.created_at, d.updated_at,
           v.amount, v.currency_code, v.amount_document_id, c.name as contact_name
      from crm.deals d
      join public.contacts c on c.id = d.contact_id and c.company_id = d.company_id
     cross join lateral crm.deal_amount(d) v
     where d.company_id = p_company_id
       and (p_pipeline_id is null or d.pipeline_id = p_pipeline_id)
       and (coalesce(p_include_closed, false) or d.closed_at is null)
  ),
  stage_totals as (
    select s.stage_id,
           jsonb_agg(jsonb_build_object('currency_code', s.currency_code, 'amount', s.amount::text, 'deals', s.deals)
                     order by s.currency_code) as totals
      from (select stage_id, currency_code, sum(amount) as amount, count(*)::integer as deals
              from shown where amount is not null
             group by stage_id, currency_code) s
     group by s.stage_id
  ),
  pipeline_totals as (
    select s.pipeline_id,
           jsonb_agg(jsonb_build_object('currency_code', s.currency_code, 'amount', s.amount::text, 'deals', s.deals)
                     order by s.currency_code) as totals
      from (select pipeline_id, currency_code, sum(amount) as amount, count(*)::integer as deals
              from shown where amount is not null
             group by pipeline_id, currency_code) s
     group by s.pipeline_id
  )
  select jsonb_build_object(
    'include_closed', coalesce(p_include_closed, false),
    'pipelines', coalesce(jsonb_agg(
      jsonb_build_object(
        'id', p.id, 'name', p.name, 'slug', p.slug,
        'stages', coalesce((
          select jsonb_agg(jsonb_build_object(
                   'id', st.id, 'name', st.name, 'position', st.position, 'outcome', st.outcome,
                   'deals', coalesce((
                     select jsonb_agg(jsonb_build_object(
                              'id', d.id, 'title', d.title,
                              'contact_id', d.contact_id, 'contact_name', d.contact_name,
                              'amount', d.amount::text, 'currency_code', d.currency_code,
                              'amount_document_id', d.amount_document_id,
                              'expected_on', d.expected_on, 'owner', d.owner, 'external_url', d.external_url,
                              'closed_at', d.closed_at, 'closed_outcome', d.closed_outcome,
                              'updated_at', d.updated_at,
                              'documents', crm.deal_documents_of(p_company_id, d.id))
                            order by d.expected_on nulls last, d.created_at, d.id)
                       from shown d where d.stage_id = st.id), '[]'::jsonb),
                   'count', (select count(*)::integer from shown d where d.stage_id = st.id),
                   'totals', coalesce((select t.totals from stage_totals t where t.stage_id = st.id), '[]'::jsonb))
                 order by st.position)
            from crm.stages st
           where st.pipeline_id = p.id and st.company_id = p_company_id), '[]'::jsonb),
        'count', (select count(*)::integer from shown d where d.pipeline_id = p.id),
        'totals', coalesce((select t.totals from pipeline_totals t where t.pipeline_id = p.id), '[]'::jsonb))
      order by p.name, p.id), '[]'::jsonb))
    into v_out
    from crm.pipelines p
   where p.company_id = p_company_id
     and (p_pipeline_id is null or p.id = p_pipeline_id);
  return v_out;
end;
$$;

comment on function crm.board(uuid, uuid, boolean) is
  'One pipeline of a company as a board, or every pipeline when none is named: its stages in order, each with its deals — the open ones, and the closed ones too under p_include_closed — each with the documents it carries and their quote_status (crm.deal_documents_of()), how many there are, and the sum of their amounts by currency. The amount of a deal is the one crm.deal_amount() reads: typed on the deal, or the total of its latest quote that is neither declined nor cancelled, amount_document_id naming that document. The pipeline carries the same totals over all its stages. A deal without an amount is counted and summed in no currency. Amounts are decimal strings. A pipeline of another company is refused by name, crm_unknown_pipeline. Needs crm.read.';

create or replace function crm.deal_of_document(p_company_id uuid, p_document_id uuid)
returns jsonb
language plpgsql
stable
as $$
declare
  v_out jsonb;
begin
  perform crm.require(p_company_id, 'crm.read', 'reading the deal of a document');
  if not exists (select 1 from public.documents d where d.id = p_document_id and d.company_id = p_company_id) then
    raise exception 'crm_unknown_document: document % is not a document of company % you can read', p_document_id, p_company_id;
  end if;

  select jsonb_build_object(
           'id', d.id, 'title', d.title,
           'amount', v.amount::text, 'currency_code', v.currency_code,
           'amount_document_id', v.amount_document_id,
           'stage', jsonb_build_object('id', st.id, 'name', st.name, 'outcome', st.outcome),
           'closed_at', d.closed_at, 'closed_outcome', d.closed_outcome)
    into v_out
    from crm.deal_documents l
    join crm.deals d on d.id = l.deal_id and d.company_id = l.company_id
    join crm.stages st on st.id = d.stage_id and st.pipeline_id = d.pipeline_id
   cross join lateral crm.deal_amount(d) v
   where l.document_id = p_document_id and l.company_id = p_company_id;
  return v_out;
end;
$$;

comment on function crm.deal_of_document(uuid, uuid) is
  'The deal a document of the company belongs to, as one JSON object: its id, title, amount as a decimal string and currency as crm.deal_amount() reads them (amount_document_id names the document the amount comes from, null when it was typed on the deal), its stage (id, name, outcome), closed_at and closed_outcome — open, won or lost alike. Null when no deal carries the document. A document the caller cannot read in the company is refused, crm_unknown_document. Needs crm.read.';
