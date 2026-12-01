-- Ekwo — the `crm` module: sales teams, and the conversation each one keeps.
--
-- A card's `owner`, a deal's `owner` and an activity's `actor` are handles,
-- free text: a member, an agent, a team. This file gives the team a row of
-- its own, so that the people and the agents working the relationships
-- together know who they are, and where they talk.
--
-- **A team is a handle with members.** `crm.teams` names a team by a slug —
-- the very handle a card or a deal is owned by — with its name, and the
-- conversation the team keeps elsewhere: `channel_kind` says which service
-- (a group of a messaging application, a channel of a chat), `channel_ref`
-- its identifier there. The module never opens that conversation and never
-- writes to it; an agent reads where to report, and reports there.
--
-- **A member is a handle too.** `crm.team_members` lists who is in the team,
-- each a handle — the same word the member writes as `actor` and `owner` —
-- and whether it is an agent or a person. Leaving sets `left_at` and keeps
-- the row, as a contact leaving a segment does; joining again clears it. The
-- module still holds no list of who may: the capabilities of a membership
-- decide what each one reads and writes, and a team decides nothing.
--
-- **What a team works.** `crm.team_list()` gives each team with its members
-- now, its conversation, and how many cards and open deals are owned by the
-- team's handle or by one of its members' — the work an agent of the team
-- picks up from (`crm_search` with `owner`).
--
-- Nothing here touches a contact, a deal or the ledger. Every reference is
-- composite with `company_id`, and the functions are `security invoker`.

-- ---------------------------------------------------------------------------
-- 1. Teams, and who is in them
-- ---------------------------------------------------------------------------

create table crm.teams (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references public.companies(id) on delete cascade,
  slug         text not null,
  name         text not null,
  description  text,
  channel_kind text,
  channel_ref  text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (company_id, slug),
  constraint crm_teams_id_company_key unique (id, company_id),
  constraint crm_teams_slug_shape check (slug ~ '^[a-z0-9][a-z0-9_-]*$'),
  constraint crm_teams_channel_kind_shape check (channel_kind is null or channel_kind ~ '^[a-z0-9][a-z0-9_-]*$'),
  constraint crm_teams_channel_whole check ((channel_kind is null) = (channel_ref is null))
);

comment on table crm.teams is
  'A team that works relationships together — people and agents — named by a slug, the handle a card or a deal it owns carries as owner, with the conversation it keeps elsewhere.';
comment on column crm.teams.slug is
  'The team''s handle: lower case, digits, hyphens and underscores, unique in the company. A card or a deal whose owner is this slug is the team''s.';
comment on column crm.teams.channel_kind is
  'The service the team''s conversation is kept on — a group of a messaging application, a chat channel — as a lower-case word. Null when the team keeps none. Named with channel_ref, or not at all.';
comment on column crm.teams.channel_ref is
  'The identifier of the team''s conversation on that service: the group, the channel. The module reads it out and never writes to the conversation.';

create trigger crm_teams_set_updated_at
  before update on crm.teams
  for each row execute function public.set_updated_at();

create table crm.team_members (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id) on delete cascade,
  team_id     uuid not null,
  handle      text not null,
  is_agent    boolean not null default false,
  joined_at   timestamptz not null default now(),
  -- Not null: the member left, and the membership is remembered. Joining
  -- again sets it back to null.
  left_at     timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (company_id, team_id, handle),
  foreign key (team_id, company_id) references crm.teams (id, company_id) on delete cascade,
  constraint crm_team_members_handle_present check (length(btrim(handle)) > 0)
);

comment on table crm.team_members is
  'A member of a team, as a handle — the word it writes as actor and owner — a person or an agent. A member who leaves keeps the row, with left_at set; joining again clears it.';
comment on column crm.team_members.is_agent is
  'True for an AI agent, false for a person. Both read and write with the capabilities of their own membership of the company.';

create index crm_team_members_team_company_idx on crm.team_members (team_id, company_id);
create index crm_team_members_company_handle_idx on crm.team_members (company_id, handle);

create trigger crm_team_members_set_updated_at
  before update on crm.team_members
  for each row execute function public.set_updated_at();

alter table crm.teams        enable row level security;
alter table crm.team_members enable row level security;

create policy crm_teams_select on crm.teams
  for select using (company_id = any ((select array(
    select x from unnest(public.companies_with_capability('crm.read')) as x where public.module_enabled(x, 'crm')
  ))::uuid[]));
create policy crm_teams_write on crm.teams
  for all using (company_id = any ((select array(
    select x from unnest(public.companies_with_capability('crm.write')) as x where public.module_enabled(x, 'crm')
  ))::uuid[]))
  with check (public.module_enabled(company_id, 'crm') and public.has_capability(company_id, 'crm.write'));

create policy crm_team_members_select on crm.team_members
  for select using (company_id = any ((select array(
    select x from unnest(public.companies_with_capability('crm.read')) as x where public.module_enabled(x, 'crm')
  ))::uuid[]));
create policy crm_team_members_write on crm.team_members
  for all using (company_id = any ((select array(
    select x from unnest(public.companies_with_capability('crm.write')) as x where public.module_enabled(x, 'crm')
  ))::uuid[]))
  with check (public.module_enabled(company_id, 'crm') and public.has_capability(company_id, 'crm.write'));

grant select, insert, update, delete on table crm.teams, crm.team_members to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. The functions an agent or a screen calls
-- ---------------------------------------------------------------------------

create or replace function crm.upsert_team(p_company_id uuid, p_slug text, p_patch jsonb default '{}'::jsonb)
returns crm.teams
language plpgsql
as $$
declare
  v_fields constant text[] := array['name', 'description', 'channel_kind', 'channel_ref'];
  v_bad    text;
  v_team   crm.teams%rowtype;
  v_new    crm.teams%rowtype;
begin
  perform crm.require(p_company_id, 'crm.write', 'writing a team');
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    raise exception 'crm_bad_patch: the fields of a team are given as a JSON object';
  end if;
  select k into v_bad from jsonb_object_keys(p_patch) k where k <> all (v_fields) order by k limit 1;
  if found then
    raise exception 'crm_unknown_field: a team has no field %; the fields are %', v_bad, array_to_string(v_fields, ', ');
  end if;
  if p_slug is null or p_slug !~ '^[a-z0-9][a-z0-9_-]*$' then
    raise exception 'crm_bad_slug: a team''s slug is lower case, digits, hyphens and underscores, not %', coalesce(p_slug, 'null');
  end if;

  insert into crm.teams (company_id, slug, name)
  values (p_company_id, p_slug, coalesce(nullif(btrim(p_patch ->> 'name'), ''), p_slug))
  on conflict (company_id, slug) do nothing;
  select * into v_team from crm.teams t
   where t.company_id = p_company_id and t.slug = p_slug
   for update;

  v_new := jsonb_populate_record(v_team, p_patch);
  if (v_new.channel_kind is null) <> (v_new.channel_ref is null) then
    raise exception 'crm_bad_channel: a team''s conversation is named by channel_kind and channel_ref together, or not at all';
  end if;
  update crm.teams t
     set name         = coalesce(nullif(btrim(v_new.name), ''), t.name),
         description  = v_new.description,
         channel_kind = v_new.channel_kind,
         channel_ref  = v_new.channel_ref
   where t.id = v_team.id
  returning * into v_team;
  return v_team;
end;
$$;

comment on function crm.upsert_team(uuid, text, jsonb) is
  'Creates the team of a slug, or changes it: each field the patch names takes its value, every other one keeps its own. The fields are name, description, channel_kind and channel_ref (the conversation the team keeps elsewhere, both or neither); any other key is refused by name, crm_unknown_field. A new team without a name takes its slug. Needs crm.write. Returns the team.';

create or replace function crm.join_team(
  p_company_id uuid,
  p_team_id    uuid,
  p_handle     text,
  p_is_agent   boolean default false
)
returns crm.team_members
language plpgsql
as $$
declare
  v_row crm.team_members%rowtype;
begin
  perform crm.require(p_company_id, 'crm.write', 'putting a member in a team');
  if p_handle is null or length(btrim(p_handle)) = 0 then
    raise exception 'crm_bad_handle: a member of a team is named by a handle';
  end if;
  if not exists (select 1 from crm.teams t where t.id = p_team_id and t.company_id = p_company_id) then
    raise exception 'crm_unknown_team: team % is not a team of company %', p_team_id, p_company_id;
  end if;
  insert into crm.team_members (company_id, team_id, handle, is_agent)
  values (p_company_id, p_team_id, btrim(p_handle), coalesce(p_is_agent, false))
  on conflict (company_id, team_id, handle) do update
     set left_at   = null,
         joined_at = case when crm.team_members.left_at is null then crm.team_members.joined_at else now() end,
         is_agent  = excluded.is_agent
  returning * into v_row;
  return v_row;
end;
$$;

comment on function crm.join_team(uuid, uuid, text, boolean) is
  'Puts a handle — a person or an agent — in a team of the same company. A member who had left joins again on the same row: left_at goes back to null and joined_at is the day of the return. A member already in it stays, with is_agent as given. Refuses a team of another company, crm_unknown_team. Needs crm.write.';

create or replace function crm.leave_team(p_company_id uuid, p_team_id uuid, p_handle text)
returns crm.team_members
language plpgsql
as $$
declare
  v_row crm.team_members%rowtype;
begin
  perform crm.require(p_company_id, 'crm.write', 'taking a member out of a team');
  update crm.team_members m
     set left_at = coalesce(m.left_at, now())
   where m.company_id = p_company_id and m.team_id = p_team_id and m.handle = btrim(p_handle)
  returning * into v_row;
  if not found then
    raise exception 'crm_not_a_member: % was never in team %', p_handle, p_team_id;
  end if;
  return v_row;
end;
$$;

comment on function crm.leave_team(uuid, uuid, text) is
  'Takes a member out of a team by setting left_at; the row stays, so the membership is remembered. Leaving twice keeps the first date. Refuses a handle that was never in it, crm_not_a_member. Needs crm.write.';

create or replace function crm.team_list(p_company_id uuid, p_member text default null)
returns table (
  id           uuid,
  slug         text,
  name         text,
  description  text,
  channel_kind text,
  channel_ref  text,
  members      jsonb,
  cards        integer,
  open_deals   integer
)
language plpgsql
stable
as $$
begin
  perform crm.require(p_company_id, 'crm.read', 'reading the teams');
  return query
  with current_members as (
    select m.team_id, m.handle, m.is_agent, m.joined_at
      from crm.team_members m
     where m.company_id = p_company_id and m.left_at is null
  ),
  handles as (
    select t.id as team_id, t.slug as handle from crm.teams t where t.company_id = p_company_id
    union
    select cm.team_id, cm.handle from current_members cm
  )
  select t.id, t.slug, t.name, t.description, t.channel_kind, t.channel_ref,
         coalesce((select jsonb_agg(jsonb_build_object('handle', cm.handle, 'is_agent', cm.is_agent,
                                                       'joined_at', cm.joined_at)
                                    order by cm.is_agent, cm.handle)
                     from current_members cm where cm.team_id = t.id), '[]'::jsonb),
         (select count(*)::integer from crm.cards k
           where k.company_id = p_company_id
             and k.owner in (select h.handle from handles h where h.team_id = t.id)),
         (select count(*)::integer from crm.deals d
           where d.company_id = p_company_id and d.closed_at is null
             and d.owner in (select h.handle from handles h where h.team_id = t.id))
    from crm.teams t
   where t.company_id = p_company_id
     and (p_member is null
          or t.slug = btrim(p_member)
          or exists (select 1 from current_members cm where cm.team_id = t.id and cm.handle = btrim(p_member)))
   order by t.name, t.slug;
end;
$$;

comment on function crm.team_list(uuid, text) is
  'The teams of a company — or, with p_member, those a handle is in now — each with its members now (persons first, then agents), the conversation it keeps elsewhere, and how many cards and open deals are owned by the team''s slug or by one of its members'' handles. Needs crm.read.';

-- ---------------------------------------------------------------------------
-- 3. The archive of a company carries the teams
-- ---------------------------------------------------------------------------

create or replace function crm.archive_tables()
returns table (
  table_name  text,
  disposition text,
  reason      text,
  via_column  text,
  via_table   text,
  load_order  integer
)
language sql
immutable
as $$
  values
    ('pipelines'::text,       'exported'::text, null::text, null::text, null::text, 1),
    ('stages',                'exported',       null,       null,       null,       2),
    ('segments',              'exported',       null,       null,       null,       3),
    ('cards',                 'exported',       null,       null,       null,       4),
    ('segment_members',       'exported',       null,       null,       null,       5),
    ('deals',                 'exported',       null,       null,       null,       6),
    ('activities',            'exported',       null,       null,       null,       7),
    ('deal_documents',        'exported',       null,       null,       null,       8),
    ('generic_email_domains', 'exported',       null,       null,       null,       9),
    ('teams',                 'exported',       null,       null,       null,       10),
    ('team_members',          'exported',       null,       null,       null,       11);
$$;

comment on function crm.archive_tables() is
  'What an archive of one company does with each table of this module: all eleven travel — a relationship is the company''s as much as its books, the documents its deals carry with it, the generic e-mail domains the company added for itself (the installation''s rows belong to no company), and the teams that work it. Read by `public.company_archive_tables()`.';

-- ---------------------------------------------------------------------------
-- 4. Privileges, by name
-- ---------------------------------------------------------------------------

revoke execute on function crm.upsert_team(uuid, text, jsonb) from public, anon;
revoke execute on function crm.join_team(uuid, uuid, text, boolean) from public, anon;
revoke execute on function crm.leave_team(uuid, uuid, text) from public, anon;
revoke execute on function crm.team_list(uuid, text) from public, anon;
revoke execute on function crm.archive_tables() from public, anon;

grant execute on function crm.upsert_team(uuid, text, jsonb) to authenticated, service_role;
grant execute on function crm.join_team(uuid, uuid, text, boolean) to authenticated, service_role;
grant execute on function crm.leave_team(uuid, uuid, text) to authenticated, service_role;
grant execute on function crm.team_list(uuid, text) to authenticated, service_role;
grant execute on function crm.archive_tables() to authenticated, service_role;
