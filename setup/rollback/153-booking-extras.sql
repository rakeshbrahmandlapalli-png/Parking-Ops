-- Rollback of part 153 (SQL editor). The app and takeoff-bookings keep working without it
-- (the print sheet then leaves Agent, Booking Date, Valet Type and Outstanding Balance blank).
begin;
drop function if exists booking_extras_put(uuid, jsonb);
drop function if exists booking_extras_save(jsonb);
drop function if exists private.booking_extras_write(uuid, jsonb);
drop table if exists booking_extras;
commit;
