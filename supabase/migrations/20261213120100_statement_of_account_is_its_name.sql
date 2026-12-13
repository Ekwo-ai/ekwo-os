-- Ekwo OS — the statement of account of a contact is `statement_of_account()`.
--
-- "Statement" names three things in Ekwo — a financial statement, a bank
-- statement and the statement of account of one contact — and the glossary
-- gives each its own name (`docs/glossary.md`). `contact_statement()` becomes
-- `statement_of_account()`, announced in `docs/releasing.md` ("Names that
-- change before 1.0").
--
-- `statement_of_account()` is `contact_statement()` as it stands, under its
-- new name, read from the catalogue: the same arguments, the same rows, the
-- same refusals. `contact_statement()` stays, for one minor release, as a
-- wrapper over it. The REST call `/rpc/contact_statement` keeps answering;
-- `/rpc/statement_of_account` is the one to call. Additive.

set search_path = ekwo, pg_temp;

do $$
declare
  v_def text := pg_get_functiondef('ekwo.contact_statement(uuid, uuid, date, date)'::regprocedure);
  v_new text := replace(v_def, 'FUNCTION ekwo.contact_statement(', 'FUNCTION ekwo.statement_of_account(');
begin
  if v_new = v_def then
    raise exception 'statement_of_account_is_its_name: contact_statement() is not the function this migration was written against.';
  end if;
  execute v_new;
  execute format('comment on function statement_of_account(uuid, uuid, date, date) is %L',
                 obj_description('ekwo.contact_statement(uuid, uuid, date, date)'::regprocedure, 'pg_proc'));
end;
$$;

create or replace function contact_statement(p_company_id uuid, p_contact_id uuid, p_from date, p_to date)
returns table (row_kind text, entry_date date, journal_code text, entry_id uuid, entry_number text,
               entry_line_id uuid, document_id uuid, document_number text, doc_type doc_type,
               account_id uuid, account_code text, account_name text, line_name text, reference text,
               date_maturity date, debit numeric, credit numeric, running_balance numeric,
               matching_number text, matched_amount numeric, open_amount numeric, matching_state text)
language sql
stable
set search_path = ekwo, pg_temp
as $$
  select * from statement_of_account(p_company_id, p_contact_id, p_from, p_to);
$$;

comment on function contact_statement(uuid, uuid, date, date) is
  'Deprecated: the former name of statement_of_account(), which it calls with the same arguments and whose rows it answers. Call statement_of_account(); this name is removed in 0.38.0.';

revoke execute on function statement_of_account(uuid, uuid, date, date) from public;
grant execute on function statement_of_account(uuid, uuid, date, date) to authenticated, service_role;
