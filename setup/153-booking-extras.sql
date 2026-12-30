-- Parking Ops — database part 153: agent, booking date and payment status, for the print sheet.
--
-- 30 Dec 2026 (rakesh): TakeOff's printed sheet needs Agent, Booking Date, Valet Type and
-- Outstanding Balance, like the booking site's own print. The import never kept them.
--   • booking_extras: one line per company and booking reference (agent, booked, pay).
--     Kept apart from bookings, so no import, review, hash or undo changes.
--   • takeoff-bookings (auto import) writes it with booking_extras_put after an import
--     (service role only); a manual import writes it with booking_extras_save (can import).
--   • Read by the app's Print sheet (select for anyone at the company).
-- Valet Type is not stored: the print says PAID for L4P / L4PG bookings, else
-- "FREE up to 15 mins", as the booking site's print does.
-- Nothing is ever removed by it. Safe to run twice. Rollback: setup/rollback/153-booking-extras.sql.

begin;

create table if not exists booking_extras (
  company_id uuid not null references companies(id),
  ref        text not null,
  agent      text not null default '',
  booked     date,
  pay        text not null default '',
  updated_at timestamptz not null default now(),
  primary key (company_id, ref)
);
alter table booking_extras enable row level security;
do $p$ begin
  if not exists (select 1 from pg_policies where tablename = 'booking_extras' and policyname = 'booking_extras_read') then
    create policy booking_extras_read on booking_extras for select to authenticated
      using (company_id = my_company());
  end if;
end $p$;
grant select on booking_extras to authenticated;

create or replace function private.booking_extras_write(p_company uuid, p_rows jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if p_company is null then raise exception 'No company.'; end if;
  if jsonb_typeof(coalesce(p_rows, '[]'::jsonb)) <> 'array' then raise exception 'Rows must be a list.'; end if;
  insert into public.booking_extras (company_id, ref, agent, booked, pay, updated_at)
  select distinct on (x.ref) p_company, x.ref, x.agent,
         case when x.booked ~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$' then x.booked::date end,
         x.pay, now()
  from (
    select left(trim(e->>'ref'), 80) as ref, left(coalesce(trim(e->>'agent'), ''), 40) as agent,
           coalesce(trim(e->>'booked'), '') as booked, left(coalesce(trim(e->>'pay'), ''), 40) as pay, o
    from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) with ordinality as t(e, o)
    where jsonb_typeof(e) = 'object' and coalesce(trim(e->>'ref'), '') <> ''
  ) x
  order by x.ref, x.o desc
  on conflict (company_id, ref) do update set
    agent = coalesce(nullif(excluded.agent, ''), booking_extras.agent),
    booked = coalesce(excluded.booked, booking_extras.booked),
    pay = coalesce(nullif(excluded.pay, ''), booking_extras.pay),
    updated_at = now();
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function private.booking_extras_write(uuid, jsonb) from public, anon, authenticated;

create or replace function booking_extras_save(p_rows jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare s staff := me();
begin
  if s.id is null or not can('import') then raise exception 'You don''t have permission to import.'; end if;
  if jsonb_array_length(coalesce(p_rows, '[]'::jsonb)) > 3000 then raise exception 'Too many rows at once.'; end if;
  return private.booking_extras_write(s.company_id, p_rows);
end $$;
revoke execute on function booking_extras_save(jsonb) from public, anon;
grant execute on function booking_extras_save(jsonb) to authenticated;

create or replace function booking_extras_put(p_company uuid, p_rows jsonb)
returns integer language plpgsql security definer set search_path = public as $$
begin
  return private.booking_extras_write(p_company, p_rows);
end $$;
revoke execute on function booking_extras_put(uuid, jsonb) from public, anon, authenticated;
grant execute on function booking_extras_put(uuid, jsonb) to service_role;

commit;
