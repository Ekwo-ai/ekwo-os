-- Ekwo OS — a bank statement line is settled by `settle_from_bank_statement()`.
--
-- "Statement" names three things in Ekwo (`docs/glossary.md`), and the
-- function that books the payment a bank statement line is, and matches it
-- against open items, now says which one: `settle_from_statement()` becomes
-- `settle_from_bank_statement()`, announced in `docs/releasing.md` ("Names
-- that change before 1.0").
--
-- `settle_from_bank_statement()` is `settle_from_statement()` as it stands,
-- under its new name, read from the catalogue: the same arguments and
-- defaults, the same answer, the same refusals, the same session flag for
-- `bank_transactions_guard()`. `settle_from_statement()` stays, for one minor
-- release, as a wrapper over it. `auto_settle()` calls the new name, and the
-- refusal of `bank_transactions_guard()` names it. The REST call
-- `/rpc/settle_from_statement` keeps answering;
-- `/rpc/settle_from_bank_statement` is the one to call. Additive.

set search_path = ekwo, pg_temp;

do $$
declare
  v_def text := pg_get_functiondef('ekwo.settle_from_statement(uuid, uuid[], numeric[], jsonb)'::regprocedure);
  v_new text := replace(v_def, 'FUNCTION ekwo.settle_from_statement(', 'FUNCTION ekwo.settle_from_bank_statement(');
begin
  if v_new = v_def then
    raise exception 'settle_from_bank_statement_is_its_name: settle_from_statement() is not the function this migration was written against.';
  end if;
  execute v_new;

  v_def := pg_get_functiondef('ekwo.auto_settle(uuid, date, date, boolean)'::regprocedure);
  v_new := replace(v_def, 'perform settle_from_statement(', 'perform settle_from_bank_statement(');
  if v_new = v_def then
    raise exception 'settle_from_bank_statement_is_its_name: auto_settle() no longer calls settle_from_statement() the way this migration expects.';
  end if;
  execute v_new;

  v_def := pg_get_functiondef('ekwo.bank_transactions_guard()'::regprocedure);
  v_new := replace(v_def, 'are written by settle_from_statement(),', 'are written by settle_from_bank_statement(),');
  if v_new = v_def then
    raise exception 'settle_from_bank_statement_is_its_name: bank_transactions_guard() no longer says what this migration expects.';
  end if;
  execute v_new;

  execute format('comment on function settle_from_bank_statement(uuid, uuid[], numeric[], jsonb) is %L',
                 obj_description('ekwo.settle_from_statement(uuid, uuid[], numeric[], jsonb)'::regprocedure, 'pg_proc'));
end;
$$;

create or replace function settle_from_statement(
  p_transaction_id uuid, p_line_ids uuid[] default null, p_amounts numeric[] default null,
  p_extra_lines jsonb default null)
returns bank_transactions
language sql
volatile
set search_path = ekwo, pg_temp
as $$
  select * from settle_from_bank_statement(p_transaction_id, p_line_ids, p_amounts, p_extra_lines);
$$;

comment on function settle_from_statement(uuid, uuid[], numeric[], jsonb) is
  'Deprecated: the former name of settle_from_bank_statement(), which it calls once with the same arguments and whose answer it returns. Call settle_from_bank_statement(); this name is removed in 0.38.0.';

revoke execute on function settle_from_bank_statement(uuid, uuid[], numeric[], jsonb) from public;
grant execute on function settle_from_bank_statement(uuid, uuid[], numeric[], jsonb) to authenticated, service_role;
