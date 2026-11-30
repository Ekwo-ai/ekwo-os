-- A statement follows the one closed before it.
--
-- `bank_statement_continuity` took for the previous statement the last one
-- closed on or before this statement's period start. A nightly statement read
-- from a bank API opens at the previous night's closing balance, but its
-- period starts at its oldest new line — and a line the bank booked late is
-- dated before the previous night's balance day. The view then compared it
-- with an older night and showed `is_broken` by the amount the skipped night
-- brought, though nothing was missing.
--
-- The previous statement is now the one just before it in the order of the
-- account's statements: by closing day, then by the bank's number on a same
-- day, then by import — leaving out a statement that lists a line of this
-- one, which is a part of it and not the one before it (a fortnight inside
-- the month that restates it, whichever was imported first). A statement read
-- from a file chains as before — one period after the other closes on a later
-- day — and two statements closing the same day now follow each other instead
-- of both reaching back to the day before.
--
-- The columns, their order and their types are the same, so the view is
-- replaced in place and keeps its comment and its grants;
-- `import_bank_statement()` reads it unchanged. A project without this
-- migration keeps the older choice.

create or replace view ekwo.bank_statement_continuity
with (security_invoker = true) as
select s.id                as statement_id,
       s.company_id,
       s.bank_account_id,
       s.statement_ref,
       s.sequence_number,
       coalesce(s.period_start, s.statement_date) as period_start,
       s.statement_date,
       s.balance_start,
       p.id                as previous_statement_id,
       p.statement_ref     as previous_statement_ref,
       p.statement_date    as previous_statement_date,
       p.balance_end_declared as previous_balance_end,
       s.balance_start - p.balance_end_declared as balance_gap,
       case when s.sequence_number is null or p.sequence_number is null then null
            when extract(year from s.statement_date) > extract(year from p.statement_date)
                 and s.sequence_number <= p.sequence_number
              then greatest(s.sequence_number - 1, 0)
            else s.sequence_number - p.sequence_number - 1 end as missing_statements,
       (p.id is not null and s.balance_start <> p.balance_end_declared) as is_broken,
       p.sequence_number   as previous_sequence_number
  from ekwo.bank_statements s
  left join lateral (
    select q.*
      from ekwo.bank_statements q
     where q.bank_account_id = s.bank_account_id
       and (q.statement_date, coalesce(q.sequence_number, -1), q.created_at, q.id)
         < (s.statement_date, coalesce(s.sequence_number, -1), s.created_at, s.id)
       -- A statement that lists a line of this one is a part of it — the
       -- fortnight inside the month — and not the one before it.
       and not exists (
         select 1
           from ekwo.bank_statement_lines mine
           join ekwo.bank_statement_lines theirs on theirs.transaction_id = mine.transaction_id
          where mine.statement_id = s.id
            and theirs.statement_id = q.id)
     order by q.statement_date desc, coalesce(q.sequence_number, -1) desc, q.created_at desc, q.id desc
     limit 1
  ) p on true;
