-- 150: who may press "Fill times · AeroData" while AeroDataBox is on the free
-- plan (rakesh, 12 Dec 2026: "block the access for every one until I make the
-- payment, except for me"). The flights edge function (service role) asks
-- aerodata_free_staff_ok(staff id); the list is private.settings
-- aerodata_free_staff, staff ids separated by commas. Starts with the staff id
-- in health_alert_staff (TakeOff RAKESH). Back on the paid plan the list is
-- not read. Rollback: setup/rollback/150-*.
insert into private.settings(name, value)
select 'aerodata_free_staff', value from private.settings where name = 'health_alert_staff'
on conflict (name) do nothing;

create or replace function public.aerodata_free_staff_ok(p_staff uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(p_staff::text = any (string_to_array(replace(
    (select value from private.settings where name = 'aerodata_free_staff'), ' ', ''), ',')), false)
$$;
revoke all on function public.aerodata_free_staff_ok(uuid) from public, anon, authenticated;
grant execute on function public.aerodata_free_staff_ok(uuid) to service_role;
