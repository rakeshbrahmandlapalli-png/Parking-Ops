// Part 150: job numbers (#1, #2…) follow the time order, not the site's listing order
// (19 Dec: TakeOff's 21 Dec DROPS had 09:30 #26, 11:55 #33, 12:25 #23…). Runs part 130's
// import_sheet with part 150 on throwaway Postgres; part 150b's one-off renumbering too.
import {PGlite} from '@electric-sql/pglite';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const read=p=>fs.readFileSync(new URL('../'+p,import.meta.url),'utf8');
let passed=0;const check=(name,good,info)=>{assert.ok(good,name+(info?' '+JSON.stringify(info):''));console.log('PASS '+name);passed++;};
const fn=(sql,name)=>sql.slice(sql.indexOf('create or replace function '+name+'(')).match(/^[\s\S]*?\n\$\$;/)[0];

async function makeDb(withPart150){
  const db=new PGlite();
  await db.exec(`create role anon;create role authenticated;create role service_role;create schema auth;create schema private;create table auth.users(id uuid primary key);create table cur(id uuid);create table pt_links(booking_id uuid);`);
  const base=read('setup/01-core.sql');
  for(const t of ['companies','staff','sheets','bookings','activity'])await db.exec(base.match(new RegExp('create table if not exists '+t+' \\([\\s\\S]*?\\n\\);'))[0]);
  await db.exec(`alter table bookings add column if not exists num int,add column if not exists early boolean default false,add column if not exists early_at timestamptz,add column if not exists removed_at timestamptz,add column if not exists orig_return_at timestamptz,add column if not exists sched_at timestamptz,add column if not exists est_at timestamptz,add column if not exists flight_note text default '',add column if not exists moved_from uuid,add column if not exists pick_called text default '',add column if not exists pick_called_at timestamptz,add column if not exists pt_at timestamptz,add column if not exists intake_at timestamptz,add column if not exists charge_at timestamptz,add column if not exists charge_agreed numeric;
  create function me() returns staff language sql stable security definer set search_path=public as $$select s from staff s join cur on cur.id=s.id where s.active$$;
  create function my_company() returns uuid language sql stable as $$select (me()).company_id$$;
  create function can(a text) returns boolean language sql stable security definer set search_path=public as $$select coalesce((select role in ('owner','manager','office') from me()),false)$$;
  create function drops_day_of(t timestamptz,c companies) returns date language sql as $$select (t at time zone c.time_zone)::date-case when (t at time zone c.time_zone)::time<=c.drops_day_end then 1 else 0 end$$;`);
  const undo=read('setup/44-undo-import.sql');
  await db.exec(undo.match(/create table if not exists private.imports \([\s\S]*?\n\);/)[0]);
  await db.exec(fn(undo,'undo_import'));
  const p92=read('setup/92-reg-change-reaches-other-row.sql');await db.exec(p92.slice(p92.indexOf('create or replace function import_sheet_core')));
  const p53=read('setup/53-import-skip-unchanged.sql');await db.exec(p53.split('-- The DROPS day')[0]);
  await db.exec(`create unique index on sheets(company_id,kind,day);`);
  await db.exec(read('setup/130-import-snapshot-scope.sql'));
  if(withPart150){const sql=read('setup/150-numbers-by-time.sql');await db.exec(sql);await db.exec(sql);}
  await db.exec(`insert into companies(name,slug) values('TakeOff','takeoff');insert into staff(company_id,name,role) select id,'Office','office' from companies;insert into cur select id from staff;`);
  return db;
}
const imp=async(db,kind,day,rows)=>(await db.query('select import_sheet($1,$2,$3) r',[kind,day,JSON.stringify(rows)])).rows[0].r;
const drop=(ref,ret)=>({ref,reg:'R'+ref,name:'EXAMPLE '+ref,drop_local:'2026-12-14 08:00',return_local:ret,flight:''});
const pick=(ref,dt)=>({ref,reg:'R'+ref,name:'EXAMPLE '+ref,drop_local:dt,return_local:'2026-12-30 10:00',flight:''});
const nums=async(db,kind,day)=>Object.fromEntries((await db.query(`select b.ref,b.num from bookings b join sheets s on s.id=b.sheet_id where s.kind=$1 and s.day=$2 order by b.ref`,[kind,day])).rows.map(r=>[r.ref,r.num]));
// The site's order on the 21st: roughly latest first.
const site=[drop('F','2026-12-21 17:45'),drop('E','2026-12-21 17:35'),drop('D','2026-12-21 14:35'),drop('C','2026-12-21 12:25'),drop('A','2026-12-21 09:30'),drop('B','2026-12-21 11:55')];

{ const db=await makeDb(false); await imp(db,'drops','2026-12-21',site);
  const n=await nums(db,'drops','2026-12-21');
  check('before part 150: numbers follow the site order (09:30 is #5)',n.A===5&&n.F===1,n); }

const db=await makeDb(true);
const def=(await db.query(`select pg_get_functiondef('public.import_sheet(text,date,jsonb,jsonb)'::regprocedure) d`)).rows[0].d;
check('part 150 run twice: import_sheet calls the sort once',def.split('private.import_rows_by_time').length===2);
await imp(db,'drops','2026-12-21',site);
let n=await nums(db,'drops','2026-12-21');
check('DROPS: first import numbers by return time (09:30 #1, 11:55 #2 … 17:45 #6)',JSON.stringify(n)===JSON.stringify({A:1,B:2,C:3,D:4,E:5,F:6}),n);
await imp(db,'drops','2026-12-21',[drop('G','2026-12-21 10:00'),...site,drop('H','2026-12-21 08:00')]);
n=await nums(db,'drops','2026-12-21');
check('DROPS: re-import keeps every number, later bookings get the next ones in time order',n.A===1&&n.F===6&&n.H===7&&n.G===8,n);
await imp(db,'picks','2026-12-21',[pick('P3','2026-12-21 15:00'),pick('P1','2026-12-21 05:10'),{...pick('PX',''),drop_local:''},pick('P2','2026-12-21 05:10')]);
n=await nums(db,'picks','2026-12-21');
check('PICKS: numbered by drop-off time, ties keep file order, no time last',n.P1===1&&n.P2===2&&n.P3===3,n);
const sorted=(await db.query(`select private.import_rows_by_time('drops',$1) r`,[JSON.stringify(site)])).rows[0].r.map(r=>r.ref).join('');
check('sort helper: DROPS rows by return time',sorted==='ABCDEF',sorted);

// Part 150b: a sheet imported before part 150 renumbered once, by time, removed cars last.
{ const old=await makeDb(false); await imp(old,'drops','2026-12-21',site); await imp(old,'drops','2026-12-20',[drop('Y','2026-12-20 18:00'),drop('X','2026-12-20 09:00')]);
  await old.exec(`update bookings set removed_at=now() where ref='C'`);
  await old.exec(read('setup/150b-renumber-from-21-dec.sql'));
  const a=await nums(old,'drops','2026-12-21'),b=await nums(old,'drops','2026-12-20');
  check('150b: 21 Dec renumbered by time, removed car last',JSON.stringify(a)===JSON.stringify({A:1,B:2,C:6,D:3,E:4,F:5}),a);
  check('150b: sheets before 21 Dec untouched',b.Y===1&&b.X===2,b); }
console.log(passed+' passed');
