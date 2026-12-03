// The books of a company of the size the volume tests read: tens of
// thousands of contacts, a few hundred of them trading, a year of invoices,
// payments and bank lines, open lines that name nobody, documents and motifs.
// Generated in SQL from a fixed seed, so every run writes the same rows.
// Read by `tests/line_contacts_volume.test.ts`, `tests/sure_pairs_volume.test.ts`
// and `tests/financial_analysis_volume.test.ts`.

/**
 * The books. `t.company` names the company; `h()` is the fixed sequence (a
 * hash of a label, read as a number between 0 and 1) and `w()` an invented
 * word of so many syllables, so that no real company or person is named.
 */
export function volumeBooks(lines: number): string {
  return `
create function pg_temp.h(t text) returns double precision language sql immutable as
$$ select ('x' || substr(md5(t), 1, 8))::bit(32)::bigint / 4294967296.0 $$;
create function pg_temp.w(t text, n int) returns text language sql immutable as $$
  select initcap(string_agg((array['ka','lo','mer','vin','tor','sel','bra','quin','dal','rho','zen','fi','gor','nest','ul','pra'])
         [1 + floor(pg_temp.h(t || ':' || k) * 16)::int], '' order by k))
  from generate_series(1, n) k $$;

create temp table ids as
select c.id as company, c.miscellaneous_journal_id as journal, c.currency_code as currency,
  (select id from accounts where company_id = c.id and account_type = 'asset_receivable' and reconcilable order by code limit 1) as receivable,
  (select id from accounts where company_id = c.id and account_type = 'liability_payable' and reconcilable order by code limit 1) as payable,
  (select id from accounts where company_id = c.id and account_type = 'income' order by code limit 1) as income,
  (select id from accounts where company_id = c.id and account_type = 'expense' order by code limit 1) as expense,
  (select id from accounts where company_id = c.id and account_type = 'asset_cash' order by code limit 1) as bank
from companies c where c.id = current_setting('t.company')::uuid;

-- Two words of three syllables each, and for one contact in ten a third that
-- many companies end on. 300 customers, 150 suppliers, 50 both; the rest are
-- the people and organisations a company keeps without trading with them.
insert into contacts (company_id, name, contact_type, iban)
select i.company,
       pg_temp.w('a' || g, 3) || ' ' || pg_temp.w('b' || g, 3) ||
         case when pg_temp.h('c' || g) < 0.1
              then ' ' || (array['Trading','Services','Group','Partners','Logistics','Consulting','Systems','Studio','Foods','Works'])[1 + floor(pg_temp.h('d' || g) * 10)::int]
              else '' end,
       (case when g <= 300 then 'customer' when g <= 450 then 'supplier' when g <= 500 then 'both' else 'other' end)::contact_type,
       case when g % 100 = 7 then 'XX' || lpad(g::text, 14, '0') end
from ids i, generate_series(1, 21700) g;

-- An account in another scheme than an IBAN, on a few contacts: the value of
-- the scheme is what a statement line is compared with.
update contacts set account_scheme = 'account-number', account_identifier = 'AN-' || lpad(right(iban, 6), 8, '0')
 where company_id = current_setting('t.company')::uuid and right(iban, 4)::int % 300 = 7;

create temp table numbered as
select row_number() over (order by name, id) as n, id, name, contact_type from contacts
where company_id = current_setting('t.company')::uuid;
create index on numbered (n);
create temp table party as
select row_number() over (order by n) as n, id, contact_type from numbered
where contact_type in ('customer', 'supplier', 'both');

create temp table plan as
-- 200 customers: five invoices and three payments each, of a few amounts.
select p.id as contact, i.receivable as account, i.income as other, 'debit'::text as side,
       (array[49, 120, 250, 1200, 75.5, 980, 49, 310])[1 + floor(pg_temp.h('ia' || p.n || k) * 8)::int]::numeric as amount,
       date '2026-01-01' + floor(pg_temp.h('id' || p.n || k) * 300)::int as at, 'INV-' || p.n || '-' || k as ref, null::text as label
from party p, ids i, generate_series(1, 5) k where p.contact_type in ('customer', 'both') and p.n <= 120
union all
select p.id, i.receivable, i.bank, 'credit',
       (array[49, 120, 250, 1200, 75.5, 980, 49, 310])[1 + floor(pg_temp.h('pa' || p.n || k) * 8)::int]::numeric,
       date '2026-01-01' + floor(pg_temp.h('pd' || p.n || k) * 320)::int, 'PAY-' || p.n || '-' || k, null
from party p, ids i, generate_series(1, 3) k where p.contact_type in ('customer', 'both') and p.n <= 120
union all
-- Two purchase invoices for every supplier, unpaid.
select p.id, i.payable, i.expense, 'credit',
       round((50 + pg_temp.h('qa' || p.n || k) * 3000)::numeric, 2),
       date '2026-01-01' + floor(pg_temp.h('qd' || p.n || k) * 300)::int, 'BILL-' || p.n || '-' || k, null
from party p, ids i, generate_series(1, 2) k where p.contact_type in ('supplier', 'both')
union all
-- The lines that name nobody, money in on the receivable account and out on
-- the payable one: a transfer quoting a contact's name, one in four quoting
-- the number of a document instead.
select null, case when g % 5 = 0 then i.payable else i.receivable end, i.bank,
       case when g % 5 = 0 then 'debit' else 'credit' end,
       round((10 + pg_temp.h('ua' || g) * 2000)::numeric, 2),
       date '2026-01-01' + floor(pg_temp.h('ud' || g) * 320)::int, 'BNK-' || g,
       case when g % 4 = 0 then 'Payment D-' || (1 + g % 3000)
            else 'VIR ' || (select name from numbered where n = 1 + floor(pg_temp.h('un' || g) * 21000)::int) || ' REF ' || (1000 + g) end
from ids i, generate_series(1, ${lines}) g
union all
-- 2 000 bank lines against expenses.
select null, i.bank, i.expense, 'credit',
       round((5 + pg_temp.h('ba' || g) * 300)::numeric, 2),
       date '2026-01-01' + floor(pg_temp.h('bd' || g) * 320)::int, 'FEE-' || g, 'Card ' || g
from ids i, generate_series(1, 2000) g;

alter table plan add column entry uuid default gen_random_uuid();

insert into entries (id, company_id, journal_id, entry_date, state, currency_code, description, reference)
select p.entry, i.company, i.journal, p.at, 'draft', i.currency, coalesce(p.label, 'Item ' || p.ref), p.ref
from plan p, ids i;

insert into entry_lines (entry_id, company_id, account_id, sequence, name, debit, credit, contact_id)
select p.entry, i.company, p.account, 10, coalesce(p.label, p.ref),
       case when p.side = 'debit' then p.amount else 0 end, case when p.side = 'credit' then p.amount else 0 end, p.contact
from plan p, ids i
union all
select p.entry, i.company, p.other, 20, coalesce(p.label, p.ref),
       case when p.side = 'credit' then p.amount else 0 end, case when p.side = 'debit' then p.amount else 0 end, null
from plan p, ids i;

select count(post_entry(entry)) from (select entry from plan order by at, entry) x;

-- 3 000 documents of the parties, sales and purchases, numbered.
insert into documents (company_id, doc_type, contact_id, number, document_date, state, currency_code)
select i.company, (case when g % 3 = 0 then 'purchase_invoice' else 'sale_invoice' end)::doc_type,
       (select id from party where n = 1 + (g % 500)), 'D-' || g, date '2026-01-01' + (g % 300), 'draft', i.currency
from ids i, generate_series(1, 3000) g;

-- Motifs of every kind a line can meet: a word of a name, a whole label, an
-- amount range; and an account learned on a contact, for a statement line.
insert into contact_patterns (company_id, contact_id, kind, value, source, usage_count, success_count, confidence)
select i.company, n.id, 'description_keyword', lower(split_part(n.name, ' ', 1)), 'learned', 4, 3, 0.750
from ids i join numbered n on n.n % 700 = 3;
insert into contact_patterns (company_id, contact_id, kind, value, source, usage_count, success_count, confidence)
select i.company, p.id, 'name_variation', x.label, 'learned', 2, 2, 0.900
from ids i
join (select row_number() over (order by label) as n, label from plan where label like 'VIR %' order by label limit 25) x on true
join party p on p.n = 30 + x.n;
insert into contact_patterns (company_id, contact_id, kind, amount_min, amount_max, currency_code, source, usage_count, success_count, confidence)
select i.company, p.id, 'amount_range', 100 + p.n, 140 + p.n, i.currency, 'learned', 5, 4, 0.700
from ids i join party p on p.n <= 12;
insert into contact_patterns (company_id, contact_id, kind, value, source, usage_count, success_count, confidence)
select i.company, p.id, 'counterparty_account', 'XX99 0000 0000 ' || lpad(p.n::text, 4, '0'), 'learned', 1, 1, 0.600
from ids i join party p on p.n <= 20;

analyze;
`;
}
