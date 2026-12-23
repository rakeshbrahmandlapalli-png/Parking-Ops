-- Rollback of part 152 (SQL editor), after the old app is back. The columns stay (they hold when cars were marked).
do $do$
begin
  execute replace(pg_get_functiondef('public.bookings_by_name()'::regprocedure), ',''broken_by'']', ']');
  execute replace(pg_get_functiondef('public.owner_dashboard(timestamptz)'::regprocedure), 'b.broken_at, ', '');
end $do$;
drop function if exists set_broken_down(uuid, boolean);
