-- Ekwo — the `contracts` module: a schedule reads at the rhythm it had.
--
-- `contracts.recurring_yearly()` brings each schedule to twelve months, and
-- it is the one rule the recurring revenue, the churn and the movements of the
-- recurring revenue read. For a day before an amendment it already read the
-- quantity and the price of that day; the rhythm it read as it stands now. A
-- schedule at 100 a month amended to 1 080 a year read, for every month
-- before, 100 a year: 8.33 a month in place of 100, and the change came out as
-- an expansion where it is a contraction.
--
-- The `frequency` an amendment changes is now read as the quantity and the
-- price are: on a day before the change, the one the latest amendment
-- effective by the day wrote, else the one the schedule issued at by the day,
-- else the one it has. A document does not carry a rhythm, so what a schedule
-- issued at is read from the length of its periods in `contracts.issues`.
--
-- A schedule whose rhythm no amendment changed reads exactly as before.
--
-- One function replaced, with the same signature and the same rows. No table,
-- no column, no index, no new function; no amount of the books is read or
-- written differently.

create or replace function contracts.recurring_yearly(
  p_company_id uuid,
  p_days       date[]
)
returns table (
  read_on       date,
  contract_id   uuid,
  contact_id    uuid,
  currency_code text,
  yearly        numeric
)
language plpgsql
stable
set search_path = contracts, ekwo, pg_temp
as $$
#variable_conflict use_column
begin
  perform contracts.require(p_company_id, 'contracts.read', 'reading the recurring revenue of the contracts');

  return query
    with days as (
      select distinct d as read_on from unnest(p_days) as d where d is not null
    ),
    schedules as (
      select c.id as contract_id, c.contact_id, c.currency_code::text as currency_code,
             contracts.in_force_span(c) as term,
             s.id as schedule_id, s.frequency, s.quantity, s.unit_price, s.until,
             coalesce((select min(i.period_start) from contracts.issues i
                        where i.schedule_id = s.id and i.company_id = s.company_id), s.next_on) as first_on
        from contracts.contracts c
        join contracts.schedules s on s.contract_id = c.id and s.company_id = c.company_id
       where c.company_id = p_company_id
         and c.direction = 'sale'
    ),
    recurring as (
      -- A one-off — no second period may start — is left out.
      select r.* from schedules r
       where r.term is not null
         and (r.until is null or r.until >= contracts.step(r.first_on, r.frequency, 1))
    )
    select d.read_on, r.contract_id, r.contact_id, r.currency_code,
           case when am.quantity_later then coalesce(am.quantity_then, issued.quantity, r.quantity)
                else r.quantity end
           * case when am.price_later then coalesce(am.price_then, issued.unit_price, r.unit_price)
                  else r.unit_price end
           * case case when am.frequency_later then coalesce(am.frequency_then, rhythm.frequency, r.frequency)
                       else r.frequency end
             when 'weekly' then 52 when 'monthly' then 12 when 'quarterly' then 4 else 1 end
      from days d
      join recurring r
        on r.term @> d.read_on
       and r.first_on <= d.read_on
       and (r.until is null or d.read_on < contracts.step(r.until, r.frequency, 1))
      left join lateral (
        select (array_agg(x.f ->> 'quantity' order by a.effective_on desc, a.number desc)
                  filter (where x.f ? 'quantity' and a.effective_on <= d.read_on))[1]::numeric as quantity_then,
               (array_agg(x.f ->> 'unit_price' order by a.effective_on desc, a.number desc)
                  filter (where x.f ? 'unit_price' and a.effective_on <= d.read_on))[1]::numeric as price_then,
               (array_agg(x.f ->> 'frequency' order by a.effective_on desc, a.number desc)
                  filter (where x.f ? 'frequency' and a.effective_on <= d.read_on))[1]::contracts.frequency as frequency_then,
               coalesce(bool_or(x.f ? 'quantity' and a.effective_on > d.read_on), false) as quantity_later,
               coalesce(bool_or(x.f ? 'unit_price' and a.effective_on > d.read_on), false) as price_later,
               coalesce(bool_or(x.f ? 'frequency' and a.effective_on > d.read_on), false) as frequency_later
          from contracts.amendments a
          cross join lateral (select a.changes -> 'schedules' -> r.schedule_id::text as f) x
         where a.contract_id = r.contract_id and a.company_id = p_company_id
           and a.kind = 'amendment' and jsonb_typeof(x.f) = 'object'
      ) am on true
      left join lateral (
        -- The product line issue_due() wrote: a heading or a note its
        -- reader added to the draft carries no quantity or price of it.
        select l.quantity, l.unit_price
          from contracts.issues i
          join ekwo.document_lines l on l.document_id = i.document_id and l.company_id = i.company_id
         where i.schedule_id = r.schedule_id and i.company_id = p_company_id and i.period_start <= d.read_on
           and l.line_type = 'product'
         order by i.period_start desc, l.sequence
         limit 1
      ) issued on am.quantity_later or am.price_later
      left join lateral (
        -- The rhythm is not on the document: the length of its period says
        -- it. The longest of them, since the end of the contract can cut one.
        select case when p.days <= 7 then 'weekly' when p.days <= 31 then 'monthly'
                    when p.days <= 92 then 'quarterly' when p.days is not null then 'yearly'
               end::contracts.frequency as frequency
          from (select max(i.period_end - i.period_start + 1) as days
                  from contracts.issues i
                 where i.schedule_id = r.schedule_id and i.company_id = p_company_id
                   and i.period_start <= d.read_on) p
      ) rhythm on am.frequency_later and am.frequency_then is null;
end;
$$;

comment on function contracts.recurring_yearly(uuid, date[]) is
  'What each schedule of the sale contracts of a company brings in a year on each day asked, before tax, in the currency of its contract, never converted nor rounded: one row per day and schedule counted, with its contract and its party (contact_id). A schedule counts on a day where its contract is in force (contracts.in_force_span()), from its first period to the end of the period that starts on its until; one that issues once is left out. quantity × unit_price brought to twelve months (52 weeks, 12 months, 4 quarters, 1 year); a quantity, a price or a frequency an amendment changes after the day is read as the latest amendment effective by the day wrote it, else as the schedule invoiced it by the day, else as it stands. The one rule recurring_revenue(), churn_by_month() and revenue_movements_by_month() read. Needs contracts.read.';

-- `create or replace` keeps the privileges the function already had.
revoke execute on function contracts.recurring_yearly(uuid, date[]) from public, anon;
grant execute on function contracts.recurring_yearly(uuid, date[]) to authenticated, service_role;
