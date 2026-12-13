-- Ekwo OS — the periodic tax return is computed by `tax_return()`.
--
-- `vat_return()` computes the periodic return of every country — a VAT
-- return, a GST return, a sales tax return — from the boxes of the form the
-- pack declares. Its name said one régime among several; from this release
-- the function is `tax_return()`, announced in `docs/releasing.md` ("Names
-- that change before 1.0").
--
-- `tax_return()` is `vat_return()` as it stands, under its new name: read
-- from the catalogue, so nothing of the latest definition moves — the same
-- arguments, the same rows, the same refusals. `vat_return()` stays, for one
-- minor release, as a wrapper over it that answers the same rows, and the
-- functions of the socle that read the return (`filing_drift()`,
-- `instalment_plan()`, `prepare_filing()`, `supersede_filing()`) call the new
-- name. The REST call `/rpc/vat_return` keeps answering; `/rpc/tax_return` is
-- the one to call. Additive.

set search_path = ekwo, pg_temp;

do $$
declare
  v_def text := pg_get_functiondef('ekwo.vat_return(uuid, date, date, text)'::regprocedure);
  v_new text := replace(v_def, 'FUNCTION ekwo.vat_return(', 'FUNCTION ekwo.tax_return(');
  v_fn  regprocedure;
begin
  if v_new = v_def then
    raise exception 'tax_return_is_the_periodic_return: vat_return() is not the function this migration was written against.';
  end if;
  execute v_new;

  foreach v_fn in array array[
    'ekwo.filing_drift(uuid)'::regprocedure,
    'ekwo.instalment_plan(uuid, date, date)'::regprocedure,
    'ekwo.prepare_filing(uuid, date, date, text)'::regprocedure,
    'ekwo.supersede_filing(uuid)'::regprocedure
  ] loop
    v_def := pg_get_functiondef(v_fn);
    v_new := replace(v_def, 'from vat_return(', 'from tax_return(');
    if v_new = v_def then
      raise exception 'tax_return_is_the_periodic_return: % no longer reads vat_return() the way this migration expects.', v_fn;
    end if;
    execute v_new;
  end loop;

  execute format('comment on function tax_return(uuid, date, date, text) is %L',
                 obj_description('ekwo.vat_return(uuid, date, date, text)'::regprocedure, 'pg_proc'));
end;
$$;

create or replace function vat_return(
  p_company_id uuid, p_from date, p_to date, p_report_code text default null)
returns table (box text, kind text, amount numeric, computed boolean, name text, sequence integer,
               print_sequence integer, hidden boolean, report_code text)
language sql
stable
set search_path = ekwo, pg_temp
as $$
  select * from tax_return(p_company_id, p_from, p_to, p_report_code);
$$;

comment on function vat_return(uuid, date, date, text) is
  'Deprecated: the former name of tax_return(), which it calls with the same arguments and whose rows it answers. Call tax_return(); this name is removed in 0.38.0.';

revoke execute on function tax_return(uuid, date, date, text) from public;
grant execute on function tax_return(uuid, date, date, text) to authenticated, service_role;
