-- Rollback of part 150: import_sheet hands rows to import_sheet_core in file order again.
-- (150b's renumbering is not undone: the numbers stay in time order.)
do $do$
declare
  def text := pg_get_functiondef('public.import_sheet(text, date, jsonb, jsonb)'::regprocedure);
begin
  execute replace(def, 'import_sheet_core(p_kind, p_day, private.import_rows_by_time(p_kind, p_rows), p_source)', 'import_sheet_core(p_kind, p_day, p_rows, p_source)');
end
$do$;
