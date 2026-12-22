// Part 151 (nightly backups one company at a time) against throwaway Postgres (PGlite); no live data.
// PGLITE_MODULE=/path/to/pglite/dist/index.js node checks/backups-one-at-a-time.mjs
const { PGlite } = await import(process.env.PGLITE_MODULE || "@electric-sql/pglite");
import fs from "node:fs";
const db = new PGlite();
const part = fs.readFileSync(new URL("../setup/151-backups-one-at-a-time.sql", import.meta.url), "utf8");
const q = async (sql, args) => (await db.query(sql, args)).rows;
let passed = 0, failed = 0;
const check = (name, good, info) => { console.log((good ? "PASS " : "FAIL ") + name + (good || info === undefined ? "" : " " + JSON.stringify(info))); good ? passed++ : failed++; };
await db.exec(`
create role anon; create role authenticated; create schema private;
create table companies (id uuid primary key default gen_random_uuid(), slug text unique);
create table bookings (id serial, company_id uuid, reg text);
create table private.backups (id bigserial primary key, company_id uuid, taken_at timestamptz not null default now(), bookings int, bytes bigint, data jsonb);
create function export_company(p_slug text) returns jsonb language sql set search_path = public as $$
  select jsonb_build_object('format','takeoff-ops-company-export','company',(select to_jsonb(c) from companies c where slug=p_slug),
    'bookings', coalesce((select jsonb_agg(to_jsonb(b)) from bookings b join companies c on c.id=b.company_id where c.slug=p_slug),'[]'::jsonb)) $$;
insert into companies(slug) values ('takeoff'),('airport-parking-bay'),('platform');
insert into bookings(company_id, reg) select (select id from companies where slug='takeoff'), 'T'||g from generate_series(1,30) g;
insert into bookings(company_id, reg) select (select id from companies where slug='airport-parking-bay'), 'A'||g from generate_series(1,12) g;
`);
await db.exec(part);
await db.exec(part); // safe to run again (no pg_cron here, so the timer step is skipped)
const runs = [];
for (let i = 0; i < 4; i++) runs.push((await q("select take_backups() n"))[0].n);
check("one company per run, then nothing to do", runs.join(",") === "1,1,0,0", runs);
const rows = await q("select c.slug, b.bookings, b.bytes, b.data->>'format' f from private.backups b join companies c on c.id=b.company_id order by c.slug");
check("both client companies copied, platform not", rows.map(r => r.slug).join(",") === "airport-parking-bay,takeoff", rows.map(r => r.slug));
check("booking counts are right", rows.map(r => r.bookings).join(",") === "12,30", rows.map(r => r.bookings));
check("size is stored and the copy is a company export", rows.every(r => Number(r.bytes) > 0 && r.f === "takeoff-ops-company-export"));
// Next night: yesterday's copies are older than 20 hours.
await db.exec("update private.backups set taken_at = taken_at - interval '1 day'");
check("the next night copies each again", (await q("select take_backups() n"))[0].n === 1 && (await q("select take_backups() n"))[0].n === 1 && (await q("select take_backups() n"))[0].n === 0);
// Keeps the newest 7 per company.
await db.exec(`insert into private.backups(company_id, taken_at, bookings, bytes, data)
  select c.id, now() - (g || ' days')::interval, 0, 1, '{}' from companies c, generate_series(2,10) g where c.slug <> 'platform'`);
await db.exec("update private.backups set taken_at = taken_at - interval '1 day'");
await q("select take_backups()"); await q("select take_backups()");
const kept = await q("select c.slug, count(*)::int n, max(taken_at) > now() - interval '1 minute' fresh from private.backups b join companies c on c.id=b.company_id group by c.slug order by c.slug");
check("newest 7 kept per company, today's among them", kept.every(r => r.n === 7 && r.fresh), kept);
check("nobody signed in can run it", await (async () => { await db.exec("set role authenticated"); try { await q("select take_backups()"); return false; } catch { return true; } finally { await db.exec("reset role"); } })());
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
