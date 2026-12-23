-- Rollback of part 151 (SQL editor): back to part 37's take_backups() and one run at 03:15.
create or replace function take_backups()
returns integer language plpgsql security definer set search_path = public as $$
declare c companies; d jsonb; n integer := 0;
begin
  for c in select * from companies where slug <> 'platform' loop
    d := export_company(c.slug);
    insert into private.backups(company_id, bookings, bytes, data)
    values (c.id, jsonb_array_length(d->'bookings'), octet_length(d::text), d);
    n := n + 1;
    delete from private.backups b where b.company_id = c.id and b.id not in
      (select id from private.backups where company_id = c.id order by taken_at desc limit 7);
  end loop;
  return n;
end $$;
revoke execute on function take_backups() from public, anon, authenticated;
select cron.unschedule('parking-ops-backups');
select cron.schedule('parking-ops-backups', '15 3 * * *', 'select public.take_backups()');
drop function if exists private.take_one_backup();
