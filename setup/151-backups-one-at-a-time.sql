-- Parking Ops — database part 151: nightly backups one company at a time.
--
-- 22 Dec 2026 the 03:15 timer "parking-ops-backups" failed with "server
-- restarted": the database was stopped 1 min 49 s into take_backups() with no
-- error of its own ("database system was not properly shut down"), the mark of
-- running out of memory. take_backups() built every company's full copy in one
-- transaction (TakeOff alone is 47 MB, 13k bookings) and also made a second,
-- text copy of each just to measure it. The run had grown from 29 s (12 Dec)
-- to 91 s (21 Dec) while the data grew 6%.
--
-- Now:
--   • private.take_one_backup() copies ONE company: the next one (by slug)
--     with no copy in the last 20 hours. It builds the copy inside the insert
--     (no second copy in a variable) and stores the copy's own size instead of
--     turning it into text to count it.
--   • the timer runs every 5 minutes, 03:15–03:55 and 04:15–04:55 UTC, each
--     run its own connection, so only one company's copy is in memory at a
--     time; once every company has today's copy the runs do nothing.
--   • take_backups() stays (same name, the timer still calls it) and does one
--     company per call.
-- Still keeps the newest 7 per company. The backups table and restore
-- (import_company) are unchanged. Safe to run twice.
-- Rollback: setup/rollback/151-backups-one-at-a-time.sql.

begin;

create or replace function private.take_one_backup()
returns text language plpgsql security definer set search_path = public as $$
declare c companies;
begin
  select * into c from companies co
   where co.slug <> 'platform'
     and not exists (select 1 from private.backups b
                      where b.company_id = co.id and b.taken_at > now() - interval '20 hours')
   order by co.slug limit 1;
  if c.id is null then return null; end if;

  insert into private.backups(company_id, bookings, bytes, data)
  select c.id, jsonb_array_length(x.d->'bookings'), pg_column_size(x.d), x.d
    from (select export_company(c.slug) d) x;

  -- keep the newest 7 per company
  delete from private.backups b where b.company_id = c.id and b.id not in
    (select id from private.backups where company_id = c.id order by taken_at desc limit 7);
  return c.slug;
end $$;
revoke execute on function private.take_one_backup() from public, anon, authenticated;

create or replace function take_backups()
returns integer language plpgsql security definer set search_path = public as $$
begin
  return case when private.take_one_backup() is null then 0 else 1 end;
end $$;
revoke execute on function take_backups() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'parking-ops-backups') then perform cron.unschedule('parking-ops-backups'); end if;
    perform cron.schedule('parking-ops-backups', '15-55/5 3,4 * * *', 'select public.take_backups()');
  end if;
end $$;

commit;
