// The books of a company whose customers and suppliers have many open
// invoices and payments of a few recurring amounts: what the matching
// searches. Generated in SQL from a fixed seed, so every run writes the same
// rows: 21 700 contacts, of which 300 customers and 150 suppliers, and 40
// branches of customers that are one party with them; for each party its
// invoices, half of them issued as documents, and two thirds as many payments
// of the same amounts, most of them quoting the number of an invoice.
// Read by `tests/sure_pairs_volume.test.ts` and
// `tests/item_combinations_volume.test.ts`.

/**
 * The books, with `invoices` invoices for each party. `t.company` names the
 * company; `h()` is the fixed sequence (a hash of a label, read as a number
 * between 0 and 1). Names are numbers, so that no real company or person is
 * named.
 */
export function matchingBooks(invoices: number): string {
  return `
create function pg_temp.h(t text) returns double precision language sql immutable as
$$ select ('x' || substr(md5(t), 1, 8))::bit(32)::bigint / 4294967296.0 $$;

create temp table ids as
select c.id as company, c.miscellaneous_journal_id as journal, c.currency_code as currency,
  (select id from accounts where company_id = c.id and account_type = 'asset_receivable' and reconcilable order by code limit 1) as receivable,
  (select id from accounts where company_id = c.id and account_type = 'liability_payable' and reconcilable order by code limit 1) as payable,
  (select id from accounts where company_id = c.id and account_type = 'income' order by code limit 1) as income,
  (select id from accounts where company_id = c.id and account_type = 'expense' order by code limit 1) as expense,
  (select id from accounts where company_id = c.id and account_type = 'asset_cash' order by code limit 1) as bank
from companies c where c.id = current_setting('t.company')::uuid;

insert into contacts (company_id, name, contact_type)
select i.company, 'Contact ' || lpad(g::text, 5, '0'),
       (case when g <= 300 then 'customer' when g <= 450 then 'supplier' else 'other' end)::contact_type
from ids i, generate_series(1, 21700) g;

-- 40 branches, each under one of the first customers: one party with it.
insert into contacts (company_id, name, contact_type, parent_id)
select i.company, 'Branch ' || lpad(g::text, 3, '0'), 'customer',
       (select id from contacts where company_id = i.company and name = 'Contact ' || lpad((1 + g % 20)::text, 5, '0'))
from ids i, generate_series(1, 40) g;

create temp table party as
select row_number() over (order by name) as n, id, contact_type from contacts
where company_id = current_setting('t.company')::uuid and contact_type <> 'other';

-- Invoices of a few recurring amounts, and payments of the same amounts, most
-- of them quoting the number of one of the party's invoices.
create temp table plan as
select p.id as contact,
       case when p.contact_type = 'customer' then i.receivable else i.payable end as account,
       case when p.contact_type = 'customer' then i.income else i.expense end as other,
       case when p.contact_type = 'customer' then 'debit' else 'credit' end as side,
       (array[49, 120, 250, 1200, 75.5, 980, 49, 310])[1 + floor(pg_temp.h('ia' || p.n || k) * 8)::int]::numeric as amount,
       date '2026-01-01' + floor(pg_temp.h('id' || p.n || k) * 300)::int as at,
       'INV-' || p.n || '-' || k as ref, true as invoice
from party p, ids i, generate_series(1, ${invoices}) k
union all
select p.id,
       case when p.contact_type = 'customer' then i.receivable else i.payable end, i.bank,
       case when p.contact_type = 'customer' then 'credit' else 'debit' end,
       (array[49, 120, 250, 1200, 75.5, 980, 49, 310])[1 + floor(pg_temp.h('pa' || p.n || k) * 8)::int]::numeric,
       date '2026-01-01' + floor(pg_temp.h('pd' || p.n || k) * 320)::int,
       case when pg_temp.h('pr' || p.n || k) < 0.6
            then 'INV-' || p.n || '-' || (1 + floor(pg_temp.h('pk' || p.n || k) * ${invoices})::int)
            else 'PAY-' || p.n || '-' || k end,
       false
from party p, ids i, generate_series(1, ${invoices} * 2 / 3) k;

alter table plan add column entry uuid default gen_random_uuid();

insert into entries (id, company_id, journal_id, entry_date, state, currency_code, description, reference)
select p.entry, i.company, i.journal, p.at, 'draft', i.currency, 'Item ' || p.ref, p.ref from plan p, ids i;

insert into entry_lines (entry_id, company_id, account_id, sequence, name, debit, credit, contact_id)
select p.entry, i.company, p.account, 10, p.ref,
       case when p.side = 'debit' then p.amount else 0 end, case when p.side = 'credit' then p.amount else 0 end, p.contact
from plan p, ids i
union all
select p.entry, i.company, p.other, 20, p.ref,
       case when p.side = 'credit' then p.amount else 0 end, case when p.side = 'debit' then p.amount else 0 end, null
from plan p, ids i;

select count(post_entry(entry)) from (select entry from plan order by at, entry) x;

-- Half of the invoices issued as documents, posted with their entry: the
-- shape a company being loaded arrives in, written here without the guards
-- that keep a document from being born posted.
set session_replication_role = replica;
insert into documents (company_id, doc_type, contact_id, number, document_date, state, currency_code, entry_id, language)
select i.company, (case when p.side = 'debit' then 'sale_invoice' else 'purchase_invoice' end)::doc_type,
       p.contact, p.ref, p.at, 'posted', i.currency, p.entry, 'en'
from plan p, ids i
where p.invoice and pg_temp.h('doc' || p.ref) < 0.5;
set session_replication_role = origin;

analyze;
`;
}
