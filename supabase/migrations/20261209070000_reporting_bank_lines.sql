-- Ekwo OS — the lines of the bank statements, as rows a reporting tool reads.
--
-- The reporting views gave a BI tool the lines of the books and the invoices
-- behind them. A controller's cash report reads the bank itself: what came in
-- and went out of each account, day by day, and which of those movements the
-- books have already matched to an entry. Only the statement line knows it.
--
-- **One question, one answer.** `reporting_bank_lines` reads
-- `bank_transactions` as they are, one row per statement line. Counted on
-- `state = 'pending'`, company by company, it is the `pending_bank_lines` of
-- `portfolio_lines()`, the bank lines still to reconcile a firm's cockpit
-- shows. A line is stored once, under the first statement that brought it
-- (`statement_id`), so summed over a bank account `amount` counts each
-- movement once, however the statements overlap. A reconciled line names the
-- entry that settled it (`entry_id`), the entry `reporting_entry_lines` holds.
--
-- **Which companies.** As every reporting view: those of the live keys issued
-- for the login that reads it (`reporting_companies()`), here holding
-- `bank.read`, the capability the policy of `bank_transactions` asks; a
-- contact's name needs `contacts.read`, as the other views ask. The
-- counterpart's account number and the raw line of the source are not
-- columns: a report reads the counterpart by its name or its contact.
--
-- Additive: one view and its grants. Nothing else changes.

create view ekwo.reporting_bank_lines
  with (security_barrier = true) as
select t.id                     as bank_line_id,
       t.company_id,
       co.name                  as company_name,
       t.bank_account_id,
       ba.name                  as bank_account_name,
       ba.account_id,
       t.statement_id,
       s.name                   as statement_name,
       s.statement_date,
       t.sequence               as line_sequence,
       t.transaction_date,
       t.value_date,
       t.amount,
       t.currency_code,
       co.currency_code         as company_currency_code,
       t.description,
       t.counterpart_name,
       t.reference,
       t.structured_reference,
       t.contact_id,
       ct.name                  as contact_name,
       t.state::text            as state,
       t.entry_id
  from ekwo.bank_transactions t
  join ekwo.companies co on co.id = t.company_id
  join ekwo.bank_accounts ba on ba.id = t.bank_account_id
  left join ekwo.bank_statements s on s.id = t.statement_id
  left join ekwo.contacts ct
         on ct.id = t.contact_id
        and ct.company_id = any ((select ekwo.reporting_companies('contacts.read'))::uuid[])
 where t.company_id = any ((select ekwo.reporting_companies('bank.read'))::uuid[]);

comment on view ekwo.reporting_bank_lines is
  'One row per bank statement line, stored once under the first statement that brought it (statement_id), for each bank account (bank_account_name; account_id is its account in reporting_accounts). amount is signed, positive is money in, in the line''s currency (currency_code). state is pending (still to reconcile), reconciled or ignored; a reconciled line names the entry that settled it (entry_id, in reporting_entry_lines). Counted on pending, it is pending_bank_lines of portfolio_lines(). Rows of the companies where a key issued for the reading login holds bank.read (reporting_companies()); contact_name needs contacts.read.';

revoke all on table ekwo.reporting_bank_lines from public, anon, authenticated, service_role;
grant select on table ekwo.reporting_bank_lines to ekwo_reporting;
