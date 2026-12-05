-- Ekwo OS — a key in use is stamped at most once a minute, and its requests
-- never queue behind one another for it.
--
-- `use_api_key()` ends, in a transaction that may write, with
-- `touch_api_key()`: an UPDATE of the key's row in `api_keys`. That UPDATE
-- takes the row's lock, and the lock is held until the transaction ends — the
-- whole request the key was presented for, an import or an export included.
-- Every other request presenting the same key, from the same agent working in
-- parallel, stops at the same UPDATE and waits for the first to finish. One
-- machine key is exactly what an agent holds, and its writes then run one at a
-- time.
--
-- Read on a real installation, over ten weeks of statistics: the pre-request
-- of a member costs 0.03 ms, and the pre-request of every request averaged
-- 9 ms with a worst case of 10 s. Of the 1 457 stamps the audit trail holds,
-- 1 089 came less than a minute after the previous stamp of the same key and
-- 912 less than a second after it: the waits are those bursts. Each stamp also
-- writes a row of the audit trail.
--
-- **The stamp is a date an operator reads to the day.** `last_used_at`
-- answers "has this key been used lately", which is what a key is withdrawn
-- on; it was already a floor, never a ceiling (a read request is not stamped,
-- `20260922171000`). So:
--
--   * **At most once a minute.** A key stamped less than a minute ago is not
--     stamped again: no write, no lock, no row on the audit trail.
--   * **Never waited for.** The row is taken with `for update skip locked`:
--     where another request holds it, that request is the one stamping, and
--     this one goes on to its work.
--
-- Nothing else moves: the key is checked, refused and presented as before, by
-- `use_api_key()`, which does not change. One function replaced whole, with
-- its signature, its owner's rights and its comment; its grants stay as
-- `20260918114322` left them.

create or replace function ekwo.touch_api_key(p_api_key_id uuid)
returns void
language sql
security definer
set search_path = ekwo, pg_temp
as $$
  update api_keys k
     set last_used_at = now()
   where k.id = (select x.id
                   from api_keys x
                  where x.id = p_api_key_id
                    and (x.last_used_at is null or x.last_used_at < now() - interval '1 minute')
                    for update skip locked);
$$;

comment on function ekwo.touch_api_key(uuid) is
  'Records that a key was used, to the minute: a key stamped less than a minute ago is not stamped again, and a key whose row another request holds is left to that request — the stamp never makes a request wait. A key that has never been used, and one that has not been used for a year, are both things an operator should be able to see.';

comment on column ekwo.api_keys.last_used_at is
  'When this key was last presented in a transaction that could write it down, to the minute: a use less than a minute after the last stamp is not written again. A read over the API runs read-only and is not stamped, so this is a floor and never a ceiling: a key with an old date may still be in daily use for reading.';
