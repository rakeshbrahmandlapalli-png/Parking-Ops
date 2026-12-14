// Supabase Edge Function: takeoff-bookings — READ-ONLY sync from the Swift
// Airport Parking admin site into TakeOff's board.
//
//   { action: "preview" }                    a signed-in office/manager with the
//                                            import permission. Signs in to the booking
//                                            site, reads the approved reports and returns
//                                            what WOULD change. Writes nothing to bookings.
//   { action: "apply", expect_hash: "…" }    reads again; only if it still gives exactly the
//                                            previewed plan does it import (every day in one
//                                            transaction, through import_sheet_system, so
//                                            activity history and Undo work as for a hand import).
//   { action: "timer" }                      from the database clock (x-timer secret, part 91): for a company whose saved
//                                            schedule is on, at a saved time, checks and imports only if clean, else notifies.
//
// On the booking site it only signs in, searches and downloads (GET, plus the one
// sign-in POST); every address is checked against the approved host and report
// pages (swift.mjs). One run at a time per company (swift_lock); a failed sign-in
// pauses the sync for an hour instead of trying again. "Verify JWT" stays OFF (the
// caller is checked here).
//
// Per-company settings: private.auto_import.config, e.g.
//   { "base": "https://www.luton.swiftairportparking.co.uk/admin/", "manual_enabled": true,
//     "login_path": "index.php?req=login",
//     "login_fields": { "login": "login", "password": "password", "extra": { "action": "Sign In", "url": "%3F" } },
//     "export_path": "export_to_excel.php",
//     "drops_search": "…{FROM}…{TO}…", "picks_search": "…{FROM}…{TO}…", "flights_search": "…",
//     "scope": { "column": "<supplier column in the report>", "values": ["<TakeOff's supplier name>"] },
//     "drops_days": 2, "picks_days": 3, "page_size": 0 }
// The login is NOT here: it's what the owner saved in Settings → Booking website
// (part 101, password in Vault), else the Supabase secrets TAKEOFF_BOOKING_LOGIN and
// TAKEOFF_BOOKING_PASSWORD. The service-role key is a function secret too.
import { createClient } from "npm:@supabase/supabase-js@2";
import * as XLSX from "npm:xlsx@0.18.5";
import { matchFlights, addDaysKey } from "./reader.mjs";
import { makeClient247, surveyPage, parseJoblistLines, parseJoblistHtml, checkDay, pagesFor, postPagesFor, ready247 } from "./back247.mjs";
import { parseTsv, makeClient, readReport, parseHtmlTable, plan, planHash, previewView, reportStats, windowFor, siteDate, scriptOf, rangeFor, requestBudget, cleanTimes, dueSlot, scheduleDecision, flightFields, selectedBatches } from "./swift.mjs";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(SB_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });


function gridFrom(buf: Uint8Array): string[][] {
  // The export is a tab-separated "xls"; read it as text (cheap), SheetJS only for a real spreadsheet.
  // Dates are already text ("2026-10-05 15:00") in this export, so no serial-date handling.
  const tsv = parseTsv(buf);
  if (tsv) return tsv;
  const wb = XLSX.read(buf, { type: "array", raw: true });
  const ws = wb.Sheets[wb.SheetNames[0]];
  return (XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: "" }) as unknown[][])
    .map((row) => row.map((v) => (v == null ? "" : String(v))));
}

function fFieldsScripts(cfg: Record<string, unknown>, flightsSearch: string, base: string): string[] {
  return cfg.flights_post && flightsSearch ? [scriptOf(new URL(flightsSearch, base))] : [];
}

type Co = { id: string; slug: string; drops_day_end?: string };

// The login the owner saved in Settings → Booking website (part 101, password in Vault), else the secrets.
async function loginFor(company: Co): Promise<{ user: string; pass: string }> {
  const { data } = await admin.rpc("booking_site_login", { p_company: company.id });
  if (data && data.login && data.password) return { user: String(data.login), pass: String(data.password) };
  return { user: Deno.env.get("TAKEOFF_BOOKING_LOGIN") ?? "", pass: Deno.env.get("TAKEOFF_BOOKING_PASSWORD") ?? "" };
}

// Sign in once, read the approved reports, compare with what the app holds.
async function collect(company: Co, cfg: Record<string, unknown>, range?: { from: string; to: string }) {
  const base = String(cfg.base ?? "");
  const exportPath = String(cfg.export_path ?? "export_to_excel.php");
  const dropsSearch = String(cfg.drops_search ?? ""), picksSearch = String(cfg.picks_search ?? "");
  const cancelledSearch = cfg.cancelled_search ? String(cfg.cancelled_search) : "";
  const flightsSearch = cfg.flights_search ? String(cfg.flights_search) : "";
  if (!base || !dropsSearch || !picksSearch) throw new Error("The report addresses aren't set up for " + company.slug + ".");
  const scope = cfg.scope as never; // {all:true} | {column, values} | [{column, values}, …]
  const dw = range ?? windowFor(Date.now(), Number(cfg.drops_days ?? 2)), pw = range ?? windowFor(Date.now(), Number(cfg.picks_days ?? 3));
  const spanDays = (w: { from: string; to: string }) => Math.round((Date.parse(w.to + "T12:00:00Z") - Date.parse(w.from + "T12:00:00Z")) / 86400000) + 1;
  const fill = (path: string, w: { from: string; to: string }) => path.replace(/\{FROM\}/g, siteDate(w.from)).replace(/\{TO\}/g, siteDate(w.to));
  const client = makeClient({
    base, max_requests: range ? requestBudget(spanDays(dw)) : undefined, max_search_posts: spanDays(dw) + 2, hosts: cfg.hosts as string[] | undefined, login_path: cfg.login_path as string | undefined, login_fields: cfg.login_fields as never, post_scripts: fFieldsScripts(cfg, flightsSearch, base),
    scripts: [dropsSearch, picksSearch, flightsSearch, cancelledSearch, exportPath, String(cfg.flights_export_path ?? exportPath)].filter(Boolean).map((p) => scriptOf(new URL(p, base))),
  }, { fetch, ...(await loginFor(company)) });
  await client.login();
  const opts = { pageSize: Number(cfg.page_size ?? 0) || undefined };
  // The site's export comes back cut short for a multi-day search (14 Oct: 72 rows for three days that hold
  // about 230), but a one-day search exports in full. So: one search and export per day, like the office does by hand.
  const cutoff = (company.drops_day_end ?? "06:00").slice(0, 5);
  const eachDay = (w: { from: string; to: string }) => { const out: string[] = []; for (let d = w.from; d <= w.to; d = addDaysKey(d, 1)) out.push(d); return out; };
  async function readDays(search: string, w: { from: string; to: string }, field: string, keep?: (r: { ret?: { time: string } }, day: string) => boolean) {
    // deno-lint-ignore no-explicit-any
    const rows: any[] = []; let excludedScope = 0; const site: Record<string, number> = {}; let form = "";
    for (const d of eachDay(w)) {
      const one = { from: d, to: d };
      const buf = await client.download(fill(search, one), exportPath);
      const r = readReport(gridFrom(buf), scope, { ...opts, field, window: one, allowEmpty: true });
      // The site's own count for that search against what the download holds: a short download is never imported.
      const siteRows = (buf as unknown as { siteRows: number | null }).siteRows;
      if (siteRows == null) throw new Error("Couldn't read how many bookings the site lists for " + d + ", so the download can't be checked. Page text: \"" + String((buf as unknown as { siteNote?: string }).siteNote ?? "").slice(0, 120) + "\". Nothing was imported.");
      site[d] = siteRows; if (!form) form = String((buf as unknown as { siteForm?: string }).siteForm ?? "");
      if (siteRows != null && r.rows.length < siteRows) throw new Error("The booking site lists " + siteRows + " bookings for " + d + " but its download holds only " + r.rows.length + ". Nothing was imported.");
      rows.push(...(keep ? r.rows.filter((x: never) => keep(x, d)) : r.rows)); excludedScope += r.excludedScope;
    }
    if (!rows.length) throw new Error("The report has no bookings for this scope and dates. An empty result isn't accepted without a reason; nothing was imported.");
    return { rows, excludedScope, site, form };
  }
  // Returns before the cutoff on the day after belong to the last sheet, so that day is searched too, for those only.
  const dwx = { from: dw.from, to: addDaysKey(dw.to, 1) };
  const drops = await readDays(dropsSearch, dwx, "ret", (r, d) => d !== dwx.to || (!!r.ret && !!r.ret.time && r.ret.time <= cutoff));
  const flights: { rows: number; matched: number; cars: number; by_day: Record<string, number>; head: string[]; sample: string[] } = { rows: 0, matched: 0, cars: drops.rows.length, by_day: {}, head: [], sample: [] };
  if (flightsSearch) {
    // The Return Report has no Excel export: read its results table (flights_format "html"), or a download.
    // One search per day, like the bookings: a several-day search can come back cut short.
    const fFields = cfg.flights_post as Record<string, string> | undefined; // the Return Report's search is a POST form
    // deno-lint-ignore no-explicit-any
    const fRows: any[] = [];
    for (const d of eachDay(dwx)) {
      const one = { from: d, to: d };
      const fGrid = cfg.flights_format === "html"
        ? parseHtmlTable(fFields ? await client.postPage(flightsSearch, flightFields(fFields, d, siteDate)) : await client.page(fill(flightsSearch, one)))
        : gridFrom(await client.download(fill(flightsSearch, one), String(cfg.flights_export_path ?? exportPath)));
      const f = readReport(fGrid, scope, { ...opts, allowEmpty: true, flights: true });
      flights.by_day[d] = f.rows.length; fRows.push(...f.rows);
      // What the report held, for Diagnostics: its column names and a few rows as read (no names or phones).
      if (!flights.head.length) flights.head = (fGrid.find((r: string[]) => r.some((x) => /flight/i.test(x))) ?? []).slice(0, 16);
      f.rows.slice(0, 3 - flights.sample.length).forEach((r: { ref: string; reg: string; flightIn: string }) => flights.sample.push((r.ref || "?") + " " + (r.reg || "?") + " " + (r.flightIn || "no flight")));
    }
    flights.rows = fRows.length;
    flights.matched = matchFlights(drops.rows, fRows.map((r: { ref: string; reg: string; flightIn: string; flightOut: string }) => ({ ref: r.ref, reg: r.reg, flight: r.flightIn || r.flightOut })), "flightIn");
  }
  const picks = await readDays(picksSearch, pw, "meet");
  // Cancelled bookings need their own search (the main ones list Completed only).
  const cw = windowFor(Date.now(), Number(cfg.cancelled_days ?? 14));
  const cancelled = cancelledSearch ? readReport(gridFrom(await client.download(fill(cancelledSearch, cw), exportPath)), scope, { allowEmpty: true }) : { rows: [], excludedScope: 0 };

  const f = await finishPlan(company, drops.rows, picks.rows, cancelled.rows, dw, pw, cutoff);
  return { ...f, report: { drops: reportStats(drops.rows, "ret", drops.site), picks: { ...reportStats(picks.rows, "meet", picks.site), form: picks.form }, flights }, excluded_scope: drops.excludedScope + picks.excludedScope + cancelled.excludedScope, requests: client.count };
}

// Shared by every reader: what the app already holds for these bookings, the cars on the sheets read in full,
// and the plan (new / changed / unchanged / review), exactly as the Swift check has always built it.
// deno-lint-ignore no-explicit-any
async function finishPlan(company: Co, dropsRows: any[], picksRows: any[], cancelledList: any[], dw: { from: string; to: string }, pw: { from: string; to: string }, cutoff: string) {
  const refs = Array.from(new Set([...dropsRows, ...picksRows, ...cancelledList].map((r: { ref: string }) => r.ref).filter(Boolean)));
  const existing = new Map<string, unknown>();
  for (let i = 0; i < refs.length; i += 400) {
    const { data, error } = await admin.rpc("import_review_existing", { p_company: company.id, p_refs: refs.slice(i, i + 400) });
    if (error) throw new Error("Couldn't read the current bookings: " + error.message);
    (data as { kind: string; ref: string }[]).forEach((e) => existing.set(e.kind + "|" + e.ref, e));
  }
  const win = { from: dw.from < pw.from ? dw.from : pw.from, to: dw.to > pw.to ? dw.to : pw.to };
  // The cars on the sheets of the days read in full, to spot one the site no longer lists at all.
  // Overstays and early returns came from other days, and cars added by hand were never on the site.
  const onSheets: { kind: string; day: string; ref: string; reg: string; name: string }[] = [];
  for (const [kind, w] of [["drops", dw], ["picks", pw]] as const) {
    const { data, error } = await admin.from("sheets").select("day, bookings!bookings_sheet_id_fkey(id, ref, reg, name, removed_at, overstay, early)")
      .eq("company_id", company.id).eq("kind", kind).gte("day", w.from).lte("day", w.to);
    if (error) throw new Error("Couldn't read the current sheets: " + error.message);
    // deno-lint-ignore no-explicit-any
    const cars = (data ?? []).flatMap((s: any) => (s.bookings ?? []).filter((b: any) => b.ref && !b.removed_at && !b.overstay && !b.early).map((b: any) => ({ ...b, day: s.day })));
    const byHand = new Set<string>();
    // 100 ids a request keeps the address short (a long query string is refused by the gateway).
    for (let i = 0; i < cars.length; i += 100) {
      const { data: a, error: e2 } = await admin.from("activity").select("booking_id").eq("action", "ADDED").in("booking_id", cars.slice(i, i + 100).map((c) => c.id));
      if (e2) throw new Error("Couldn't read the current sheets: " + e2.message);
      (a ?? []).forEach((x: { booking_id: string }) => byHand.add(x.booking_id));
    }
    cars.filter((c) => !byHand.has(c.id)).forEach((c) => onSheets.push({ kind, day: c.day, ref: c.ref, reg: c.reg, name: c.name }));
  }
  const cancelledRows = [
    ...dropsRows.filter((r: { cancelled: boolean }) => r.cancelled).map((row: unknown) => ({ kind: "drops", row })),
    ...picksRows.filter((r: { cancelled: boolean }) => r.cancelled).map((row: unknown) => ({ kind: "picks", row })),
    ...cancelledList.flatMap((row: unknown) => [{ kind: "drops", row }, { kind: "picks", row }]),
  ];
  const p = plan({ drops: dropsRows, picks: picksRows, existing: existing as never, window: win, cutoff, cancelledRows: cancelledRows as never, onSheets });
  return { p, refs, existing: [...existing.values()], hash: await planHash(p) };
}

// ── Airport Parking Bay: the 247 Airport Parking Back Office (provider "back247") ────────────────
// Only for a company whose own settings say provider "back247"; Swift's code above never runs for it.
// Switch it off by setting manual_enabled to false (or deleting the settings row): nothing else changes.
const is247 = (cfg: Record<string, unknown>) => cfg.provider === "back247";

// The Joblist PDF as lines of text with their positions, exactly as public/reader.js reads it (same pdf.js version).
async function pdfLines(buf: Uint8Array): Promise<{ y: number; items: { x: number; w: number; s: string }[] }[][]> {
  // deno-lint-ignore no-explicit-any
  const mod: any = await import("npm:pdfjs-dist@3.11.174/legacy/build/pdf.js");
  const pdfjs = mod.default ?? mod;
  const doc = await pdfjs.getDocument({ data: buf, isEvalSupported: false, disableFontFace: true, useSystemFonts: false }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const content = await (await doc.getPage(p)).getTextContent(), byY: Record<number, { x: number; w: number; s: string }[]> = {};
    // deno-lint-ignore no-explicit-any
    content.items.forEach((it: any) => {
      const s = String(it.str ?? "").trim(); if (!s) return;
      const y = Math.round(it.transform[5]);
      (byY[y] = byY[y] || []).push({ x: it.transform[4], w: it.width || 0, s });
    });
    pages.push(Object.keys(byY).map(Number).sort((a, b) => b - a).map((y) => ({ y, items: byY[y] })));
  }
  await doc.destroy();
  return pages;
}

function client247(company: Co, cfg: Record<string, unknown>, login: { user: string; pass: string }, maxRequests?: number) {
  for (const k of ["drops", "picks"]) if (String((cfg[k] as { path?: string } | undefined)?.path ?? "").includes("{")) throw new Error("The " + k + " Joblist address in the settings can't hold a date; put dates in its fields.");
  return makeClient247({
    base: String(cfg.base ?? ""), hosts: cfg.hosts as string[] | undefined, login_path: cfg.login_path as string | undefined, login_fields: cfg.login_fields as never,
    pages: pagesFor(cfg), post_pages: postPagesFor(cfg), max_requests: maxRequests,
  }, { fetch, ...login });
}

// The Back Office page's layout (never a customer's details), to finish the reader's settings from.
async function survey247(company: Co, cfg: Record<string, unknown>) {
  const client = client247(company, cfg, await loginFor(company), 4);
  await client.login();
  const path = String(cfg.survey_path ?? "main");
  return surveyPage(await client.page(path), path);
}

async function collect247(company: Co, cfg: Record<string, unknown>, range?: { from: string; to: string }) {
  if (!cfg.base) throw new Error("The booking site address isn't set up for " + company.slug + ".");
  const dw = range ?? windowFor(Date.now(), Number(cfg.drops_days ?? 2)), pw = range ?? windowFor(Date.now(), Number(cfg.picks_days ?? 3));
  const cutoff = (company.drops_day_end ?? "06:00").slice(0, 5);
  const eachDay = (w: { from: string; to: string }) => { const out: string[] = []; for (let d = w.from; d <= w.to; d = addDaysKey(d, 1)) out.push(d); return out; };
  const dwx = { from: dw.from, to: addDaysKey(dw.to, 1) }; // returns before the cutoff on the day after belong to the last sheet
  const days = eachDay(dwx).length + eachDay(pw).length;
  const client = client247(company, cfg, await loginFor(company), Math.max(24, days + 6));
  await client.login();
  const fmt = String(cfg.date_format ?? "dd/mm/yyyy");
  // deno-lint-ignore no-explicit-any
  async function readDays(kind: "drops" | "picks", w: { from: string; to: string }, keep?: (r: any, day: string) => boolean) {
    const spec = cfg[kind] as { path: string; method?: string; fields?: Record<string, string>; format?: string };
    // deno-lint-ignore no-explicit-any
    const rows: any[] = []; const site: Record<string, number> = {};
    for (const d of eachDay(w)) {
      const got = await client.day(spec, d, fmt);
      let parsed: { rows: unknown[]; kind: string } = { rows: [], kind: "" };
      if (got.html) parsed = parseJoblistHtml(got.html);
      else {
        let k = "";
        for (const lines of await pdfLines(got.pdf!)) {
          // A day with no bookings prints the headings only; a page with no headings at all is not a Joblist.
          const r = parseJoblistLines(lines, k); k = r.kind || k; parsed.rows.push(...r.rows);
        }
        parsed.kind = k;
      }
      const ok = checkDay(parsed.rows as never, kind, d, parsed.kind);
      site[d] = ok.length;
      rows.push(...(keep ? ok.filter((x: never) => keep(x, d)) : ok));
    }
    if (!rows.length) throw new Error("The Joblist has no bookings for these dates. An empty result isn't accepted without a reason; nothing was imported.");
    return { rows, site };
  }
  const drops = await readDays("drops", dwx, (r, d) => d !== dwx.to || (!!r.ret && !!r.ret.time && r.ret.time <= cutoff));
  const picks = await readDays("picks", pw);
  const f = await finishPlan(company, drops.rows, picks.rows, [], dw, pw, cutoff);
  // The Joblist carries the return flight itself, so there is no separate flights report.
  const flights = { rows: drops.rows.length, matched: drops.rows.filter((r: { flightIn?: string }) => r.flightIn).length, cars: drops.rows.length, by_day: {}, head: [], sample: [] };
  return { ...f, report: { drops: reportStats(drops.rows, "ret", {}), picks: reportStats(picks.rows, "meet", {}), flights }, excluded_scope: 0, requests: client.count };
}

async function record(companyId: string, ok: boolean, error: string, summary: unknown) {
  await admin.rpc("auto_import_record", { p_company: companyId, p_ok: ok, p_error: error, p_summary: summary ?? null });
}

// The office is told (owners, managers, office) through send-alerts, which checks the service-role key itself.
async function notifyOffice(companyId: string, slot: string, text: string) {
  try {
    await fetch(SB_URL + "/functions/v1/send-alerts", {
      method: "POST",
      headers: { "Content-Type": "application/json", authorization: "Bearer " + Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")! },
      body: JSON.stringify({ type: "import_held", company_id: companyId, slot, text }),
    });
  } catch { /* the page still shows the outcome */ }
}

// One company's scheduled run: check like the button does, import only if clean (scheduleDecision), as the person who
// switched the schedule on. Each saved time is attempted once; the outcome is kept for the page.
async function scheduledFor(co: Co & { suspended_at?: string | null }) {
  if (co.suspended_at) return { company: co.slug, skipped: "not for this company" };
  const { data: row } = await admin.rpc("auto_import_row", { p_company: co.id });
  const cfg = ((row ?? {}) as { config?: Record<string, unknown> }).config ?? {};
  // Airport Parking Bay only ever runs its own reader (back247), never Swift's.
  if (co.slug === "airport-parking-bay" && !is247(cfg)) return { company: co.slug, skipped: "not for this company" };
  if (!cfg.base || cfg.manual_enabled !== true) return { company: co.slug, skipped: "not set up" };
  if (is247(cfg) && !ready247(cfg)) return { company: co.slug, skipped: "reader not finished" };
  const slot = dueSlot(Date.now(), cleanTimes(cfg.schedule_times as string[]), String(cfg.last_slot ?? ""));
  if (!slot) return { company: co.slug, skipped: "no time due" };
  const by = String(cfg.scheduled_by ?? "");
  const at = slot.slice(11);
  const mark = (r: Record<string, unknown>) => admin.rpc("swift_schedule_mark", { p_company: co.id, p_slot: slot, p_result: r });
  const token = await admin.rpc("swift_lock", { p_company: co.id, p_seconds: 300 });
  if (token.error) return { company: co.slug, skipped: "busy" }; // not marked: tried again on the next tick, inside the grace time
  let block = 0;
  try {
    if (!by) throw new Error("No one is recorded as having switched the schedule on.");
    const c = is247(cfg) ? await collect247(co as Co, cfg) : await collect(co as Co, cfg);
    const { data: known } = await admin.rpc("swift_reviews_known", { p_company: co.id });
    const d = scheduleDecision(c.p, new Set((known ?? []) as string[]), Number(cfg.schedule_max_changes ?? 200));
    if (!d.go) {
      await mark({ outcome: "held", why: d.why, counts: c.p.counts });
      await notifyOffice(co.id, slot, "The " + at + " booking import was not run: " + d.why + ". Open Booking import to check.");
      return { company: co.slug, slot, held: d.why };
    }
    if (c.p.reviews.length) await admin.rpc("swift_review_upsert", { p_company: co.id, p_items: c.p.reviews });
    let days: unknown[] = [];
    if (c.p.batches.length) {
      const res = await admin.rpc("swift_apply_checked", { p_company: co.id, p_batches: c.p.batches, p_refs: c.refs, p_existing: c.existing, p_source: { auto: true, scheduled: true, provider: is247(cfg) ? "back247" : "swift", changes: c.p.items.filter(i => i.status === "new" || i.status === "changed") }, p_user: by });
      if (res.error) throw new Error("Nothing was imported (" + res.error.message + ").");
      days = res.data as unknown[];
    }
    const summary = { at: new Date().toISOString(), days, selected: c.p.batches.reduce((n, b) => n + b.rows.length, 0), counts: c.p.counts, reviews: c.p.reviews.length };
    await admin.rpc("auto_import_record", { p_company: co.id, p_ok: true, p_error: "", p_summary: summary });
    await mark({ outcome: "imported", counts: c.p.counts });
    return { company: co.slug, slot, imported: c.p.counts };
  } catch (e) {
    const err = e as Error & { code?: string };
    if (err.code === "login_failed") block = 60;
    await admin.rpc("auto_import_record", { p_company: co.id, p_ok: false, p_error: err.message, p_summary: null });
    await mark({ outcome: "failed", why: err.message });
    await notifyOffice(co.id, slot, "The " + at + " booking import did not run: " + err.message);
    return { company: co.slug, slot, failed: err.message };
  } finally {
    await admin.rpc("swift_unlock", { p_company: co.id, p_token: token.data, p_block_minutes: block });
  }
}

async function timerRun(req: Request): Promise<Response> {
  const { data: ok } = await admin.rpc("timer_secret_ok", { p_secret: req.headers.get("x-timer") ?? "" });
  if (ok !== true) return reply(403, { error: "Not the timer." });
  const { data: due } = await admin.rpc("auto_import_due");
  const out = [];
  for (const co of (due ?? []) as (Co & { suspended_at?: string | null })[]) out.push(await scheduledFor(co));
  return reply(200, { ok: true, companies: out });
}

async function handle(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply(405, { error: "POST only." });
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* empty body */ }
  const action = String(body.action ?? "preview");

  try {
    if (action === "timer") return await timerRun(req); // does nothing for a company whose schedule is off or has no times
    if (action !== "preview" && action !== "apply" && action !== "survey") return reply(400, { error: "Unknown action." });

    const auth = req.headers.get("authorization") ?? "";
    if (!auth) return reply(401, { error: "Sign in first." });
    const asUser = createClient(SB_URL, ANON, { global: { headers: { authorization: auth } }, auth: { persistSession: false } });
    const { data: meRows } = await asUser.rpc("me");
    const me = Array.isArray(meRows) ? meRows[0] : meRows;
    if (!me || !me.company_id) return reply(401, { error: "Sign in first." });
    const { data: canImport } = await asUser.rpc("can", { p_action: "import" });
    if (canImport !== true) return reply(403, { error: "You don't have permission to import." });
    const { data: co } = await admin.from("companies").select("id, slug, drops_day_end, suspended_at").eq("id", me.company_id).single();
    if (!co || co.suspended_at) return reply(403, { error: "Not available." });
    const { data: row } = await admin.rpc("auto_import_row", { p_company: co.id });
    const cfg = ((row ?? {}) as { config?: Record<string, unknown> }).config ?? {};
    // Company isolation: only the company whose own settings carry the Swift connection, never Airport Parking Bay.
    if ((co.slug === "airport-parking-bay" && !is247(cfg)) || !cfg.base || cfg.manual_enabled !== true) return reply(400, { error: "Automatic bookings aren't set up for this company." });
    if (action === "survey" && !is247(cfg)) return reply(400, { error: "Unknown action." });

    // Optional dates typed on the page: the same range is read again when applying, so the plan hash still has to match.
    let range: { from: string; to: string } | undefined;
    if (body.from || body.to) { try { range = rangeFor(Date.now(), String(body.from ?? ""), String(body.to ?? "")); } catch (e) { return reply(200, { ok: false, error: (e as Error).message }); } }

    const token = await admin.rpc("swift_lock", { p_company: co.id, p_seconds: 300 });
    if (token.error) return reply(200, { ok: false, error: token.error.message });
    let block = 0;
    try {
      // 247 Back Office before its Joblist pages are named: record the page layout (no customers) instead of a check.
      if (is247(cfg) && (action === "survey" || !ready247(cfg))) {
        const survey = await survey247(co as Co, cfg);
        await admin.rpc("auto_import_record", { p_company: co.id, p_ok: false, p_error: "Reader not finished: the Back Office layout was recorded.", p_summary: { survey } });
        return reply(200, { ok: false, error: "Signed in to the booking site. The reader isn't finished yet: its page layout was recorded (no customer details). Send the Site layout below to Claude.", survey });
      }
      const c = is247(cfg) ? await collect247(co as Co, cfg, range) : await collect(co as Co, cfg, range);
      if (action === "preview") return reply(200, { ok: true, preview: { ...previewView(c.p, c.hash), report: c.report, excluded_scope: c.excluded_scope } });

      if (String(body.expect_hash ?? "") !== c.hash) return reply(200, { ok: false, error: "The bookings changed since the preview. Check them again before importing." });
      if (c.p.counts.invalid > 0) return reply(200, { ok: false, error: "Some records are invalid or ambiguous. Nothing was imported." });
      if (c.p.reviews.length) {
        const r = await admin.rpc("swift_review_upsert", { p_company: co.id, p_items: c.p.reviews });
        if (r.error) throw new Error("Couldn't save the review list: " + r.error.message);
      }
      let days: unknown[] = [];
      const batches = selectedBatches(c.p, body.selected);
      if (batches.length) {
        const res = await admin.rpc("swift_apply_checked", { p_company: co.id, p_batches: batches, p_refs: c.refs, p_existing: c.existing, p_source: { auto: true, manual: true, provider: is247(cfg) ? "back247" : "swift", changes: c.p.items.filter(i => (i.status === "new" || i.status === "changed") && (body.selected === undefined || (body.selected as string[]).includes(i.kind + "|" + i.ref))) }, p_user: me.user_id });
        if (res.error) throw new Error("Nothing was imported (" + res.error.message + ").");
        days = res.data as unknown[];
      }
      const summary = { at: new Date().toISOString(), days, selected: batches.reduce((n, b) => n + b.rows.length, 0), counts: c.p.counts, reviews: c.p.reviews.length };
      await admin.rpc("auto_import_record", { p_company: co.id, p_ok: true, p_error: "", p_summary: summary });
      return reply(200, { ok: true, summary });
    } catch (e) {
      const err = e as Error & { code?: string };
      if (err.code === "login_failed") block = 60;
      await admin.rpc("auto_import_record", { p_company: co.id, p_ok: false, p_error: err.message, p_summary: null });
      return reply(200, { ok: false, error: err.message });
    } finally {
      await admin.rpc("swift_unlock", { p_company: co.id, p_token: token.data, p_block_minutes: block });
    }
  } catch (err) {
    return reply(500, { error: (err as Error).message || String(err) });
  }
}

// A run reads about twenty pages from the booking site, which can take longer than the gateway waits for a first
// answer (then the app only sees "couldn't reach"). So the answer starts at once, a blank is sent every few seconds
// while the work goes on, and the JSON follows (leading blanks are valid JSON). Errors come back inside the body.
Deno.serve((req) => {
  if (req.method !== "POST") return handle(req);
  const enc = new TextEncoder(), t0 = Date.now();
  let beat: number | undefined;
  const stream = new ReadableStream({
    start(ctl) {
      beat = setInterval(() => { try { ctl.enqueue(enc.encode(" ")); } catch { /* closed */ } }, 5000);
      handle(req).then(async (r) => {
        const text = await r.text();
        let out = text;
        try { const j = JSON.parse(text); if (j && typeof j === "object" && !Array.isArray(j)) { if (r.status >= 400 && !j.error) j.error = "Failed (" + r.status + ")."; if (j.error && j.ok === undefined) j.ok = false; j.ms = Date.now() - t0; out = JSON.stringify(j); } } catch { /* leave as is */ }
        clearInterval(beat); ctl.enqueue(enc.encode(out)); ctl.close();
      }).catch((e) => {
        clearInterval(beat); ctl.enqueue(enc.encode(JSON.stringify({ ok: false, error: (e as Error).message || String(e) }))); ctl.close();
      });
    },
    cancel() { clearInterval(beat); },
  });
  return new Response(stream, { status: 200, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });
});
