-- Ekwo — the `crm` module: putting a contact in a segment that is not the
-- company's is refused by its name.
--
-- `crm.join_segment()` was written to answer `crm_unknown_segment` for a
-- segment of another company, or one that does not exist, and the MCP tool
-- that calls it says so. It never did: the foreign key of the membership,
-- `(segment_id, company_id)`, answered first, in Postgres's words, and the
-- check after the insert was never reached. The segment is now looked up
-- before the insert, under the policies of the caller, so the refusal
-- arrives under its own name and nothing is written.
--
-- The function is replaced with the same signature, the same rows and the
-- same grants. No table, no column, no index.

create or replace function crm.join_segment(
  p_company_id uuid,
  p_segment_id uuid,
  p_contact_id uuid,
  p_added_by   text default null,
  p_note       text default null
)
returns crm.segment_members
language plpgsql
as $$
declare
  v_row crm.segment_members%rowtype;
begin
  perform crm.require(p_company_id, 'crm.write', 'putting a contact in a segment');
  if not exists (select 1 from crm.segments s where s.id = p_segment_id and s.company_id = p_company_id) then
    raise exception 'crm_unknown_segment: segment % is not a segment of company %', p_segment_id, p_company_id;
  end if;
  insert into crm.segment_members (company_id, segment_id, contact_id, added_by, note)
  values (p_company_id, p_segment_id, p_contact_id, p_added_by, p_note)
  on conflict (company_id, segment_id, contact_id) do update
     set left_at   = null,
         joined_at = case when crm.segment_members.left_at is null then crm.segment_members.joined_at else now() end,
         added_by  = case when crm.segment_members.left_at is null
                          then coalesce(crm.segment_members.added_by, excluded.added_by)
                          else coalesce(excluded.added_by, crm.segment_members.added_by) end,
         note      = coalesce(excluded.note, crm.segment_members.note)
   where crm.segment_members.company_id = excluded.company_id
  returning * into v_row;
  return v_row;
end;
$$;
