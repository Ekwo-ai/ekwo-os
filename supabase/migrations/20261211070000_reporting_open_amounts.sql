-- Ekwo OS — what is still open on a line, and since when, read from a
-- reporting tool.
--
-- An aged balance is what a controller asks of the books right after the
-- trial balance. `reporting_documents` says what is left to pay on an invoice;
-- it does not hold a payment nobody matched yet, an opening balance or an
-- entry written by hand, which the ledger counts in what a customer owes. The
-- line knows: how much of it was matched, and the day it falls due. Neither
-- was on `reporting_entry_lines`.
--
-- Two columns, at the end of that view:
--
-- - `due_date`, the day the line falls due, or the day of its entry when it
--   names none — the day `aged_balance()` counts from;
-- - `amount_open`, the part of `balance` no matching has settled, signed like
--   it: positive is owed to the company, negative is owed by it.
--
-- Both are empty on an account whose lines are never matched, where the
-- question has no answer.
--
-- **One question, one answer.** Over the lines of the receivable accounts
-- booked up to a day, `amount_open` summed by how late `due_date` is on that
-- day is `aged_balance()` on that day; over the payable accounts, the same
-- with the sign turned around. As there, a matching counts whatever day it was
-- made: the past is aged with what is known today.
--
-- Additive: the columns of the view keep their names, their order and their
-- meaning, its filter and its grants are unchanged, and nothing else is
-- touched. `create or replace` keeps the grants and not the options, so
-- `security_barrier` is said again.

create or replace view ekwo.reporting_entry_lines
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
       l.matching_number,
       case when a.reconcilable then coalesce(l.date_maturity, e.entry_date) end as due_date,
       case when a.reconcilable
            then sign(l.balance) * (abs(l.balance) - l.matched_amount) end as amount_open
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
  'One row per line of a posted entry — the lines journal_book() and trial_balance() read, drafts left out. debit and credit are in the company''s currency (currency_code); balance is debit minus credit, the signed amount. amount_open is the part of balance no matching has settled, signed like it, and due_date the day the line falls due (the entry''s when it names none): summed by how late that is, they are aged_balance(); both are null on an account whose lines are never matched. entry_kind is normal, opening or closing. Rows of the companies where a key issued for the reading login holds entries.read and settings.read (reporting_companies()); contact_name needs contacts.read.';
