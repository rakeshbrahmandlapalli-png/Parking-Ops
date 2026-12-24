-- Parking Ops — database part 150: job numbers (#1, #2…) follow the time order.
--
-- 19 Dec: on TakeOff's 21 Dec DROPS the 09:30 car was #26, 11:55 #33, 12:25 #23…
-- A car's number is given once, when an import first adds it (part 03), in the
-- order the rows reach import_sheet: the booking site's own listing order (Swift
-- lists them roughly latest first), or for a manual import the review's order.
-- Now import_sheet hands its rows to import_sheet_core in time order (DROPS by
-- return time, PICKS by drop-off time; rows with no time last, ties in file
-- order), so a sheet's first import numbers 09:30 #1, 11:55 #2 and so on.
-- Unchanged: a car keeps its number for good (re-imports, edits, moves), and a
-- booking that turns up in a later import gets the next free number.
--
-- import_sheet itself is otherwise part 130's. The DO block edits the live
-- definition with replace(), so the SQL sent holds no DELETE and works with the
-- Supabase MCP. Safe to run twice.
-- Test: node checks/numbers-by-time.mjs. Rollback: setup/rollback/150-numbers-by-time-rollback.sql
-- The one-off renumbering of sheets already imported is part 150b (separate file).

create or replace function private.import_rows_by_time(p_kind text, p_rows jsonb)
returns jsonb language sql immutable set search_path = public as $$
  select case when jsonb_typeof(p_rows) <> 'array' then p_rows else coalesce((
    select jsonb_agg(e.value order by nullif(case when p_kind = 'picks' then e.value->>'drop_local' else e.value->>'return_local' end, '') nulls last, e.i)
    from jsonb_array_elements(p_rows) with ordinality e(value, i)), '[]'::jsonb) end
$$;
revoke all on function private.import_rows_by_time(text, jsonb) from public, anon, authenticated;

do $do$
declare
  def text := pg_get_functiondef('public.import_sheet(text, date, jsonb, jsonb)'::regprocedure);
  old_call text := 'import_sheet_core(p_kind, p_day, p_rows, p_source)';
  new_call text := 'import_sheet_core(p_kind, p_day, private.import_rows_by_time(p_kind, p_rows), p_source)';
begin
  if position(new_call in def) > 0 then return; end if;   -- already applied
  if position(old_call in def) = 0 then raise exception 'import_sheet does not look like part 130; nothing changed'; end if;
  execute replace(def, old_call, new_call);
end
$do$;
