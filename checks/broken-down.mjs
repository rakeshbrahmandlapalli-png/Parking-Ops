// Part 152 (BROKEN DOWN mark) against throwaway Postgres (PGlite); no live data.
// PGLITE_MODULE=/path/to/pglite/dist/index.js node checks/broken-down.mjs
const { PGlite } = await import(process.env.PGLITE_MODULE || "@electric-sql/pglite");
import fs from "node:fs";
const db = new PGlite(), read = (f) => fs.readFileSync(new URL("../setup/" + f, import.meta.url), "utf8");
const q = async (s) => (await db.query(s)).rows;
let passed = 0, failed = 0;
const check = (n, ok, d) => { console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : " " + JSON.stringify(d))); ok ? passed++ : failed++; };
await db.exec(`
create role anon; create role authenticated;
create table staff (id uuid primary key default gen_random_uuid(), name text, role text, acting text not null default '');
create table bookings (id uuid primary key default gen_random_uuid(), kind text, sent_by uuid, called_by uuid, cleared_at timestamptz, cleared_by uuid, intake_by uuid, pt_by uuid,
  exit_by uuid, charge_by uuid, removed_by uuid, desk_by uuid, by_name jsonb not null default '{}', updated_at timestamptz);
create table activity (id serial, action text, value text);
create table perms (p text);
insert into staff(name, role, acting) values ('YARD', 'bongo', 'ZAIN');
create function me() returns staff language sql as $$ select * from staff limit 1 $$;
create function can(x text) returns boolean language sql as $$ select not exists (select 1 from perms where p = x) $$;
create function booking_for_update(p uuid) returns bookings language sql as $$ select * from bookings where id = p $$;
create function log_activity(b bookings, a text, v text) returns void language sql as $$ insert into activity(action, value) values (a, v) $$;
create function owner_dashboard(p_since timestamptz) returns text language sql as $$ select 'b.cleared_at, b.overstay, b.charge_agreed, b.charge_reason, s.day'::text $$;
`);
const p112 = read("112-at-desk.sql"), i = p112.indexOf("create or replace function bookings_by_name");
await db.exec(p112.slice(i, p112.indexOf("$$;", i) + 3));
await db.exec("create trigger bookings_by_name before insert or update on bookings for each row execute function bookings_by_name()");
await db.exec(read("152-broken-down.sql")); await db.exec(read("152-broken-down.sql"));   // safe to run twice
const id = (await q("insert into bookings(kind) values ('drops') returning id"))[0].id, pick = (await q("insert into bookings(kind) values ('picks') returning id"))[0].id;
const set = (b, on) => db.query(`select set_broken_down('${b}', ${on})`).then(() => "", (e) => e.message);
const get = async () => (await q(`select broken_at, broken_by, by_name from bookings where id='${id}'`))[0];
check("marking works", (await set(id, true)) === "");
let r = await get(); const first = +r.broken_at;
check("time, who and the picked name are kept", !!r.broken_at && !!r.broken_by && r.by_name.broken_by === "ZAIN", r);
await set(id, true); r = await get();
check("a second tap keeps the first time and logs nothing", +r.broken_at === first && (await q("select 1 from activity")).length === 1);
await set(id, false); r = await get();
check("taking it off clears it", !r.broken_at && !r.broken_by && !r.by_name.broken_by, r);
check("both are logged", (await q("select action||':'||value v from activity order by id")).map((x) => x.v).join("|") === "BROKEN DOWN:Broken down|BROKEN DOWN:(cleared)");
check("a PICKS car is refused", /DROPS cars/.test(await set(pick, true)));
await db.exec(`update bookings set cleared_at = now() where id='${id}'`);
check("a cleared car is refused", /already cleared/.test(await set(id, true)));
await db.exec("insert into perms values ('note')");
check("without the note permission it is refused", /Not allowed/.test(await set(id, false)));
check("the dashboard's owed cars return broken_at, once", (await q("select owner_dashboard(now()) v"))[0].v.split("b.broken_at").length === 2);
console.log(`${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
