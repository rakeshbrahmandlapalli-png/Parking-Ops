// Supabase Edge Function: flights
//
// Fills in flight times on DROPS cars, the same two ways the Google Sheet did:
//
//   (All timings below are the defaults; owners and managers change them in
//   the app under Settings, stored in companies.flight_settings.)
//
//   SCHEDULE (AeroDataBox)  every 90 min in working hours, tonight's sheet
//     only, and when someone presses "Fill times".
//     The published timetable for the day: scheduled landing, cancellations,
//     "the airline has moved it later" before the plane has even left, and
//     the real landing time once it's down. Up to 3 calls per sheet, fewer
//     once the day's early flights are down. Its monthly quota ran out on
//     10 Oct 2026 (the timer ran it every hour for two days of sheets, and
//     Check flights ran it too). Since 12 Oct 2026 it's AeroDataBox's own
//     Starter plan (api.aerodatabox.com, 40,000 units a month, 5 calls a
//     second), not RapidAPI.
//
//   LIVE (FlightRadar24)    every 30 min, 06:00 to midnight.
//     Where the aircraft actually is, and its ETA. Credits are charged per
//     RESULT, so only flights near their landing time are asked about
//     (90 min before until 5 h after), only for cars not yet handed back,
//     and only arrivals into our airport. A flight due within the hour with
//     no aircraft in the air is marked DELAY.
//
// Called three ways (POST JSON):
//   { action: "timer" }  by the database timer every 10 min, with the x-timer
//                        header. Decides for itself whether a check is due.
//   { action: "check" }  by the "Check flights" button, with their sign-in.
//                        FR24 only.
//   { action: "timetable", day }  by "Fill times · AeroData": the AeroDataBox
//                        half only, for the sheet on screen (no FR24 credits).
//   Both buttons: owners, managers and the office (the "flights" or
//   "settings" permission) any time; drivers and terminal staff 2 presses an
//   hour between both buttons (Rakesh, 12 Oct 2026). View-only: none.
//
// Secrets (Edge Functions → Secrets): FR24_TOKEN, AERODATABOX_KEY. Either can
// be missing; that half is skipped and the Flights screen says so.
// "Verify JWT" must be OFF (the timer has no sign-in); callers are checked here.
import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// ── rules (measured on the Sheet in Aug 2026; see TAKEOFF-COMPLETE-UPDATED.gs) ──
// Timings are set in the app (Settings, owner and manager) and stored on the
// company; these are the defaults the Sheet ran on.
type Timing = { enabled: boolean; live_every_min: number; schedule_every_hours: number; active_from: number; active_to: number; before_min: number; after_hours: number };
const DEFAULT_TIMING: Timing = { enabled: true, live_every_min: 30, schedule_every_hours: 2, active_from: 6, active_to: 24, before_min: 90, after_hours: 5 };
const timingOf = (c: Company): Timing => ({ ...DEFAULT_TIMING, ...(c.flight_settings ?? {}) });
const SLACK_MIN = 2;   // the timer wakes every 10 min, a little late at times
const TIMER_SLOTS = 10;   // with { slot: true }, one minute in ten per client
const PRESSES_PER_HOUR = 2;   // drivers and terminal staff, both buttons together
const DELAY_WITHIN = 60, DELAY_AFTER = 20;
const MIN_DELAY = 15, MAX_DELAY = 360, MAX_EARLY = 60, MIN_FLIGHT = 20;
const FR24_BATCH = 15, FR24_GAP_MS = 6500, FR24_MAX_CALLS = 6;
const AERO_GAP_MS = 1200, TIMETABLE_EVERY_MIN = 90;
// Between the full runs, a quick look every 15 min at the arrivals around now
// (2 h back, 4 h ahead), only while a car in that window is still waiting on
// its flight: delays and landings reach the car in 15 min, not 90 (4 Nov 2026,
// Rakesh: the AeroDataBox plan was 6-12% used).
const NEAR_EVERY_MIN = 15, NEAR_BACK_H = 2, NEAR_AHEAD_H = 4;
// Each evening from 18:00 (the client's time), the next two DROPS sheets get a
// full run, so a cancellation or a big change shows a day early (4 Nov 2026).
const AHEAD_FROM_HOUR = 18, AHEAD_DAYS = 2;
// The answer once the month's units are spent. Asking again only draws the
// same answer, so a press within 6 h of it doesn't call at all.
// A suspended subscription (402 "the latest payment ... failed, so access is
// suspended", 12 Dec 2026) is the same: no answer until it's paid.
const QUOTA_GONE = /quota|suspended/i, QUOTA_WAIT_H = 6;

// ── the free plan (12 Dec 2026, Rakesh: until the paid plan is renewed) ──
// Secret AERODATABOX_PLAN = "free" switches to AeroDataBox's free Basic plan on
// RapidAPI (400 units a month, 1 call a second), with its own key in
// AERODATABOX_FREE_KEY; AERODATABOX_KEY (the paid one) is left as it is.
// Delete AERODATABOX_PLAN to go back to the paid plan exactly as before.
// On the free plan: no 15-minute near looks and no evening look ahead; the
// timer does one full run a day per client at AERODATABOX_FREE_HOURS (client's
// local hours, default "14"; "11,17" for two); Fill times is for owners,
// managers and the office only; and the month's units are counted from
// flight_runs (runs logged plan "free", every client: the key is shared) so
// the timer keeps to its share of the month so far and nothing at all goes
// past AERODATABOX_FREE_UNITS (default 400). FR24 (live) is unchanged.
const FREE_UNITS_PER_CALL = 2, FREE_RUN_CALLS = 3;
type AeroPlan = { free: boolean; key: string; units: number; hours: number[] };
function aeroPlan(): AeroPlan | null {
  const free = String(Deno.env.get("AERODATABOX_PLAN") ?? "").trim().toLowerCase() === "free";
  const key = free ? Deno.env.get("AERODATABOX_FREE_KEY") : Deno.env.get("AERODATABOX_KEY");
  if (!key) return null;
  const units = Number(Deno.env.get("AERODATABOX_FREE_UNITS") ?? "") || 400;
  const hours = String(Deno.env.get("AERODATABOX_FREE_HOURS") ?? "14").split(",").map(Number).filter((h) => Number.isInteger(h) && h >= 0 && h < 24);
  return { free, key, units, hours: hours.length ? hours.sort((a, b) => a - b) : [14] };
}
const NO_KEY = () => String(Deno.env.get("AERODATABOX_PLAN") ?? "").trim().toLowerCase() === "free" ? "No AeroDataBox free key yet" : "No AeroDataBox key yet";
// On a car whose flight number isn't among the day's arrivals: usually the
// customer gave the outbound flight, or a typo. The app shows it on the row.
const NOT_FOUND = "Not in the timetable · check the flight number";
// Left on cars by the usual-time fill of 30 Sept (since removed); cleared.
const USUAL = "Usual time · not in today's timetable yet";

type Company = { id: string; name: string; time_zone: string; drops_day_end: string; airport_iata: string; airport_icao: string; flight_settings?: Partial<Timing> };
type Booking = {
  id: string; company_id: string; sheet_id: string; ref: string; reg: string; name: string; flight: string;
  return_at: string | null; cleared_at: string | null; overstay: boolean;
  sched_at: string | null; sched_time: string; est_at: string | null; est_time: string;
  flight_status: string; flight_note: string;
};

// ── flight numbers ────────────────────────────────────────────────────
// easyJet is U2 2464 on a booking and EZY2464 as a callsign: same aircraft.
const AIRLINE_ALIAS: Record<string, string> = {
  EZY: "U2", EJU: "EC", RYR: "FR", RUK: "RK", WZZ: "W6", WUK: "W9", EXS: "LS", TOM: "BY", BAW: "BA",
  VIR: "VS", EIN: "EI", SXS: "XQ", PGT: "PC", THY: "TK", VLG: "VY", TRA: "HV", AEE: "A3", ISR: "6H",
  KLM: "KL", DLH: "LH", AFR: "AF", SWR: "LX", AUA: "OS", BEL: "SN", TAP: "TP", IBE: "IB", AEA: "UX",
  LOT: "LO", SAS: "SK", QTR: "QR", UAE: "EK",
};
const norm = (v: unknown) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const isIata = (k: string) => /^[A-Z0-9]{2}\d{1,4}$/.test(k);
const isCallsign = (k: string) => /^[A-Z]{3}\d{1,4}$/.test(k);
const looksLikeFlight = (k: string) => isIata(k) || isCallsign(k);
// FR24 refuses a whole request when one entry isn't a real flight number, and
// "5422" or "93901" (the airline left off) passes isIata as "54" + "22". An
// airline code always has a letter in it, so only those go to FR24.
const fr24Flight = (k: string) => isIata(k) && /[A-Z]/.test(k.slice(0, 2));
// "The provided flight number '5422' is not a valid IATA flight number"
const FR24_BAD = /(?:flight number|callsign) '([^']+)' is not a valid/i;
function canon(v: unknown) {
  const k = norm(v), m = /^([A-Z]{3})(\d{1,4})$/.exec(k);
  if (m && AIRLINE_ALIAS[m[1]]) return AIRLINE_ALIAS[m[1]] + m[2];
  // "U2 02314" and "U22314" are the same flight.
  const n = /^([A-Z0-9]{2})0+(\d{1,4})$/.exec(k);
  return n ? n[1] + n[2] : k;
}

// ── time ──────────────────────────────────────────────────────────────
const MIN = 60000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function localParts(d: Date, tz: string) {
  const p: Record<string, string> = {};
  new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
    .formatToParts(d).forEach((x) => { p[x.type] = x.value; });
  const hour = p.hour === "24" ? "00" : p.hour;
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${hour}:${p.minute}`, hour: Number(hour) };
}
const hhmm = (d: Date, tz: string) => localParts(d, tz).time;
function addDays(day: string, n: number) { const d = new Date(day + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
// "2026-08-29 17:00Z" / "2026-08-29T17:00:00Z" / "2026-08-29 18:00+01:00"
function parseApiTime(v: unknown): Date | null {
  const s = String(v ?? "").trim(); if (!s) return null;
  const d = new Date(s.replace(" ", "T"));
  return isNaN(d.getTime()) ? null : d;
}
const minsBetween = (a: Date, b: Date) => (b.getTime() - a.getTime()) / MIN;

// The DROPS sheet for the shift running now (runs to drops_day_end next morning).
function shiftDay(c: Company, now: Date) {
  const l = localParts(now, c.time_zone), end = String(c.drops_day_end || "06:00").slice(0, 5);
  return l.time <= end ? addDays(l.day, -1) : l.day;
}

// ── AeroDataBox: the timetable ────────────────────────────────────────
type Arrival = { keys: string[]; number: string; origin: string; codeshare: boolean; sched: Date | null; cancelled: boolean; diverted: boolean; late: Date | null; why: string; landed: Date | null };

async function aeroFetch(key: string, airport: string, from: string, to: string, free = false) {
  const path = `/flights/airports/iata/${airport}/${from}/${to}?direction=Arrival&withLeg=true&withCancelled=true&withCodeshared=true&withLocation=false`;
  // The free plan is only on RapidAPI: same paths, its own host and headers.
  const RAPID = "aerodatabox.p.rapidapi.com";
  const url = free ? `https://${RAPID}${path}` : `https://api.aerodatabox.com${path}`;
  const opts = { headers: free ? { "X-RapidAPI-Key": key, "X-RapidAPI-Host": RAPID } as Record<string, string> : { "X-Api-Key": key } };
  // Per-second limit: a button press can land on top of the timer's own run,
  // so wait a little longer each time (2.4 s, 4.8 s, 7.2 s) before giving up.
  let res = await fetch(url, opts), text = "";
  for (let i = 1; res.status === 429 && i <= 3; i++) {
    text = await res.text();
    if (QUOTA_GONE.test(text)) break;   // a spent month: retrying won't help
    await sleep(AERO_GAP_MS * 2 * i); res = await fetch(url, opts); text = "";
  }
  if (res.status === 204) return [];
  if (!text) text = await res.text();
  if (!res.ok) throw new Error(`AeroDataBox ${res.status}: ${text.slice(0, 200)}`);
  const json = JSON.parse(text || "{}");
  return (json.arrivals ?? []) as Record<string, any>[];
}

// Every arrival from 05:00 on the sheet's day for 26 hours, in 12-hour chunks
// (the API refuses longer ranges). Times asked for are the airport's local time.
// want(from, to) false skips a chunk (no car still waiting on a flight in it).
// spent.n counts the requests made (part 100: the AeroDataBox units estimate), failed ones too.
async function aeroDay(key: string, c: Company, day: string, want: (from: string, to: string) => boolean = () => true, spent = { n: 0 }, only?: string[][], free = false) {
  const next = addDays(day, 1);
  const windows = only ?? [[`${day}T05:00`, `${day}T17:00`], [`${day}T17:00`, `${next}T05:00`], [`${next}T05:00`, `${next}T07:00`]];
  const out: Arrival[] = [];
  let calls = 0, skipped = 0;
  for (let i = 0; i < windows.length; i++) {
    if (!want(windows[i][0], windows[i][1])) { skipped++; continue; }
    if (calls++) await sleep(AERO_GAP_MS);
    spent.n++;
    for (const f of await aeroFetch(key, c.airport_iata, windows[i][0], windows[i][1], free)) {
      const leg = f.movement ?? f.arrival ?? {};
      const num = String(f.number ?? "");
      const keys = new Set<string>();
      const k = canon(num); if (looksLikeFlight(k)) keys.add(k);
      const digits = /(\d{1,4})\s*$/.exec(num), icao = f.airline?.icao;
      if (icao && digits) { const alt = canon(String(icao).toUpperCase() + digits[1]); if (looksLikeFlight(alt)) keys.add(alt); }
      if (!keys.size) continue;

      const sched = parseApiTime(leg.scheduledTime?.utc);
      const cancelled = /^cancel/i.test(String(f.status ?? ""));
      const diverted = /^divert/i.test(String(f.status ?? ""));

      // Landed: fact, not forecast. A plane can't land before it took off —
      // AeroDataBox once reported FR9630 arrived while still in Barcelona.
      // A diverted flight's landing is somewhere else, not here.
      let landed = diverted ? null : parseApiTime(leg.actualTime?.utc ?? leg.runwayTime?.utc);
      const dep = f.departure ?? null;
      const depOff = dep ? parseApiTime(dep.actualTime?.utc ?? dep.revisedTime?.utc) : null;
      if (landed && depOff && minsBetween(depOff, landed) < MIN_FLIGHT) landed = null;

      // Running late: the airline's revised arrival, or its departure delay
      // carried forward, whichever is LATER (the arrival revision lags).
      let late = parseApiTime(leg.revisedTime?.utc ?? leg.predictedTime?.utc);
      let why = late ? "airline estimate" : "";
      if (sched && dep) {
        const depSched = parseApiTime(dep.scheduledTime?.utc);
        if (depSched && depOff) {
          const off = Math.round(minsBetween(depSched, depOff));
          if (off >= MIN_DELAY && (!late || sched.getTime() + off * MIN > late.getTime())) {
            late = new Date(sched.getTime() + off * MIN); why = `departed ${off} min late`;
          }
        }
      }
      out.push({ keys: [...keys], number: canon(num), origin: String(dep?.airport?.municipalityName ?? dep?.airport?.name ?? dep?.airport?.iata ?? ""),
        codeshare: /codeshared/i.test(String(f.codeshareStatus ?? "")), sched, cancelled, diverted, late, why, landed });
    }
  }
  return { arrivals: out, partial: skipped > 0 };
}

// ── FlightRadar24: where the aircraft is ──────────────────────────────
async function fr24Live(token: string, c: Company, keys: string[], param: "flights" | "callsigns") {
  const qs = new URLSearchParams({ [param]: keys.join(","), airports: `inbound:${c.airport_iata}` });
  const res = await fetch(`https://fr24api.flightradar24.com/api/live/flight-positions/full?${qs}`, {
    headers: { Accept: "application/json", "Accept-Version": "v1", Authorization: `Bearer ${token}` },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`FR24 ${res.status}: ${text.slice(0, 200)}`);
  return (JSON.parse(text || "{}").data ?? []) as Record<string, any>[];
}

// ── one company ───────────────────────────────────────────────────────
// by: the staff member who pressed a button (counts their presses this hour).
async function logRun(admin: SupabaseClient, c: Company, source: string, trigger: string, result: Record<string, unknown>, by = "") {
  await admin.from("flight_runs").insert({ company_id: c.id, source, trigger, result: by ? { ...result, by } : result });
}
// The key is shared by every client: one client's spent month is everyone's.
// Only the latest timetable run counts (a later one that worked means the
// allowance is back), and the plan renews on its own date, so 6 h at most.
async function quotaGone(admin: SupabaseClient, now: Date) {
  const { data } = await admin.from("flight_runs").select("at, result").eq("source", "schedule")
    .order("at", { ascending: false }).limit(1).maybeSingle();
  return !!data && QUOTA_GONE.test(String(data.result?.error ?? "")) && minsBetween(new Date(data.at), now) < QUOTA_WAIT_H * 60;
}
// Free plan: units spent this calendar month on runs made on the free plan
// (every client), and the share of the month's units the timer may have used
// by now (so a busy first week can't leave nothing for the rest of the month).
async function freeUnitsUsed(admin: SupabaseClient, now: Date) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const { data } = await admin.from("flight_runs").select("result").eq("source", "schedule").eq("result->>plan", "free").gte("at", start);
  return (data ?? []).reduce((n: number, r: any) => n + (Number(r.result?.calls) || 0), 0) * FREE_UNITS_PER_CALL;
}
function freeShareNow(units: number, now: Date) {
  const days = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  return Math.floor(units * now.getUTCDate() / days);
}
// The timer's free run: one per listed hour, the first timer at or after it.
async function freeRunDue(admin: SupabaseClient, c: Company, plan: AeroPlan, now: Date) {
  const l = localParts(now, c.time_zone), at = plan.hours.filter((h) => h <= l.hour).pop();
  if (at === undefined) return false;
  const last = await lastRun(admin, c, "schedule", "full");
  if (!last) return true;
  const p = localParts(last, c.time_zone);
  return p.day !== l.day || p.hour < at;
}

// kind: "" any run of the source; "full" only the timetable's full runs (not
// the 15-minute near looks or the evening look ahead); "ahead" only those.
async function lastRun(admin: SupabaseClient, c: Company, source: string, kind: "" | "full" | "ahead" = "") {
  let q = admin.from("flight_runs").select("at").eq("company_id", c.id).eq("source", source);
  if (kind === "full") q = q.is("result->>kind", null);
  if (kind === "ahead") q = q.eq("result->>kind", "ahead");
  const { data } = await q.order("at", { ascending: false }).limit(1).maybeSingle();
  return data ? new Date(data.at) : null;
}
async function saveChanges(admin: SupabaseClient, changes: Map<string, Record<string, unknown>>) {
  for (const [id, patch] of changes) {
    const { error } = await admin.from("bookings").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
    if (error) throw new Error(error.message);
  }
}
function patchOf(changes: Map<string, Record<string, unknown>>, b: Booking) {
  let p = changes.get(b.id); if (!p) { p = {}; changes.set(b.id, p); }
  return p;
}

// kind "near": only the arrivals around now (NEAR_BACK_H back, NEAR_AHEAD_H
// ahead) for tonight's sheet, one call, and none (nothing logged) when no car
// in that window is waiting on its flight. "ahead": a full run of later sheets.
async function checkSchedule(admin: SupabaseClient, c: Company, days: string[], trigger: string, by = "", kind: "" | "near" | "ahead" = "") {
  const plan = aeroPlan();
  if (!plan) return { skipped: NO_KEY() };
  const key = plan.key;
  const now = new Date(), tz = c.time_zone;
  if (await quotaGone(admin, now)) return { skipped: "AeroData's monthly allowance is used up. Try Fill times again later." };
  if (plan.free) {
    if (kind) return { skipped: "Not on the free plan" };
    const used = await freeUnitsUsed(admin, now), need = FREE_RUN_CALLS * FREE_UNITS_PER_CALL * days.length;
    if (used + need > plan.units) return { skipped: `AeroData free plan: this month's ${plan.units} units are used up (${used}).` };
    if (trigger === "timer" && used + need > freeShareNow(plan.units, now)) return { skipped: `AeroData free plan: ${used} of ${plan.units} units used, saving the rest for later in the month.` };
  }
  const tally = { filled: 0, moved: 0, expected: 0, landed: 0, cancelled: 0, diverted: 0, notfound: 0, sheets: 0, done: 0, calls: 0, error: "" };
  const spent = { n: 0 };
  let fetchedDays = 0;

  for (const day of days) {
    const { data: sheet } = await admin.from("sheets").select("id").eq("company_id", c.id).eq("kind", "drops").eq("day", day).maybeSingle();
    if (!sheet) continue;
    const { data: rows, error } = await admin.from("bookings").select("*").eq("sheet_id", sheet.id);
    if (error) throw new Error(error.message);
    if (!rows?.length) continue;
    // Overstays keep an old day's flight number: today's run of it is a different plane.
    const cars = (rows as Booking[]).filter((b) => b.flight && !b.overstay && looksLikeFlight(canon(b.flight)));
    // Every flight already down or cancelled, and no car waiting for a flight
    // number: the timetable has nothing left to tell, so don't spend calls.
    if (rows.every((b) => b.overstay || b.cleared_at || ["landed", "cancelled"].includes(b.flight_status))) { tally.done++; continue; }
    tally.sheets++;

    // Only the 12-hour chunks with a car FR24 can't update: one already
    // matched to the timetable needs the chunk around its time (an hour
    // either side); one not matched yet, or with no flight number, needs
    // every chunk. Landed, cancelled and handed-back cars need none, and
    // nor does a flight FR24 has in the air (it has the ETA; the timetable
    // only adds the scheduled time, cancellations and late departures).
    const waiting = (rows as Booking[]).filter((b) => !b.overstay && !b.cleared_at && !["landed", "cancelled", "airborne"].includes(b.flight_status));
    const local = (d: Date) => { const l = localParts(d, tz); return `${l.day}T${l.time}`; };
    const want = (from: string, to: string) => waiting.some((b) => {
      if (!b.flight || !b.sched_at) return true;
      const at = new Date(b.sched_at).getTime();
      return local(new Date(at + 60 * MIN)) >= from && local(new Date(at - 60 * MIN)) < to;
    });
    let only: string[][] | undefined, wantNow = want;
    if (kind === "near") {
      const from = local(new Date(now.getTime() - NEAR_BACK_H * 60 * MIN)), to = local(new Date(now.getTime() + NEAR_AHEAD_H * 60 * MIN));
      only = [[from, to]];
      // Only a car with a flight number due in the window (its flight's time, or
      // the booked time while not matched yet).
      wantNow = () => waiting.some((b) => {
        const at = b.flight && (b.sched_at ?? b.return_at); if (!at) return false;
        const t = local(new Date(at)); return t >= from && t < to;
      });
    }
    let arrivals: Arrival[], partial = false;
    // The API allows about one request a second: the gap between days too, not
    // just between one day's three windows (two back to back drew a 429).
    if (fetchedDays++) await sleep(AERO_GAP_MS);
    try { ({ arrivals, partial } = await aeroDay(key, c, day, wantNow, spent, only, plan.free)); if (only) partial = true; }
    catch (err) { tally.error = (err as Error).message; if (QUOTA_GONE.test(tally.error)) break; continue; }
    finally { tally.calls = spent.n; }

    // Keep the day's arrivals, so a car with no flight number can be offered
    // the flights landing near its booked time (part 7; skipped if not run).
    const seen = new Set<string>();
    const table = arrivals.filter((a) => a.sched && !a.codeshare && looksLikeFlight(a.number)).map((a) => ({
      company_id: c.id, flight: a.number, sched_at: a.sched!.toISOString(), origin: a.origin.slice(0, 60),
      status: a.cancelled ? "cancelled" : "", updated_at: new Date().toISOString(),
    })).filter((r) => { const k = r.flight + r.sched_at; if (seen.has(k)) return false; seen.add(k); return true; });
    if (table.length) {
      const { error: tErr } = await admin.from("timetable").upsert(table, { onConflict: "company_id,flight,sched_at" });
      if (tErr && !/timetable/.test(tErr.message)) console.error("timetable save failed", tErr.message);
    }

    const changes = new Map<string, Record<string, unknown>>();
    const activity: Record<string, unknown>[] = [];
    const missing: Booking[] = [];
    for (const b of cars) {
      const k = canon(b.flight), booked = b.return_at ? new Date(b.return_at) : null;
      const runs = arrivals.filter((a) => a.keys.includes(k));
      const flag = (note: string) => {
        tally.notfound++;
        if (!b.flight_status && !b.sched_at && b.flight_note !== note) patchOf(changes, b).flight_note = note;
      };
      // A chunk skipped as done: no news is not "not in the timetable".
      if (!runs.length) { if (!partial) missing.push(b); continue; }
      // A daily number appears more than once in 26 hours: take the run
      // nearest the time the customer booked, and never one 6 h away.
      const timed = runs.filter((a) => a.sched && (!booked || Math.abs(minsBetween(booked, a.sched!)) <= MAX_DELAY))
        .sort((x, y) => booked ? Math.abs(minsBetween(booked, x.sched!)) - Math.abs(minsBetween(booked, y.sched!)) : 0);
      // A cancelled run only counts if it's this car's run: near the booked time
      // (above), or a cancellation listed with no time at all. A cancelled run
      // of the same number on another day is not this car's flight.
      const run = timed[0] ?? (runs.every((a) => a.cancelled) ? runs.find((a) => !a.sched) ?? null : null);
      if (!run) {
        // The flight is on, just far from the booked time: the car takes the
        // flight's time (so the board orders it by that) and keeps the warning.
        const near = runs.filter((a) => a.sched && !a.cancelled)
          .sort((x, y) => booked ? Math.abs(minsBetween(booked, x.sched!)) - Math.abs(minsBetween(booked, y.sched!)) : 0)[0];
        if (!near) { if (!partial) flag(NOT_FOUND); continue; }
        tally.notfound++;
        const note = `Lands ${hhmm(near.sched!, tz)}, over 6 h from the booked time · check the flight number`;
        if (!b.sched_at || new Date(b.sched_at).getTime() !== near.sched!.getTime() || (b.flight_status === "" || b.flight_status === "scheduled") && b.flight_note !== note) {
          Object.assign(patchOf(changes, b), { sched_at: near.sched!.toISOString(), sched_time: hhmm(near.sched!, tz),
            ...(["", "scheduled", "cancelled"].includes(b.flight_status) ? { flight_status: "scheduled", flight_note: note } : {}) });
        }
        continue;
      }

      if (run.cancelled) {
        if (b.flight_status !== "cancelled") {
          Object.assign(patchOf(changes, b), { flight_status: "cancelled", flight_note: `Cancelled · timetable, checked ${hhmm(now, tz)}` });
          activity.push({ company_id: c.id, staff_name: "Flights", sheet_id: b.sheet_id, booking_id: b.id, reg: b.reg, customer: b.name, action: "CANCELLED", value: b.flight });
          tally.cancelled++;
        }
        continue;
      }
      if (!run.sched) continue;

      const p = patchOf(changes, b);
      if (/check the flight number$/.test(b.flight_note) || b.flight_note === USUAL) p.flight_note = "";
      if (!b.sched_at || new Date(b.sched_at).getTime() !== run.sched.getTime()) {
        Object.assign(p, { sched_at: run.sched.toISOString(), sched_time: hhmm(run.sched, tz) });
        if (b.sched_at) tally.moved++; else tally.filled++;
        if (!b.flight_status || b.flight_status === "cancelled") p.flight_status = "scheduled";
      }

      if (run.landed && b.flight_status !== "landed") {
        Object.assign(p, { est_at: run.landed.toISOString(), est_time: hhmm(run.landed, tz), flight_status: "landed", flight_note: `Landed ${hhmm(run.landed, tz)} · timetable feed` });
        tally.landed++;
        continue;
      }
      // Diverted (4 Nov 2026): it is landing somewhere else for now. The car
      // says so and the office gets a push (setup 146), so nobody waits at the
      // desk. A landing here later, or FR24 seeing it inbound, takes over.
      if (run.diverted) {
        if (b.flight_status !== "diverted" && b.flight_status !== "landed") {
          Object.assign(p, { est_at: null, est_time: "", flight_status: "diverted", flight_note: `Diverted · timetable, checked ${hhmm(now, tz)}` });
          activity.push({ company_id: c.id, staff_name: "Flights", sheet_id: b.sheet_id, booking_id: b.id, reg: b.reg, customer: b.name, action: "DIVERTED", value: b.flight });
          tally.diverted++;
        }
        if (!Object.keys(p).length) changes.delete(b.id);
        continue;
      }
      // No longer diverted (on its way here again): back to its timetable time.
      if (b.flight_status === "diverted") Object.assign(p, { flight_status: "scheduled", flight_note: "" });
      // Never argue with a live FR24 reading or a landing.
      const free = ["", "scheduled", "expected", "delayed", "cancelled", "diverted"].includes(b.flight_status);
      const off = run.late ? minsBetween(run.sched, run.late) : 0;
      if (free && run.late && off >= MIN_DELAY && off <= MAX_DELAY && b.est_at !== run.late.toISOString()) {
        Object.assign(p, { est_at: run.late.toISOString(), est_time: hhmm(run.late, tz), flight_status: "expected", flight_note: `Expected ${hhmm(run.late, tz)} (${run.why})` });
        tally.expected++;
      }
      if (!Object.keys(p).length) changes.delete(b.id);
    }

    // Not in the day's timetable: the office checks it by hand (the board
    // says CHECK MANUALLY). A usual time from other days was tried on 30 Sept
    // and read as if the flight was on; it's cleared from any car that has it.
    for (const b of missing) {
      tally.notfound++;
      if (b.flight_note === USUAL) { Object.assign(patchOf(changes, b), { sched_at: null, sched_time: "", flight_status: "", flight_note: NOT_FOUND }); continue; }
      // FR24 found no aircraft for it and said DELAY, but it isn't landing
      // here today at all (often the outbound flight number): check it.
      if (b.flight_status === "delayed" && !b.sched_at) { Object.assign(patchOf(changes, b), { est_at: null, est_time: "", flight_status: "", flight_note: NOT_FOUND }); continue; }
      if (!b.flight_status && !b.sched_at && b.flight_note !== NOT_FOUND) patchOf(changes, b).flight_note = NOT_FOUND;
    }
    await saveChanges(admin, changes);
    if (activity.length) await admin.from("activity").insert(activity);
  }
  // A near look that found no car to ask about cost nothing: not logged.
  if (kind === "near" && !tally.calls && !tally.error) return tally;
  // Nor a look ahead with no later sheet imported yet: tried again next time.
  if (kind === "ahead" && !tally.calls && !tally.sheets && !tally.done && !tally.error) return tally;
  await logRun(admin, c, "schedule", trigger, { ...tally, day: days.join(","), ...(kind ? { kind } : {}), ...(plan.free ? { plan: "free" } : {}) }, by);
  return tally;
}

async function checkLive(admin: SupabaseClient, c: Company, day: string, trigger: string, by = "") {
  const token = Deno.env.get("FR24_TOKEN");
  if (!token) return { skipped: "No FlightRadar24 token yet" };
  const now = new Date(), tz = c.time_zone, stamp = hhmm(now, tz), T = timingOf(c);
  const tally = { looked: 0, calls: 0, written: 0, delayed: 0, landed: 0, error: "" };

  const { data: sheet } = await admin.from("sheets").select("id").eq("company_id", c.id).eq("kind", "drops").eq("day", day).maybeSingle();
  if (!sheet) { await logRun(admin, c, "live", trigger, { ...tally, note: "No DROPS sheet for " + day }, by); return tally; }
  const { data: rows, error } = await admin.from("bookings").select("*").eq("sheet_id", sheet.id).neq("flight", "").is("cleared_at", null);
  if (error) throw new Error(error.message);

  const changes = new Map<string, Record<string, unknown>>();
  const wanted = new Map<string, Booking[]>();
  for (const b of rows as Booking[]) {
    const k = canon(b.flight);
    if (b.overstay || !looksLikeFlight(k) || ["landed", "cancelled"].includes(b.flight_status)) continue;
    // An ETA that has passed with the aircraft gone from the feed: it's down.
    // Costs nothing to work out.
    if (b.flight_status === "airborne" && b.est_at && new Date(b.est_at) < now) {
      Object.assign(patchOf(changes, b), { flight_status: "landed", flight_note: /over 6 h from the booked time/.test(b.flight_note) ? b.flight_note : `Landed about ${b.est_time} (last ETA)` });
      tally.landed++; continue;
    }
    const tracked = ["airborne", "expected"].includes(b.flight_status) && b.est_at;
    const anchor = new Date((tracked ? b.est_at : b.sched_at ?? b.return_at) ?? 0);
    if (!anchor.getTime()) continue;
    const toGo = minsBetween(now, anchor);
    if (toGo > T.before_min || toGo < -T.after_hours * 60) continue;     // not worth a credit yet
    if (!wanted.has(k)) wanted.set(k, []);
    wanted.get(k)!.push(b);
  }

  const keys = [...wanted.keys()];
  tally.looked = keys.length;
  const hits = new Map<string, Date>();
  // Only flights FR24 actually answered for: a failed request or the per-run
  // limit must not read as "no aircraft in the air" and mark cars DELAY.
  const asked = new Set<string>();
  const groups: { param: "flights" | "callsigns"; keys: string[] }[] = [];
  // EZY612 must go as a callsign; one malformed entry rejects the whole request.
  // Sorted into flights and callsigns first, then 15 a request: 20 flights and
  // 5 callsigns are 3 requests, not 4 (each one after the first waits 6.5 s).
  const byParam = { flights: keys.filter(fr24Flight), callsigns: keys.filter((k) => !isIata(k) && isCallsign(k)) };
  for (const param of ["flights", "callsigns"] as const) {
    for (let i = 0; i < byParam[param].length; i += FR24_BATCH) groups.push({ param, keys: byParam[param].slice(i, i + FR24_BATCH) });
  }
  const want = [c.airport_iata, c.airport_icao].map((x) => String(x || "").toUpperCase()).filter(Boolean);
  for (const g of groups.filter((x) => x.keys.length)) {
    if (tally.calls >= FR24_MAX_CALLS) { tally.error = "Stopped at the per-run call limit"; break; }
    if (tally.calls) await sleep(FR24_GAP_MS);   // plan allows 10 requests a minute
    tally.calls++;
    try {
      let recs: Record<string, any>[];
      try { recs = await fr24Live(token, c, g.keys, g.param); }
      catch (err) {
        // One number FR24 won't take: the rest of the request again without it,
        // so one typo doesn't leave 14 other flights unchecked.
        const bad = FR24_BAD.exec((err as Error).message)?.[1];
        const rest = bad ? g.keys.filter((k) => k !== bad && k !== canon(bad)) : [];
        if (!bad || rest.length === g.keys.length || !rest.length || tally.calls >= FR24_MAX_CALLS) throw err;
        g.keys = rest;
        await sleep(FR24_GAP_MS); tally.calls++;
        recs = await fr24Live(token, c, g.keys, g.param);
      }
      g.keys.forEach((k) => asked.add(k));
      for (const rec of recs) {
        const k = [canon(rec.flight), canon(rec.callsign)].find((x) => x && wanted.has(x));
        if (!k || hits.has(k)) continue;
        const dest = [rec.dest_iata, rec.dest_icao, rec.dest_icao_actual].map((v) => String(v || "").toUpperCase()).filter(Boolean);
        if (dest.length && !dest.some((d) => want.includes(d))) continue;   // wrong leg
        const eta = parseApiTime(rec.eta ?? rec.eta_utc);
        if (!eta) continue;
        const ahead = minsBetween(now, eta);
        if (ahead < -60 || ahead > 900) continue;
        hits.set(k, eta);
      }
    } catch (err) { tally.error = (err as Error).message; }
  }

  for (const [k, cars] of wanted) {
    if (!asked.has(k)) continue;   // not checked this run: leave as it was
    const eta = hits.get(k);
    for (const b of cars) {
      const p = patchOf(changes, b);
      p.flight_checked_at = now.toISOString();
      // A flight far from the booked time keeps that warning over any FR24 news
      // (one missing from the timetable but found in the air is simply on).
      const warn = /over 6 h from the booked time/.test(b.flight_note) ? b.flight_note : "";
      const base = new Date((b.sched_at ?? b.return_at)!);
      if (eta && minsBetween(base, eta) >= -MAX_EARLY && minsBetween(base, eta) <= MAX_DELAY) {
        Object.assign(p, { est_at: eta.toISOString(), est_time: hhmm(eta, tz), flight_status: "airborne", flight_note: warn || `ETA · FR24, checked ${stamp}` });
        tally.written++;
      } else if (!eta && !b.sched_at && b.flight_note === NOT_FOUND) {
        // Not in today's arrivals: no aircraft is no news, not a delay.
      } else if (!eta && ["", "scheduled", "delayed"].includes(b.flight_status)) {
        // Only a delay if it ought to be in the air by now. Well past the time,
        // "no aircraft" more likely means it has already landed.
        const due = minsBetween(now, base);
        if (due <= DELAY_WITHIN && due >= -DELAY_AFTER) {
          if (b.flight_status !== "delayed") tally.delayed++;
          Object.assign(p, { est_at: null, est_time: "DELAY", flight_status: "delayed", flight_note: warn || `Not airborne at ${stamp}, so it will be late` });
        } else if (b.flight_status === "delayed") {
          Object.assign(p, { est_time: "", flight_status: b.sched_at ? "scheduled" : "", flight_note: warn });
        }
      }
    }
  }
  await saveChanges(admin, changes);
  await logRun(admin, c, "live", trigger, tally, by);
  return tally;
}

// Live (FR24) on its own timer. The timetable (AeroDataBox) every 90 min in
// working hours, tonight's sheet only (Rakesh, 10 Oct 2026, after the
// monthly quota ran out), plus the Fill times button.
async function runCompany(admin: SupabaseClient, c: Company, trigger: "timer" | "button", by = "") {
  const now = new Date(), today = shiftDay(c, now), T = timingOf(c);
  if (trigger === "timer" && !T.enabled) return { company: c.name, skipped: "Flight checks are switched off in Settings" };
  const out: Record<string, unknown> = { company: c.name, day: today };

  // Live: every 30 min in working hours; the button any time.
  const lastLive = await lastRun(admin, c, "live");
  const hour = localParts(now, c.time_zone).hour;
  // 22 to 6 is allowed too: a window that runs over midnight.
  const inHours = T.active_from < T.active_to ? hour >= T.active_from && hour < T.active_to : hour >= T.active_from || hour < T.active_to;
  if (trigger === "button" || (inHours && (!lastLive || minsBetween(lastLive, now) >= T.live_every_min - SLACK_MIN))) {
    out.live = await checkLive(admin, c, today, trigger, by);
  }
  const plan = aeroPlan();
  // Free plan: one full run at each listed hour, nothing in between.
  if (trigger === "timer" && plan?.free) {
    if (await freeRunDue(admin, c, plan, now)) out.schedule = await checkSchedule(admin, c, [today], "timer");
  } else if (trigger === "timer" && inHours && plan) {
    const lastFull = await lastRun(admin, c, "schedule", "full");
    if (!lastFull || minsBetween(lastFull, now) >= TIMETABLE_EVERY_MIN - SLACK_MIN) out.schedule = await checkSchedule(admin, c, [today], "timer");
    else {
      const lastAny = await lastRun(admin, c, "schedule");
      if (!lastAny || minsBetween(lastAny, now) >= NEAR_EVERY_MIN - SLACK_MIN) out.near = await checkSchedule(admin, c, [today], "timer", "", "near");
    }
    // The next two sheets, once each evening from 18:00 (only those already imported).
    if (hour >= AHEAD_FROM_HOUR) {
      const lastAhead = await lastRun(admin, c, "schedule", "ahead");
      const since = lastAhead ? localParts(lastAhead, c.time_zone) : null;
      if (!since || since.day !== localParts(now, c.time_zone).day || since.hour < AHEAD_FROM_HOUR) {
        const ahead = Array.from({ length: AHEAD_DAYS }, (_, i) => addDays(today, i + 1));
        if (out.schedule || out.near) await sleep(AERO_GAP_MS);
        out.ahead = await checkSchedule(admin, c, ahead, "timer", "", "ahead");
      }
    }
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply(405, { error: "POST only." });

  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { body = {}; }

  try {
    if (body.action === "timer") {
      const { data: ok } = await admin.rpc("timer_secret_ok", { p_secret: req.headers.get("x-timer") ?? "" });
      if (ok !== true) return reply(403, { error: "Not the timer." });
      if (!Deno.env.get("FR24_TOKEN")) return reply(200, { skipped: "No FlightRadar24 token yet" });
      // Suspended clients and the product owner's own login don't use paid credits.
      const { data: companies } = await admin.from("companies").select("*").is("suspended_at", null).neq("slug", "platform").order("created_at");
      // { slot: true } (setup 94: the timer wakes every minute): each client
      // gets one minute of the ten, so a client is still checked every 10 min
      // but clients no longer queue behind each other in one run. Clients
      // sharing a minute (more than 10) still go one after another, which
      // keeps FR24's 10-a-minute limit. Without it, every client every call.
      const slot = new Date().getUTCMinutes() % TIMER_SLOTS;
      const due = ((companies ?? []) as Company[]).filter((_, i) => body.slot !== true || i % TIMER_SLOTS === slot);
      const results = [];
      for (const c of due) {
        try { results.push(await runCompany(admin, c, "timer")); }
        catch (err) { results.push({ company: c.name, error: (err as Error).message }); }
      }
      return reply(200, { results });
    }

    if (body.action === "check" || body.action === "timetable") {
      const asCaller = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
        auth: { persistSession: false }, global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
      });
      const [{ data: companyId }, { data: full }, { data: settings }, { data: me }] = await Promise.all([asCaller.rpc("my_company"),
        asCaller.rpc("can", { p_action: "flights" }), asCaller.rpc("can", { p_action: "settings" }), asCaller.rpc("me")]);
      if (!companyId || !me?.id) return reply(401, { error: "Sign in again." });
      if (me.role === "view") return reply(403, { error: "View-only sign-ins can't check flights." });
      const { data: c } = await admin.from("companies").select("*").eq("id", companyId).single();
      // Drivers and terminal staff: 2 presses an hour, both buttons together.
      let left: number | null = null;
      if (full !== true && settings !== true) {
        const { data: mine } = await admin.from("flight_runs").select("at").eq("company_id", (c as Company).id).eq("result->>by", me.id)
          .gte("at", new Date(Date.now() - 60 * MIN).toISOString()).order("at", { ascending: true });
        const used = (mine ?? []).length;
        if (used >= PRESSES_PER_HOUR) {
          const wait = Math.max(1, Math.ceil(60 - minsBetween(new Date(mine![0].at), new Date())));
          return reply(429, { error: `You've used your ${PRESSES_PER_HOUR} flight checks this hour. Next one in ${wait} min.`, left: 0 });
        }
        left = PRESSES_PER_HOUR - used - 1;
      }
      if (body.action === "timetable") {
        const day = String(body.day ?? "");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return reply(400, { error: "Choose a DROPS sheet first." });
        const plan = aeroPlan();
        if (!plan) return reply(200, { schedule: { skipped: NO_KEY() } });
        // Free plan: 400 units a month is a handful of presses, kept for the
        // people listed in private.settings aerodata_free_staff (setup 150).
        // No list or no answer: nobody presses (the 14:00 run still happens).
        if (plan.free) {
          const { data: ok, error: okErr } = await admin.rpc("aerodata_free_staff_ok", { p_staff: me.id });
          if (okErr || ok !== true) return reply(403, { error: "Fill times is paused while AeroData is on the free plan." });
        }
        return reply(200, { schedule: await checkSchedule(admin, c as Company, [day], "button", me.id), left });
      }
      return reply(200, { ...(await runCompany(admin, c as Company, "button", me.id)), left });
    }

    return reply(400, { error: "Unknown action." });
  } catch (err) {
    return reply(500, { error: (err as Error).message ?? String(err) });
  }
});
