# takeoff-bookings — read-only Swift booking sync (TakeOff only)

Manual only. The Booking import page (Auto import tab) has **Check bookings** (a dry run: it signs in
to the booking site, reads the approved reports and shows new / changed / unchanged /
for review / unreadable; it writes nothing to bookings) and **Import N bookings**
(imports exactly the plan that was checked; if the site's answer has changed since, it
refuses). The timer action is refused. Airport Parking Bay is refused in the code.

On the booking site it does only: sign in (one POST, never retried), then GET the
approved report pages and the export. Every address is checked: https, the approved host,
inside `/admin/`, one of the listed report scripts, no edit/cancel/status/password pages,
redirects followed by hand (max 3) and re-checked, at most 8 requests a run, cookies only
for that host. A failed sign-in pauses the sync for an hour.

## Seen in the user's photos of Booking Manager (14 Oct), not from a login here
- Columns: Ref#, Supplier Name, Booking Type, Payment Status, Full Name, Booked, Meet, Return, Vehicle, Total Days, V/Code, V/Value, Booking Status. Dates read as `14-10-2026 21:00`.
- Filters: a "Meet" / "Return" choice with from/to dates (Meet for PICKS, Return for DROPS), Excel and PDF export icons.
- Vehicle holds make, model and plate together (the reader splits the plate off the end). No phone or flight column; flights come from the Return Report.
- Supplier Name values seen: HES (Booking Type PR), APL (MG), L4P (MG). The owner confirmed on 14 Oct that **every booking on this site is TakeOff's**, so the scope is `{"all": true}` (still required in the config, so it is a deliberate choice).
- Pages: Booking Manager `/admin/bookinglist-parkandride.php?req=news` (Meet for PICKS, Return for DROPS; Excel (`export_to_excel.php`) and PDF (`bookinglist_report.php`) icons; search = GET form `action_Search, search, productype, filter_status (1 Completed, 2 Cancelled), supplier, filter_field (bookings.booking_from = Meet, bookings.booking_to = Return), filter_from, filter_to`, dates like `14-October-2026`); the page also has Edit/Cancel links and a status dropdown, none of which are ever called. Return Report `/admin/arrival_report_parkandride.php?req=news` (columns Time, Agent, Ref#, Client, Airport, Telephone, Day, Car Make, Car Reg, Flight No., Flight Time, Booking Status, Return Type, Drivers; only a PDF icon, so flights are read from the page's table with `flights_format: "html"`; its Flight No. boxes are editable on the site, the sync only reads them).
- Booking Status values seen: Booked, Collected.
`
## Still not verified
- the report page addresses behind the Booking Manager search and its export, and the export's real file format
- whether the export is paginated, and the sign-in success response
- whether the Return Report's search works without its disabled `filter_field` box (it is sent as Return by default); whether `export_to_excel.php` follows the last search (the check refuses it if not)
Run **Check bookings** once and read the answer before anything else; an unreadable or
unexpected report stops with a plain message and nothing is imported.

## Setup (in this order, each after the user's approval)
1. Review and merge the PR. Do not deploy before step 2.
2. Apply `setup/86-swift-readonly-sync.sql` (SQL editor; safe to run twice).
3. Supabase → Edge Functions → Secrets: add `TAKEOFF_BOOKING_LOGIN` and
   `TAKEOFF_BOOKING_PASSWORD` yourself (never in chat or in the repo). `SUPABASE_URL`,
   `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are provided to the function by Supabase.
4. Deploy `takeoff-bookings` with **Verify JWT off** (the function checks the caller itself).
5. Save TakeOff's settings (SQL editor). The Booking Manager search is a GET form (seen in the page source on 14 Oct), so the addresses below are exact; the Return Report (flights) search is a POST form, so it is the one place a read-only search POST is allowed (that page only, twice at most per run):
```sql
insert into private.auto_import(company_id, provider, config)
select id, 'swift', '{
  "base": "https://www.luton.swiftairportparking.co.uk/admin/",
  "manual_enabled": true,
  "login_path": "index.php?req=login",
  "login_fields": {"login": "login", "password": "password", "extra": {"action": "Sign In", "url": "%3F"}},
  "export_path": "export_to_excel.php",
  "drops_search": "bookinglist-parkandride.php?action_Search=action_Search&search=&producttype=all&filter_status=1&supplier=all&filter_field=bookings.booking_to&filter_from={FROM}&filter_to={TO}&submit=Search",
  "picks_search": "bookinglist-parkandride.php?action_Search=action_Search&search=&producttype=all&filter_status=1&supplier=all&filter_field=bookings.booking_from&filter_from={FROM}&filter_to={TO}&submit=Search",
  "cancelled_search": "bookinglist-parkandride.php?action_Search=action_Search&search=&producttype=all&filter_status=2&supplier=all&filter_field=bookings.booking_to&filter_from={FROM}&filter_to={TO}&submit=Search",
  "flights_search": "arrival_report_parkandride.php",
  "flights_format": "html",
  "flights_post": {"action_Search": "action_Search", "search": "", "producttype": "all", "supplier": "all", "airports": "all", "filter_from": "{FROM}", "filter_to": "{TO}", "submit": "Search"},
  "scope": {"all": true},
  "drops_days": 2, "picks_days": 3, "cancelled_days": 14
}'::jsonb
from companies where slug = 'takeoff'
on conflict (company_id) do update set config = excluded.config;
```
   Completed bookings only are imported; cancelled ones come from the status-2 search and go to the review list. The check also refuses an export whose dates don't match the search (in case the site ignores the filter).
6. Import → Auto import → Check bookings. Read the list. Only then Import N bookings, and use Undo if needed.
Leave the schedule off until the first import has been reviewed.

Tests: `cd checks && npm install @electric-sql/pglite && node swift-sync.mjs`.

# Airport Parking Bay — 247 Airport Parking Back Office (provider `back247`)

Same function, its own reader (`back247.mjs`). It runs only for a company whose settings row
says `"provider": "back247"`; Swift's code never runs for Airport Parking Bay and this never
runs for TakeOff. Everything after reading (the plan, review list, Undo, schedule, `import_held`
push) is shared with TakeOff's import unchanged.

What it does on the site: sign in once (`login/submit_login`, fields `txtusername` /
`txtpassword`, seen on the public sign-in page 14 Dec), then for each day open the page named
in the settings that gives the Joblist (the same PDF the office uploads by hand today) and read
it with the same rules as the manual import (`public/reader.js` → `parseJoblistLines`, ported
line-for-line; `checks/back247-sync.mjs` checks they agree). Only pages named in the settings
can be opened; anything that looks like edit / add / delete / upload / cancel / status / logout
is refused even if named; at most one sign-in; a failed sign-in pauses it for an hour.

**Before the Joblist pages are named** in the settings, Check bookings signs in and returns the
Back Office page's layout instead (forms and field names, drop-down choices, print / export
buttons, script addresses, table headings and a row count; never a customer's details). The app
shows it under "Site layout" so it can be sent on and the two `drops` / `picks` entries filled in.

## Settings (SQL editor; the login itself stays in Settings → Booking website / Vault)
Step 1, layout only (safe: reads one page, imports nothing):
```sql
insert into private.auto_import(company_id, provider, config)
select id, 'back247', '{
  "provider": "back247",
  "base": "https://www.luton247airportparking.co.uk/",
  "manual_enabled": true,
  "login_path": "login/submit_login",
  "login_fields": {"login": "txtusername", "password": "txtpassword"},
  "survey_path": "main",
  "date_format": "dd/mm/yyyy",
  "drops_days": 2, "picks_days": 3
}'::jsonb
from companies where slug = 'airport-parking-bay'
on conflict (company_id) do update set config = excluded.config, provider = excluded.provider;
```
Step 2, once the layout is known, add (example shape; the real page and fields come from the layout):
```sql
update private.auto_import set config = config || '{
  "drops": {"method": "POST", "path": "<joblist page>", "fields": {"<date type field>": "<return date>", "<from field>": "{DATE}", "<to field>": "{DATE}"}, "format": "pdf"},
  "picks": {"method": "POST", "path": "<joblist page>", "fields": {"<date type field>": "<drop date>", "<from field>": "{DATE}", "<to field>": "{DATE}"}, "format": "pdf"}
}'::jsonb
where company_id = (select id from companies where slug = 'airport-parking-bay');
```
`{DATE}` is the day in `date_format`; `{ISO}` is yyyy-mm-dd. A page's address can't hold a date
(put dates in `fields`). `"format": "html"` reads a page's table instead of a PDF.

**Switch it off:** `update private.auto_import set config = config || '{"manual_enabled": false}'::jsonb where company_id = (select id from companies where slug = 'airport-parking-bay');`
(the page then hides Auto import; nothing else changes). Deleting the row does the same.

Not verified (no access to the signed-in Back Office from here): what the sign-in answers on
success (read as "not sent back to /login"), the Joblist's address and fields, whether the
Joblist PDF follows the date filter, and pdf.js inside the Supabase runtime (the same version as
the app, 3.11.174, but only run here under Node). No site count is compared yet ("Report counts
not verified" shows), and there is no separate cancelled search: a booking the site drops from a
day read in full still goes to "Not on the site" for the office.

Tests: `node checks/back247-sync.mjs` (with `PDFJS_DIR=<folder with pdfjs-dist@3.11.174>` it also
reads the made-up fixture PDFs in `checks/fixtures/`), `node --experimental-strip-types checks/import-edge.mjs`.
