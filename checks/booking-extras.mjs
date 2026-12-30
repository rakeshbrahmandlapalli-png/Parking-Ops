// Part 153 (agent, booking date, payment status for the print sheet) against throwaway Postgres (PGlite).
// PGLITE_MODULE=/path/to/pglite/dist/index.js node checks/booking-extras.mjs
const { PGlite } = await import(process.env.PGLITE_MODULE || "@electric-sql/pglite");
import fs from "node:fs";
const db = new PGlite(), read = (f) => fs.readFileSync(new URL("../setup/" + f, import.meta.url), "utf8");
const q = async (s) => (await db.query(s)).rows;
let passed = 0, failed = 0;
const check = (n, ok, d) => { console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : " " + JSON.stringify(d))); ok ? passed++ : failed++; };
await db.exec(`
create role anon; create role authenticated; create role service_role; create schema private;
create table companies (id uuid primary key default gen_random_uuid(), slug text);
create table staff (id uuid primary key default gen_random_uuid(), company_id uuid, name text, role text);
create table perms (p text);
insert into companies(slug) values ('takeoff'), ('other');
insert into staff(company_id, name, role) select id, 'OFFICE', 'office' from companies where slug = 'takeoff';
create function me() returns staff language sql as $$ select * from staff limit 1 $$;
create function my_company() returns uuid language sql as $$ select company_id from staff limit 1 $$;
create function can(x text) returns boolean language sql as $$ select not exists (select 1 from perms where p = x) $$;
`);
await db.exec(read("153-booking-extras.sql")); await db.exec(read("153-booking-extras.sql"));   // safe to run twice
const co = (await q("select id from companies where slug='other'"))[0].id;
const save = (rows) => db.query("select booking_extras_save($1::jsonb) n", [JSON.stringify(rows)]).then((r) => r.rows[0].n, (e) => e.message);
check("rows are saved", (await save([{ ref: "PCL-1-7744177", agent: "L4PG", booked: "2026-12-21", pay: "Payment Success" }, { ref: "LQFMBJ", agent: "HES", booked: "2026-12-29", pay: "Payment Success" }])) === 2);
let r = await q("select ref, agent, booked::text b, pay from booking_extras order by ref");
check("agent, date and payment status are kept", r.length === 2 && r[1].agent === "L4PG" && r[1].b === "2026-12-21" && r[1].pay === "Payment Success", r);
await save([{ ref: "LQFMBJ", agent: "", booked: "", pay: "Payment Failed" }]);
r = (await q("select agent, booked::text b, pay from booking_extras where ref='LQFMBJ'"))[0];
check("an empty value never blanks a kept one", r.agent === "HES" && r.b === "2026-12-29" && r.pay === "Payment Failed", r);
check("the same ref twice in one list is fine (the last wins)", (await save([{ ref: "X1", agent: "A" }, { ref: "X1", agent: "B" }])) === 1 && (await q("select agent from booking_extras where ref='X1'"))[0].agent === "B");
check("a bad date is left empty, not an error", (await save([{ ref: "X2", booked: "2026-13-40" }])) === 1 && (await q("select booked from booking_extras where ref='X2'"))[0].booked === null);
check("rows with no ref are skipped", (await save([{ agent: "A" }, "x", null])) === 0);
check("the auto import writes for its company", (await db.query("select booking_extras_put($1, $2::jsonb) n", [co, JSON.stringify([{ ref: "Z1", agent: "APL" }])])).rows[0].n === 1 &&
  (await q(`select 1 from booking_extras where ref='Z1' and company_id='${co}'`)).length === 1);
check("saved rows go to the signed-in company only", (await q(`select count(*)::int n from booking_extras where company_id <> '${co}'`))[0].n === 4);
await db.exec("insert into perms values ('import')");
check("without the import permission it is refused", /permission/.test(await save([{ ref: "Y", agent: "A" }])));
const g = await q("select has_function_privilege('authenticated', 'booking_extras_put(uuid, jsonb)', 'execute') a, has_function_privilege('service_role', 'booking_extras_put(uuid, jsonb)', 'execute') s, has_function_privilege('authenticated', 'booking_extras_save(jsonb)', 'execute') u");
check("only the service role can write for any company", !g[0].a && g[0].s && g[0].u, g);
check("no delete anywhere in part 153", !/\bdelete\b/i.test(read("153-booking-extras.sql")));
console.log(`${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
