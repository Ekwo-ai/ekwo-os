-- Ekwo OS — the books, as rows a reporting tool reads.
--
-- A controller builds dashboards in a BI tool or a spreadsheet, and those
-- tools connect to Postgres with a login and run SELECT. The tables of the
-- socle are internal, and their row level security asks who signed in to the
-- API, which a database login is not. This file gives such a tool a contract
-- of its own: six read-only views, one row per fact, columns named for a
-- person, and one role, `ekwo_reporting`, that may read them and nothing else.
--
-- **One question, one answer.** Every view reads the tables the reports read,
-- with the same filter:
--
-- - `reporting_entry_lines` is the journal book: the posted lines, as
--   `journal_book()` and `trial_balance()` read them (`state = 'posted'`,
--   nothing else left out — a reversal is a posted entry like any other). Its
--   debit and credit, summed over a period, are those two readers' figures;
-- - `reporting_analytic_shares` is what `analytic_report()` adds up: the
--   lines of income and expense outside the closing, and the fixed-asset
--   lines of ordinary entries, split by value — plus, per line and per axis,
--   the part no value carries, which the report calls *unassigned*. Summed
--   per axis it gives the report's total;
-- - `reporting_accounts`, `reporting_fiscal_years`, `reporting_analytic_axes`
--   and `reporting_analytic_values` are the dimensions those rows join on.
--
-- **Which companies.** A view is read with its owner's rights, so the role
-- that reads it needs no right on any table. Each view filters on the
-- companies of the machine keys issued for the login that reads it
-- (`api_keys.database_role`, section 2), one per company: a key names the
-- login, and the login is `session_user`, which `set role` does not change.
-- Each key is bounded by `key_holds()` exactly as a presented key is — its
-- capabilities, its withdrawal, its expiry and what its issuer still holds.
-- Lines and analytic shares need `entries.read` and `settings.read`, as
-- `analytic_report()` does and as `journal_book()` does through the policies
-- of `accounts` and `journals`; a contact's name needs `contacts.read`, as it
-- does under the policy of `contacts`; the dimensions need `settings.read`.
--
-- The filter, `reporting_companies()`, reads no setting a session can write:
-- not `request.jwt.claims` (so not `auth.uid()`), not `ekwo.api_key`. A login
-- that writes either of them reads what it read before. It follows that the
-- views answer only an `ekwo_reporting` login: a person signed in, or a key
-- presented the usual way, reads nothing through them — they read the tables
-- under their policies, and the reports.
--
-- `security_barrier` keeps a condition the caller writes from being evaluated
-- before the company filter, so no function of the caller sees a row of a
-- company it was not given.
--
-- Additive: six views, one role, their grants, one nullable column on
-- `api_keys` and the function that reads it; `create_api_key()` takes the
-- login as an optional last argument and `use_api_key()` refuses a key issued
-- for one. Every helper the policies call is left as it was, and a key whose
-- column is empty — every key issued before — is resolved exactly as it was.
-- A view holds on to the columns it reads: a later migration that drops or
-- retypes one of them drops these views first and creates them again after,
-- as `20261123203000` does for the document views.

-- ---------------------------------------------------------------------------
-- 1. The role a reporting tool logs in under
--
-- No login of its own: an operator creates the login a tool uses and makes it
-- a member (`create role … login … in role ekwo_reporting`). Created once per
-- cluster; a database that already has it keeps it as it is.
-- ---------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'ekwo_reporting') then
    create role ekwo_reporting nologin;
  end if;
end;
$$;

comment on role ekwo_reporting is
  'Ekwo OS: reads the reporting views (ekwo.reporting_*, budgets.reporting_lines) and nothing else. A BI login is made a member of it; which companies it sees are those of the live keys issued for that login (api_keys.database_role).';

grant usage on schema ekwo to ekwo_reporting;

-- ---------------------------------------------------------------------------
-- 2. The companies of a login: the keys issued for it
--
-- A BI login presents no key: it connects with its own password. A key names
-- the login it is issued for, and that login holds every live key naming it.
-- Nothing secret is stored on the role, where every other login could read
-- it. The login's keys are read here and nowhere else: no helper of the
-- policies sees them, so such a session is never a person, never a presented
-- key and never the installer, and it is granted no table. It does not stamp
-- `last_used_at`: a BI tool may read in a read-only transaction. Issuing and
-- withdrawing a bound key are audited like any key's.
-- ---------------------------------------------------------------------------

alter table ekwo.api_keys add column database_role name;

comment on column ekwo.api_keys.database_role is
  'The database login this key is issued for, or null. A session of that login (session_user) reads the reporting views of the key''s company without presenting it; the key is never presented (api_key_bound_to_login). Set when the key is issued, never afterwards.';

create function ekwo.reporting_companies(p_capability text)
returns uuid[]
language sql
stable
security definer
set search_path = ekwo, pg_temp
as $$
  select coalesce(array_agg(distinct k.company_id), '{}'::uuid[])
    from api_keys k
   where k.database_role = session_user
     and key_holds(k, k.company_id, p_capability);
$$;

comment on function ekwo.reporting_companies(text) is
  'The companies the reporting views show this session: those of the keys issued for its login (database_role = session_user), each bounded by key_holds() — capability, withdrawal, expiry, issuer — as a presented key is. Reads no setting a session can write (neither request.jwt.claims nor ekwo.api_key), so a person or a presented key gets an empty array.';

revoke execute on function ekwo.reporting_companies(text) from public, anon, authenticated, service_role;
grant execute on function ekwo.reporting_companies(text) to ekwo_reporting;


-- ---------------------------------------------------------------------------
-- 3. The posted lines
-- ---------------------------------------------------------------------------

create view ekwo.reporting_entry_lines
  with (security_barrier = true) as
select l.id                 as entry_line_id,
       e.company_id,
       co.name              as company_name,
       co.currency_code,
       e.fiscal_year_id,
       fy.name              as fiscal_year_name,
       e.journal_id,
       j.code               as journal_code,
       j.name               as journal_name,
       e.id                 as entry_id,
       e.number             as entry_number,
       e.entry_date,
       e.kind::text         as entry_kind,
       e.reference,
       e.description        as entry_description,
       e.document_id,
       l.sequence           as line_sequence,
       l.name               as line_label,
       l.account_id,
       a.code               as account_code,
       a.name               as account_name,
       a.account_type::text as account_type,
       a.internal_group     as account_group,
       l.contact_id,
       ct.name              as contact_name,
       l.debit,
       l.credit,
       l.balance,
       l.matching_number
  from ekwo.entries e
  join ekwo.entry_lines l on l.entry_id = e.id and l.company_id = e.company_id
  join ekwo.companies co on co.id = e.company_id
  join ekwo.journals j on j.id = e.journal_id
  join ekwo.accounts a on a.id = l.account_id
  left join ekwo.fiscal_years fy on fy.id = e.fiscal_year_id
  left join ekwo.contacts ct
         on ct.id = l.contact_id
        and ct.company_id = any ((select ekwo.reporting_companies('contacts.read'))::uuid[])
 where e.state = 'posted'
   and e.company_id = any ((select ekwo.reporting_companies('entries.read'))::uuid[])
   and e.company_id = any ((select ekwo.reporting_companies('settings.read'))::uuid[]);

comment on view ekwo.reporting_entry_lines is
  'One row per line of a posted entry — the lines journal_book() and trial_balance() read, drafts left out. debit and credit are in the company''s currency (currency_code); balance is debit minus credit, the signed amount. entry_kind is normal, opening or closing. Rows of the companies where a key issued for the reading login holds entries.read and settings.read (reporting_companies()); contact_name needs contacts.read.';

-- ---------------------------------------------------------------------------
-- 4. The analytic shares of those lines
--
-- One row per share a line carries on an axis, and one more per line and per
-- axis for the part no value of that axis carries (`value_id` null,
-- `is_assigned` false) — a line split nowhere on an axis has exactly that
-- row, at 100 %. So the rows of one axis add up to the lines in scope,
-- whatever their split, and "which lines carry no code" is a filter.
-- ---------------------------------------------------------------------------

create view ekwo.reporting_analytic_shares
  with (security_barrier = true) as
with scope as (
  select l.id as entry_line_id, l.company_id, e.entry_date, e.fiscal_year_id,
         e.kind::text as entry_kind, l.account_id, a.code as account_code,
         -- The group analytic_report() sorts a line into.
         case when a.internal_group in ('income', 'expense') then a.internal_group
              else 'fixed_assets' end as report_group,
         l.balance
    from ekwo.entry_lines l
    join ekwo.entries e on e.id = l.entry_id
    join ekwo.accounts a on a.id = l.account_id
   where e.state = 'posted'
     and ((a.internal_group in ('income', 'expense') and e.kind <> 'closing')
          or (a.account_type = 'asset_fixed' and e.kind = 'normal'))
     and l.company_id = any ((select ekwo.reporting_companies('entries.read'))::uuid[])
     and l.company_id = any ((select ekwo.reporting_companies('settings.read'))::uuid[])
)
select s.entry_line_id, s.company_id, s.entry_date, s.fiscal_year_id, s.entry_kind,
       s.account_id, s.account_code, s.report_group,
       x.id as axis_id, x.code as axis_code, x.name as axis_name,
       v.id as value_id, v.code as value_code, v.name as value_name,
       sh.percentage, sh.amount,
       true as is_assigned
  from scope s
  join ekwo.entry_line_analytics sh on sh.entry_line_id = s.entry_line_id
  join ekwo.analytic_values v on v.id = sh.analytic_value_id
  join ekwo.analytic_axes x on x.id = v.axis_id
union all
select s.entry_line_id, s.company_id, s.entry_date, s.fiscal_year_id, s.entry_kind,
       s.account_id, s.account_code, s.report_group,
       x.id, x.code, x.name,
       null, null, null,
       100 - coalesce(sum(sh.percentage), 0),
       s.balance - coalesce(sum(sh.amount), 0),
       false
  from scope s
  join ekwo.analytic_axes x on x.company_id = s.company_id
  left join (ekwo.entry_line_analytics sh
             join ekwo.analytic_values v on v.id = sh.analytic_value_id)
         on sh.entry_line_id = s.entry_line_id and v.axis_id = x.id
 group by s.entry_line_id, s.company_id, s.entry_date, s.fiscal_year_id, s.entry_kind,
          s.account_id, s.account_code, s.report_group, s.balance, x.id, x.code, x.name
having coalesce(sum(sh.percentage), 0) < 100;

comment on view ekwo.reporting_analytic_shares is
  'The lines analytic_report() reads — income and expense outside the closing, fixed assets in ordinary entries — one row per share on an axis, plus one row per line and axis for the part no value carries (value_id null, is_assigned false). amount is signed like balance, debit minus credit; the rows of one axis add up to the lines. Same companies as reporting_entry_lines.';

-- ---------------------------------------------------------------------------
-- 5. The dimensions
-- ---------------------------------------------------------------------------

create view ekwo.reporting_accounts
  with (security_barrier = true) as
select a.id                 as account_id,
       a.company_id,
       a.code               as account_code,
       a.name               as account_name,
       a.account_type::text as account_type,
       a.internal_group     as account_group,
       a.parent_id          as parent_account_id,
       a.deprecated
  from ekwo.accounts a
 where a.company_id = any ((select ekwo.reporting_companies('settings.read'))::uuid[]);

comment on view ekwo.reporting_accounts is
  'The chart of accounts of each company where a key issued for the reading login holds settings.read. account_group is asset, liability, equity, income, expense or off_balance, the internal_group trial_balance() reports.';

create view ekwo.reporting_fiscal_years
  with (security_barrier = true) as
select f.id         as fiscal_year_id,
       f.company_id,
       f.name       as fiscal_year_name,
       f.start_date,
       f.end_date,
       f.is_closed
  from ekwo.fiscal_years f
 where f.company_id = any ((select ekwo.reporting_companies('settings.read'))::uuid[]);

comment on view ekwo.reporting_fiscal_years is
  'The financial years of each company where a key issued for the reading login holds settings.read.';

create view ekwo.reporting_analytic_axes
  with (security_barrier = true) as
select x.id   as axis_id,
       x.company_id,
       x.code as axis_code,
       x.name as axis_name,
       x.active
  from ekwo.analytic_axes x
 where x.company_id = any ((select ekwo.reporting_companies('settings.read'))::uuid[]);

comment on view ekwo.reporting_analytic_axes is
  'The analytic axes (project, cost centre, site…) of each company where a key issued for the reading login holds settings.read.';

create view ekwo.reporting_analytic_values
  with (security_barrier = true) as
select v.id        as value_id,
       v.company_id,
       v.axis_id,
       x.code      as axis_code,
       v.code      as value_code,
       v.name      as value_name,
       v.parent_id as parent_value_id,
       v.active
  from ekwo.analytic_values v
  join ekwo.analytic_axes x on x.id = v.axis_id
 where v.company_id = any ((select ekwo.reporting_companies('settings.read'))::uuid[]);

comment on view ekwo.reporting_analytic_values is
  'The values of each analytic axis, with the value above them when the axis is a tree, of each company where a key issued for the reading login holds settings.read.';

-- ---------------------------------------------------------------------------
-- 6. Grants
--
-- To the reporting role only. A person reads the tables, under their
-- policies, and the reports; `anon`, `authenticated` and `service_role` get
-- nothing here. Functions called by a view are checked against the reader,
-- so the role is given the one function the views call, `reporting_companies()` (section 2).
-- ---------------------------------------------------------------------------

revoke all on table ekwo.reporting_entry_lines     from public, anon, authenticated, service_role;
revoke all on table ekwo.reporting_analytic_shares from public, anon, authenticated, service_role;
revoke all on table ekwo.reporting_accounts        from public, anon, authenticated, service_role;
revoke all on table ekwo.reporting_fiscal_years    from public, anon, authenticated, service_role;
revoke all on table ekwo.reporting_analytic_axes   from public, anon, authenticated, service_role;
revoke all on table ekwo.reporting_analytic_values from public, anon, authenticated, service_role;

grant select on table ekwo.reporting_entry_lines     to ekwo_reporting;
grant select on table ekwo.reporting_analytic_shares to ekwo_reporting;
grant select on table ekwo.reporting_accounts        to ekwo_reporting;
grant select on table ekwo.reporting_fiscal_years    to ekwo_reporting;
grant select on table ekwo.reporting_analytic_axes   to ekwo_reporting;
grant select on table ekwo.reporting_analytic_values to ekwo_reporting;

-- ---------------------------------------------------------------------------
-- 7. Issuing a key for a login, and never presenting it
--
-- `use_api_key()` is the one door a key is presented through; a key issued
-- for a login is refused there, so it never stands for anybody over the API.
-- ---------------------------------------------------------------------------

create or replace function ekwo.use_api_key(p_secret text)
returns ekwo.api_keys
language plpgsql
security definer
set search_path = ekwo, pg_temp
as $$
declare
  v_row api_keys%rowtype;
begin
  select * into v_row
    from api_keys
   where key_hash = encode(sha256(convert_to(coalesce(p_secret, ''), 'UTF8')), 'hex');

  if v_row.id is null then
    raise exception 'unknown_api_key: that is not a key of this installation'
      using errcode = '42501';
  end if;
  if v_row.database_role is not null then
    raise exception 'api_key_bound_to_login: that key is issued for a database login, which holds it by connecting as itself; it is never presented'
      using errcode = '42501';
  end if;
  if v_row.revoked_at is not null then
    raise exception 'api_key_revoked: that key was withdrawn on %', v_row.revoked_at
      using errcode = '42501';
  end if;
  if v_row.expires_at is not null and v_row.expires_at <= now() then
    raise exception 'api_key_expired: that key expired on %', v_row.expires_at
      using errcode = '42501';
  end if;

  -- Transaction-local: the key is presented for the work at hand and not for
  -- the life of a connection somebody else may inherit from a pool.
  perform set_config('ekwo.api_key', v_row.key_hash, true);

  -- Recorded where it can be. A read request runs in a read-only transaction
  -- and an UPDATE in one is refused, which would fail the request the key was
  -- presented for.
  if not current_setting('transaction_read_only')::boolean then
    perform touch_api_key(v_row.id);
  end if;

  return v_row;
end;
$$;

drop function ekwo.create_api_key(uuid, text, jsonb, timestamptz, text);

create function ekwo.create_api_key(
  p_company_id    uuid,
  p_name          text,
  p_capabilities  jsonb,
  p_expires_at    timestamptz default null,
  p_posting_mode  text default 'review',
  p_database_role name default null)
returns table (api_key_id uuid, secret text, prefix text, expires_at timestamptz, posting_mode text, database_role name)
language plpgsql
security definer
set search_path = ekwo, pg_temp
as $$
declare
  v_caps   text[] := coalesce(
    (select array_agg(value) from jsonb_array_elements_text(coalesce(p_capabilities, '[]'::jsonb)) as value),
    '{}');
  v_mode   text := coalesce(p_posting_mode, 'review');
  v_prefix text := left(replace(gen_random_uuid()::text, '-', ''), 12);
  v_secret text;
  v_cap    text;
  v_row    api_keys%rowtype;
  v_issuer uuid := acting_user();
begin
  if not is_installer() and not has_capability(p_company_id, 'members.manage') then
    raise exception 'not_allowed: issuing a key for this company needs members.manage'
      using errcode = '42501';
  end if;

  if v_mode not in ('review', 'autopilot') then
    raise exception 'bad_posting_mode: a key posts in review or in autopilot, not %', v_mode
      using errcode = '22023';
  end if;

  if v_mode = 'autopilot' then
    if not is_installer() and not has_capability(p_company_id, 'company.write') then
      raise exception 'not_allowed: issuing a key in autopilot needs company.write, the right that chooses how agents post in this company'
        using errcode = '42501';
    end if;
    if (select c.agent_posting from companies c where c.id = p_company_id) = 'review_only' then
      raise exception 'autopilot_forbidden: this company''s agent_posting is review_only, so no key posts in autopilot. Issue the key in review.'
        using errcode = '42501';
    end if;
    if agent_call() and agent_posting_mode(p_company_id) is distinct from 'autopilot' then
      raise exception 'agent_posting_by_a_person: a key in autopilot is issued by a person signed in, or by an agent whose own session already posts in autopilot here — never by an agent held to review.'
        using errcode = '42501';
    end if;
  end if;

  -- A login of the reporting role, and never one that may act as the owner of
  -- the schema (a superuser is one): that session is the installer, and a key
  -- must not make it somebody else.
  if p_database_role is not null then
    if not exists (select 1 from pg_roles r where r.rolname = p_database_role) then
      raise exception 'unknown_database_role: there is no login named % in this database', p_database_role
        using errcode = '22023';
    end if;
    if not pg_has_role(p_database_role, 'ekwo_reporting', 'MEMBER')
       or pg_has_role(p_database_role,
                      (select c.relowner from pg_class c where c.oid = 'ekwo.companies'::regclass),
                      'MEMBER') then
      raise exception 'database_role_not_reporting: a key is issued only for a login that is a member of ekwo_reporting and may not act as the owner of the schema, and % is not one', p_database_role
        using errcode = '42501';
    end if;
  end if;

  if cardinality(v_caps) = 0 then
    raise exception 'api_key_without_capability: name what this key may do; a key that may do nothing is a secret to look after for no reason';
  end if;

  foreach v_cap in array v_caps loop
    if v_cap not in (select code from capabilities) then
      raise exception 'unknown_capability: % is not a capability of this installation', v_cap;
    end if;
    -- Nobody mints a key stronger than they are, and this is only the first
    -- time it is checked. At every use `key_holds()` asks again whether the
    -- issuer still holds the capability, so a capability withdrawn from a
    -- person is withdrawn from the keys they issued.
    if not is_installer() and not has_capability(p_company_id, v_cap) then
      raise exception 'not_allowed: you do not hold % yourself, so you cannot put it on a key', v_cap
        using errcode = '42501';
    end if;
  end loop;

  v_secret := 'ekwo_' || v_prefix || '_' ||
              replace(gen_random_uuid()::text, '-', '') ||
              replace(gen_random_uuid()::text, '-', '');

  insert into api_keys (company_id, name, prefix, key_hash, capabilities, created_by, expires_at, posting_mode, database_role)
  values (p_company_id, p_name, v_prefix,
          encode(sha256(convert_to(v_secret, 'UTF8')), 'hex'),
          v_caps, v_issuer, p_expires_at, v_mode, p_database_role)
  returning * into v_row;

  return query select v_row.id, v_secret, v_row.prefix, v_row.expires_at, v_row.posting_mode, v_row.database_role;
end;
$$;

comment on function ekwo.create_api_key(uuid, text, jsonb, timestamptz, text, name) is
  'Issues a machine key on one company and returns the secret once. Only the hash is stored. No capability can be put on a key that the person issuing it does not hold, and at every use the key holds only what that person still holds (key_holds). A key issued while another key is presented records the person behind that key. p_posting_mode fixes how it posts a document, for good: review (the default) or autopilot, which needs company.write, is refused in a company that is review_only (autopilot_forbidden), and is refused to an agent not itself in autopilot there. p_database_role issues it for a database login, a member of ekwo_reporting that may not act as the owner of the schema (unknown_database_role, database_role_not_reporting): that login holds it by connecting, and it is never presented.';

revoke execute on function ekwo.create_api_key(uuid, text, jsonb, timestamptz, text, name) from public, anon;
grant execute on function ekwo.create_api_key(uuid, text, jsonb, timestamptz, text, name) to authenticated, service_role;
