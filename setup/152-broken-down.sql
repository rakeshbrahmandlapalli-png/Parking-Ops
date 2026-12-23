-- Parking Ops — database part 152: BROKEN DOWN mark on a DROPS car.
--
-- 23 Dec 2026 CK57XZO was "Broken down" only as a note: it stayed in TO DO and
-- would have been charged £30 a day from 06:00.
--   • bookings.broken_at / broken_by, set by set_broken_down(booking, on):
--     anyone who can write a note (the yard finds out first), DROPS cars only.
--     Logged BROKEN DOWN.
--   • The app counts the overstay days up to broken_at (days before it still
--     count); the mark stays when the car is SENT or CLEAR, so the charge stays
--     stopped. Taking the mark off brings the daily count back.
--   • The name picked on a shared login rides with it (bookings_by_name).
--   • owner_dashboard's "owed" cars return broken_at, so the dashboard shows
--     the same amount. Changed in place; everything else in it stays.
-- Safe to run twice. Apply before the app that uses it.
-- Rollback: setup/rollback/152-broken-down.sql.

begin;

alter table bookings add column if not exists broken_at timestamptz;
alter table bookings add column if not exists broken_by uuid references staff(id);

create or replace function set_broken_down(p_booking uuid, p_on boolean)
returns bookings language plpgsql security definer set search_path = public as $$
declare
  b bookings := booking_for_update(p_booking);
  s staff := me();
begin
  if not can('note') then raise exception 'Not allowed for your role: %', s.role; end if;
  if b.kind <> 'drops' then raise exception 'BROKEN DOWN is for DROPS cars.'; end if;
  if p_on and b.cleared_at is not null then raise exception 'This car is already cleared.'; end if;
  -- Already so (a repeated tap): the first time stays.
  if (b.broken_at is not null) = coalesce(p_on, false) then return b; end if;
  update bookings set broken_at = case when p_on then now() end, broken_by = case when p_on then s.id end, updated_at = now()
  where id = b.id returning * into b;
  perform log_activity(b, 'BROKEN DOWN', case when p_on then 'Broken down' else '(cleared)' end);
  return b;
end;
$$;
revoke execute on function set_broken_down(uuid, boolean) from public, anon;
grant execute on function set_broken_down(uuid, boolean) to authenticated;

do $do$
declare d text; n text;
begin
  d := pg_get_functiondef('public.bookings_by_name()'::regprocedure);
  if d not like '%''broken_by''%' then
    n := replace(d, '''desk_by'']', '''desk_by'',''broken_by'']');
    if n = d then raise exception 'bookings_by_name is not the version part 152 expects'; end if;
    execute n;
  end if;
  d := pg_get_functiondef('public.owner_dashboard(timestamptz)'::regprocedure);
  if d not like '%b.broken_at%' then
    n := replace(d, 'b.cleared_at, b.overstay, b.charge_agreed, b.charge_reason, s.day', 'b.cleared_at, b.broken_at, b.overstay, b.charge_agreed, b.charge_reason, s.day');
    if n = d then raise exception 'owner_dashboard is not the version part 152 expects'; end if;
    execute n;
  end if;
end $do$;

commit;
