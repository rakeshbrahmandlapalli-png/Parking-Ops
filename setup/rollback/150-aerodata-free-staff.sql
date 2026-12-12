-- Rollback of part 150 (SQL editor). The flights function then refuses Fill
-- times to everyone on the free plan (no answer = refuse).
drop function if exists public.aerodata_free_staff_ok(uuid);
