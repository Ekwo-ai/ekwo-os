-- Ekwo OS — the analytic split of a whole issued document, in one gesture
-- (decision 0076, amended).
--
-- A posted document's split is frozen with its lines (`document_posted`), and
-- the ledger line is the one truth every report reads: a value keyed wrong, or
-- never keyed, is corrected on the ledger lines of its entry, in an open
-- period, under `entries.write` (decision 0076). An invoice that serves one
-- project had to be split ledger line by ledger line to say so.
--
--   * `set_document_analytics(document, split)` writes one split on every line
--     of the posted document's entry whose account carries one
--     (`account_carries_analytics()`): the income and expense lines, and a
--     fixed asset, never the receivable, the payable, the tax or the bank.
--     The split is a JSON array of `{analytic_value_id, percentage}`.
--   * On each of those lines, the shares on the axes the split names are
--     replaced; the shares on other axes stay. A second call replaces the
--     first, as a person deleting and writing the shares of the ledger line
--     would.
--   * Every row goes through `entry_line_analytics` and its guard, unchanged:
--     the lock date and a closed fiscal year (`period_locked`,
--     `fiscal_year_closed`), 100 % at most on one axis
--     (`analytic_split_over_100`), a retired value (`analytic_value_retired`).
--     The amounts are derived by the existing triggers.
--   * Refused by name before any row is written: `unknown_document`,
--     `not_allowed` (the caller does not hold `entries.write`, the capability
--     the ledger split asks), `document_not_posted` (a draft is split on its
--     own lines and posted with the split), `analytic_split_empty`,
--     `analytic_split_malformed`, `analytic_value_repeated`,
--     `unknown_analytic_value` (none of that id in the company of the
--     document), `analytic_value_retired`, `analytic_split_over_100` and
--     `no_line_carries_analytics`.
--
-- Nothing else moves: the document, its lines and their own split, the
-- entry and the amounts of its lines. No mapping from a document line to a
-- ledger line is derived; a document whose lines go to different values keeps
-- being corrected ledger line by ledger line.
--
-- The trail says it once, for the document: `document_analytics_set`, with
-- the shares removed and the shares written. The shares of a ledger line have
-- no trail of their own.
--
-- No table, no column. The schema version moves in
-- `20261204124529_schema_version_0_33_0`.

create or replace function ekwo.set_document_analytics(p_document_id uuid, p_split jsonb)
returns setof ekwo.entry_line_analytics
language plpgsql
volatile
security definer
set search_path = ekwo, pg_temp
as $$
declare
  v_doc     documents;
  v_share   record;
  v_lines   uuid[];
  v_axes    uuid[];
  v_shares  jsonb;
  v_removed jsonb;
  v_written jsonb;
begin
  -- Security definer, as every function that writes the trail: the company
  -- is checked here, and a document the caller may not read does not exist.
  select * into v_doc from documents d where d.id = p_document_id;
  if not found
     or not (is_installer() or has_capability(v_doc.company_id, 'documents.read')) then
    raise exception 'unknown_document: no document % in the companies you can see', p_document_id
      using errcode = 'no_data_found';
  end if;

  if not is_installer() and not has_capability(v_doc.company_id, 'entries.write') then
    raise exception 'not_allowed: splitting the ledger lines of a document in this company needs entries.write'
      using errcode = '42501';
  end if;

  if v_doc.state <> 'posted' or v_doc.entry_id is null then
    raise exception 'document_not_posted: document % is %. Split the lines of the draft — document_line_analytics — and post it with its split.',
      coalesce(v_doc.number, p_document_id::text), v_doc.state
      using errcode = '55006';
  end if;

  -- The split, read once, and every refusal that belongs to it said before a
  -- row is written.
  if p_split is null or jsonb_typeof(p_split) <> 'array' or jsonb_array_length(p_split) = 0 then
    raise exception 'analytic_split_empty: the split names no value; give at least one {analytic_value_id, percentage}'
      using errcode = '22023';
  end if;

  if exists (select 1 from jsonb_array_elements(p_split) s
              where jsonb_typeof(s) <> 'object'
                 or jsonb_typeof(s -> 'analytic_value_id') is distinct from 'string'
                 or jsonb_typeof(s -> 'percentage') not in ('number', 'string')) then
    raise exception 'analytic_split_malformed: each share is {analytic_value_id, percentage}, a value id and a percentage greater than 0 and at most 100'
      using errcode = '22023';
  end if;

  -- The split, normalised once: each share with its axis, as the value of
  -- that id in the company of the document says, or none.
  begin
    select jsonb_agg(jsonb_build_object(
             'analytic_value_id', s.value_id,
             'percentage', s.percentage,
             'axis_id', v.axis_id,
             'code', v.code,
             'active', v.active)
           order by s.position)
      into v_shares
      from (select (e.share ->> 'analytic_value_id')::uuid as value_id,
                   (e.share ->> 'percentage')::numeric as percentage,
                   e.position
              from jsonb_array_elements(p_split) with ordinality as e(share, position)) s
      left join analytic_values v on v.id = s.value_id and v.company_id = v_doc.company_id;
  exception
    when invalid_text_representation then
      raise exception 'analytic_split_malformed: each share is {analytic_value_id, percentage}, a value id and a percentage greater than 0 and at most 100'
        using errcode = '22023';
  end;

  if exists (select 1 from jsonb_to_recordset(v_shares) as s(percentage numeric)
              where s.percentage is null or s.percentage <= 0 or s.percentage > 100) then
    raise exception 'analytic_split_malformed: each share is {analytic_value_id, percentage}, a value id and a percentage greater than 0 and at most 100'
      using errcode = '22023';
  end if;

  if exists (select 1 from jsonb_to_recordset(v_shares) as s(analytic_value_id uuid)
              group by s.analytic_value_id having count(*) > 1) then
    raise exception 'analytic_value_repeated: a value appears twice in the split; give each value once, with its whole share'
      using errcode = '22023';
  end if;

  select * into v_share from jsonb_to_recordset(v_shares) as s(analytic_value_id uuid, axis_id uuid)
   where s.axis_id is null limit 1;
  if found then
    raise exception 'unknown_analytic_value: no analytic value % in the company of document %',
      v_share.analytic_value_id, v_doc.number
      using errcode = 'no_data_found';
  end if;

  select * into v_share from jsonb_to_recordset(v_shares) as s(code text, active boolean)
   where not s.active order by s.code limit 1;
  if found then
    raise exception 'analytic_value_retired: analytic value % is retired, and document % takes no new share of it',
      v_share.code, v_doc.number
      using errcode = 'check_violation';
  end if;

  select a.code as axis, sum(s.percentage) as total into v_share
    from jsonb_to_recordset(v_shares) as s(axis_id uuid, percentage numeric)
    join analytic_axes a on a.id = s.axis_id
   group by a.code having sum(s.percentage) > 100
   order by a.code limit 1;
  if found then
    raise exception 'analytic_split_over_100: the split gives % %% on axis %; the shares of an axis add up to 100 at most',
      v_share.total, v_share.axis
      using errcode = 'check_violation';
  end if;

  select array_agg(l.id order by l.sequence) into v_lines
    from entry_lines l
   where l.entry_id = v_doc.entry_id and l.company_id = v_doc.company_id
     and account_carries_analytics(l.account_id);
  if v_lines is null then
    raise exception 'no_line_carries_analytics: no line of the entry of document % is on an account that carries a split — an income, an expense or a fixed asset',
      v_doc.number
      using errcode = '55006';
  end if;

  select array_agg(distinct s.axis_id) into v_axes from jsonb_to_recordset(v_shares) as s(axis_id uuid);

  -- The shares of those axes on those lines, replaced. The guard of
  -- entry_line_analytics judges every row deleted and written: an open
  -- period, an account that carries a split, a value in use, 100 % per axis.
  with gone as (
    delete from entry_line_analytics x
     using analytic_values v
     where v.id = x.analytic_value_id
       and x.entry_line_id = any (v_lines)
       and v.axis_id = any (v_axes)
    returning x.entry_line_id, x.analytic_value_id, x.percentage
  )
  select coalesce(jsonb_agg(jsonb_build_object('entry_line_id', entry_line_id,
                                               'analytic_value_id', analytic_value_id,
                                               'percentage', percentage)
                            order by entry_line_id, analytic_value_id), '[]'::jsonb)
    into v_removed
    from gone;

  insert into entry_line_analytics (company_id, entry_line_id, analytic_value_id, percentage)
  select v_doc.company_id, l.line, s.analytic_value_id, s.percentage
    from unnest(v_lines) as l(line)
   cross join jsonb_to_recordset(v_shares) as s(analytic_value_id uuid, percentage numeric);

  select jsonb_agg(jsonb_build_object('analytic_value_id', s.analytic_value_id, 'percentage', s.percentage)
                   order by s.code)
    into v_written
    from jsonb_to_recordset(v_shares) as s(analytic_value_id uuid, code text, percentage numeric);

  perform audit_record(
    v_doc.company_id, 'documents', v_doc.id, v_doc.number,
    'update', 'document_analytics_set',
    jsonb_build_object('shares', v_removed),
    jsonb_build_object('split', v_written, 'entry_line_ids', to_jsonb(v_lines)));

  return query
    select x.* from entry_line_analytics x
     where x.entry_line_id = any (v_lines)
     order by array_position(v_lines, x.entry_line_id), x.analytic_value_id;
end;
$$;

comment on function ekwo.set_document_analytics(uuid, jsonb) is
  'Writes one analytic split — a JSON array of {analytic_value_id, percentage} — on every line of the entry of a posted document whose account carries a split (account_carries_analytics()), replacing the shares those lines had on the axes the split names; shares on other axes stay. Every row goes through entry_line_analytics and its guard: period_locked, fiscal_year_closed, analytic_split_over_100, analytic_value_retired. Needs entries.write. Refuses unknown_document, not_allowed, document_not_posted (a draft is split on its own lines), analytic_split_empty, analytic_split_malformed, analytic_value_repeated, unknown_analytic_value, analytic_value_retired, analytic_split_over_100 and no_line_carries_analytics by name. The document, its lines and their split, and the amounts of the entry do not move. Written to the trail once, as document_analytics_set. Answers the shares of those ledger lines (decision 0076).';

revoke execute on function ekwo.set_document_analytics(uuid, jsonb) from public, anon;
grant execute on function ekwo.set_document_analytics(uuid, jsonb) to authenticated, service_role;
