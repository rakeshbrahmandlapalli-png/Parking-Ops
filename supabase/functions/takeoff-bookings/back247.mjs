// Pure logic for Airport Parking Bay's automatic booking import (the "247 Airport Parking"
// Back Office, Luton 247 Meet & Greet). No Deno, no Supabase: checks/back247-sync.mjs runs it
// against a pretend site. Swift (TakeOff) never comes here and this never touches Swift.
//
// It only does what the office does by hand: sign in (one POST, never retried), then read
// the Back Office pages approved in the company's settings (GET, or the search form's own
// POST for a listed page). Every address is checked: https, the approved host, a page named
// in the settings, nothing that could change a booking, at most a fixed number of requests.
//
// The bookings come from the Back Office "Joblist" for one day at a time, the same PDF the
// office uploads by hand today, read with the SAME column rules as public/reader.js (ported
// below, kept line-for-line; checks/back247-sync.mjs proves the two agree). A page laid out
// as an HTML table can be read instead ("format": "html").
//
// Until the settings name the Joblist pages, a check only records the Back Office page's
// layout (forms, field names, buttons, table headings and a row count, never a customer's
// details), so the reader can be finished from it.
import { parseDateTime } from "./reader.mjs";
import { parseHtmlTable } from "./swift.mjs";

export const DEFAULT_HOSTS_247 = ["www.luton247airportparking.co.uk"];
export const MAX_REQUESTS_247 = 24;
export const MAX_BYTES_247 = 8 * 1024 * 1024;

// Pages that change things on the site. Never allowed, whatever the settings say.
const FORBIDDEN_247 = /(edit|delete|cancel|update|save|insert|add|upload|import|refund|payment|logout|password|remove|status|user|create|send|email|sms|amend|change|approve|assign|mark|set_)/i;

export function siteDate247(key, fmt) { // "2026-12-15" -> "15/12/2026" (the Back Office date boxes)
  const [y, m, d] = String(key).split("-");
  const f = String(fmt || "dd/mm/yyyy");
  return f.replace("yyyy", y).replace("mm", m).replace("dd", d);
}

// ── the guarded client ──────────────────────────────────────────────────────
// cfg: { base, hosts?, login_path, login_fields, pages: ["main", "booking/print_joblist", ...], post_pages: [...], max_requests? }
// io:  { fetch, sleep?, user, pass }
const pathOf = (u) => u.pathname.replace(/\/+$/, "") || "/";

export function assertAllowed247(urlStr, base, hosts, pages, method) {
  let u, b;
  try { u = new URL(urlStr, base); b = new URL(base); } catch { throw new Error("Booking site address isn't valid."); }
  if (b.protocol !== "https:") throw new Error("The booking site must be an https address.");
  if (!hosts.includes(b.hostname)) throw new Error("Booking site host isn't on the approved list.");
  if (u.protocol !== "https:" || u.hostname !== b.hostname || u.port !== b.port) throw new Error("Blocked a request to another address: " + u.origin);
  if (u.username || u.password) throw new Error("Blocked an address with a login in it.");
  const p = pathOf(u);
  if (!pages.includes(p)) throw new Error("Blocked a page that isn't one of the approved pages: " + p);
  if (FORBIDDEN_247.test(p.replace(/submit_login$/, ""))) throw new Error("Blocked a page that could change bookings: " + p);
  if (method !== "GET" && method !== "POST") throw new Error("Blocked a " + method + " request.");
  return u;
}

const asPath = (p, base) => pathOf(new URL(p, base));

export function makeClient247(cfg, io) {
  const hosts = cfg.hosts && cfg.hosts.length ? cfg.hosts : DEFAULT_HOSTS_247;
  const loginPath = asPath(cfg.login_path || "login/submit_login", cfg.base);
  const pages = Array.from(new Set([loginPath, ...(cfg.pages || []).map((p) => asPath(p, cfg.base))]));
  const postPages = (cfg.post_pages || []).map((p) => asPath(p, cfg.base));
  const maxReq = cfg.max_requests || MAX_REQUESTS_247;
  const jar = {}; let count = 0, loginPosted = false;
  const sleep = io.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const cookieHeader = () => Object.entries(jar).map(([k, v]) => k + "=" + v).join("; ");
  const store = (res) => {
    const raw = (res.headers.getSetCookie ? res.headers.getSetCookie() : []) || [];
    raw.forEach((c) => { const m = c.match(/^([^=]+)=([^;]*)/); if (m) jar[m[1]] = m[2]; });
  };
  const toLogin = (loc) => /\/login(\/|$|\?)/i.test(loc) && !/submit_login/i.test(loc);
  async function send(urlStr, method, body, follow = true) {
    let url = urlStr, m = method, b = body;
    for (let hop = 0; hop <= 3; hop++) {
      const u = assertAllowed247(url, cfg.base, hosts, hop ? pages.concat(asPath("login", cfg.base)) : pages, m);
      if (hop && pathOf(u) === asPath("login", cfg.base)) {
        const e = new Error("The booking site asked for a sign-in again (session expired). Nothing was imported."); e.code = "session_expired"; throw e;
      }
      if (m === "POST") {
        if (pathOf(u) === loginPath) { if (loginPosted) throw new Error("Blocked a second sign-in attempt."); loginPosted = true; }
        else if (!postPages.includes(pathOf(u))) throw new Error("Blocked a form submission to " + pathOf(u) + ".");
      }
      if (++count > maxReq) throw new Error("Stopped: too many requests in one run.");
      if (count > 1) await sleep(400);
      const headers = { cookie: cookieHeader(), accept: "*/*" };
      if (m === "POST") headers["content-type"] = "application/x-www-form-urlencoded";
      const req = { method: m, headers, body: m === "POST" ? b : undefined, redirect: "manual" };
      let res;
      try { res = await io.fetch(u.toString(), req); }
      catch (err) {
        if (m === "POST" && pathOf(u) === loginPath) throw err; // the sign-in is never sent twice
        await sleep(1500);
        try { res = await io.fetch(u.toString(), req); }
        catch { throw new Error("The booking site dropped the connection (" + pathOf(u) + "). Nothing was imported. Try again in a minute."); }
      }
      store(res);
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location") || "";
        if (!follow) return { res, url: u, redirect: loc };
        if (!loc) throw new Error("Booking site redirected without a destination.");
        if (toLogin(new URL(loc, u).pathname)) { const e = new Error("The booking site asked for a sign-in again (session expired). Nothing was imported."); e.code = "session_expired"; throw e; }
        url = new URL(loc, u).toString(); m = "GET"; b = undefined; continue;
      }
      return { res, url: u };
    }
    throw new Error("Too many redirects from the booking site.");
  }
  const loginForm = (t) => /name=["']?txtpassword|type=["']?password/i.test(t);
  async function text(s) {
    const t = await s.res.text();
    if (loginForm(t)) { const e = new Error("The booking site asked for a sign-in again (session expired). Nothing was imported."); e.code = "session_expired"; throw e; }
    if (!s.res.ok || t.length > MAX_BYTES_247) throw new Error("A Back Office page didn't load properly (" + s.res.status + "). Nothing was imported.");
    return t;
  }
  function req(spec, day, fmt) {
    const fill = (v) => String(v).replace(/\{DATE\}|\{FROM\}|\{TO\}/g, siteDate247(day, fmt)).replace(/\{ISO\}/g, day);
    const url = new URL(fill(spec.path), cfg.base).toString();
    if (String(spec.method || "GET").toUpperCase() === "POST") {
      const body = new URLSearchParams(); Object.entries(spec.fields || {}).forEach(([k, v]) => body.set(k, fill(v)));
      return [url, "POST", body.toString()];
    }
    const u = new URL(url); Object.entries(spec.fields || {}).forEach(([k, v]) => u.searchParams.set(k, fill(v)));
    return [u.toString(), "GET", undefined];
  }
  return {
    get count() { return count; },
    async login() {
      if (!io.user || !io.pass) throw new Error("No booking login saved. An owner saves it in Settings → Booking website.");
      const f = cfg.login_fields || {};
      const body = new URLSearchParams();
      body.set(f.login || "txtusername", io.user); body.set(f.password || "txtpassword", io.pass);
      Object.entries(f.extra || {}).forEach(([k, v]) => body.set(k, String(v)));
      const { res, redirect } = await send(new URL(cfg.login_path || "login/submit_login", cfg.base).toString(), "POST", body.toString(), false);
      const t = redirect ? "" : await res.text();
      const failed = res.status >= 400 || (redirect ? toLogin(new URL(redirect, cfg.base).pathname) : loginForm(t)) || (!redirect && /invalid|incorrect|wrong/i.test(t));
      if (failed) { const e = new Error("Booking site sign-in failed. Check the saved login; no further attempts are made."); e.code = "login_failed"; throw e; }
    },
    async page(path) { return text(await send(new URL(path, cfg.base).toString(), "GET")); },
    // One day of a report: { path, method?, fields?, format: "pdf" | "html" }. PDF comes back as bytes.
    async day(spec, day, fmt) {
      const [url, method, body] = req(spec, day, fmt);
      const s = await send(url, method, body);
      if ((spec.format || "pdf") === "html") return { html: await text(s) };
      if (!s.res.ok) throw new Error("The Joblist download failed (" + s.res.status + "). Nothing was imported.");
      const buf = new Uint8Array(await s.res.arrayBuffer());
      const declared = Number(s.res.headers.get("content-length"));
      if (declared && declared !== buf.length) throw new Error("The Joblist download was cut short. Nothing was imported.");
      if (buf.length > MAX_BYTES_247) throw new Error("The Joblist download is far bigger than expected. Nothing was imported.");
      const head = new TextDecoder().decode(buf.slice(0, 1024));
      if (!head.startsWith("%PDF")) {
        if (loginForm(head)) { const e = new Error("The booking site asked for a sign-in again (session expired). Nothing was imported."); e.code = "session_expired"; throw e; }
        throw new Error("The booking site sent " + (/<html|<!doctype/i.test(head) ? "a web page" : "something else") + " instead of the Joblist PDF for " + day + ". Nothing was imported.");
      }
      return { pdf: buf };
    },
  };
}

// ── the page layout, for finishing the reader (never a customer's details) ─────
// Forms (address, method, field names and types; the choices of a drop-down list), buttons and
// links that print, export or search, script files, table headings and how many rows a table has.
export function surveyPage(html, url) {
  const h = String(html || "");
  const attr = (s, n) => { const m = s.match(new RegExp("\\b" + n + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i")); return m ? (m[1] ?? m[2] ?? m[3] ?? "") : ""; };
  const clean = (s) => String(s).replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
  // Nothing that could be a customer's: no emails, phone numbers, plates or long numbers.
  const safe = (s) => String(s).replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[email]").replace(/\+?\d[\d\s]{8,}\d/g, "[number]").replace(/\b[A-Z]{2}\d{2}\s?[A-Z]{3}\b/g, "[reg]").slice(0, 300);
  const title = clean((h.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "");
  const forms = [...h.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)].slice(0, 8).map((f) => ({
    id: attr(f[1], "id"), action: safe(attr(f[1], "action")), method: (attr(f[1], "method") || "get").toLowerCase(), target: attr(f[1], "target"),
    fields: [...f[2].matchAll(/<(input|select|textarea|button)\b([^>]*)>([\s\S]*?(?=<\/select>)|)/gi)].slice(0, 60).map((x) => {
      const tag = x[1].toLowerCase(), o = { tag, name: attr(x[2], "name"), type: attr(x[2], "type"), id: attr(x[2], "id") };
      if (tag === "select") o.options = [...x[3].matchAll(/<option\b([^>]*)>([^<]*)/gi)].slice(0, 40).map((op) => safe(attr(op[1], "value")) + "=" + safe(clean(op[2])) + (/\bselected\b/i.test(op[1]) ? " *" : ""));
      if (tag === "button" || /^(submit|button)$/i.test(o.type)) { o.value = safe(attr(x[2], "value")); o.formaction = safe(attr(x[2], "formaction")); o.onclick = safe(attr(x[2], "onclick")); }
      if (/^(radio|checkbox)$/i.test(o.type)) o.value = safe(attr(x[2], "value"));
      return o;
    }).filter((o) => o.name || o.tag === "button"),
  }));
  const KEY = /print|job|docket|csv|export|excel|pdf|report|search|filter|ajax|json|list|datatable/i;
  const actions = [];
  for (const m of h.matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
    const a = m[2], label = clean(m[3]).slice(0, 60);
    const targets = ["href", "onclick", "data-url", "data-href", "formaction", "data-action"].map((n) => [n, attr(a, n)]).filter(([, v]) => v && v !== "#" && !/^javascript:void/i.test(v));
    if (!targets.length && !KEY.test(label)) continue;
    if (!KEY.test(label + " " + targets.map((t) => t[1]).join(" "))) continue;
    actions.push({ label: safe(label), id: attr(a, "id"), ...Object.fromEntries(targets.map(([n, v]) => [n, safe(v)])) });
    if (actions.length >= 40) break;
  }
  const scripts = [...h.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)/gi)].map((m) => safe(m[1])).slice(0, 30);
  // Addresses and request settings written in the page's own scripts (DataTables "ajax", window.open, $.post…).
  const code = [];
  for (const s of h.matchAll(/<script\b(?![^>]*\bsrc)[^>]*>([\s\S]*?)<\/script>/gi)) {
    for (const line of s[1].split(/\n/)) {
      if (!/(url\s*[:=]|ajax|window\.open|location\.href|\$\.(post|get)|fetch\(|\.submit\(|joblist|docket|print|serverSide|action\s*=)/i.test(line)) continue;
      code.push(safe(line.trim()).slice(0, 240)); if (code.length >= 40) break;
    }
    if (code.length >= 40) break;
  }
  const tables = [...h.matchAll(/<table\b([^>]*)>([\s\S]*?)<\/table>/gi)].slice(0, 6).map((t) => ({
    id: attr(t[1], "id"), cls: attr(t[1], "class").slice(0, 80),
    head: [...t[2].matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((x) => safe(clean(x[1]))).slice(0, 30),
    rows: ((t[2].match(/<tbody[\s\S]*?<\/tbody>/i) || [""])[0].match(/<tr\b/gi) || []).length,
  }));
  return { url: safe(url || ""), title: safe(title), forms, actions, scripts, code, tables };
}

// ── reading the Joblist ───────────────────────────────────────────────────────
// Ported from public/reader.js (parseJoblistLines and joinCell), kept line-for-line.
const JOB_COLS = [
  ["ref", /^id$/i], ["name", /customer|client/i], ["phone", /mobile|telephone|phone/i],
  ["meet", /departure date|drop.?off/i], ["ret", /return date|collection/i],
  ["reg", /vehicle reg|car ?reg|^reg/i], ["make", /make ?(&|and)? ?model|^make$/i],
  ["colour", /colou?r/i], ["flight", /^flight$/i], ["landing", /landing/i],
  ["pt", /^pt$/i], ["location", /^location$/i], ["note", /^notes?$/i]
];
function joinCell(parts) {
  let text = "";
  parts.forEach(function (p, i) {
    if (!i) { text = p.s; return; }
    const prev = parts[i - 1].s;
    const split = prev.length >= 5 && /[a-z]$/.test(prev) && /^[a-z]{1,3}$/.test(p.s);
    text += (split ? "" : " ") + p.s;
  });
  return text.replace(/\s+/g, " ").trim();
}
// Turns the cells of one booking into the row the import uses (same as the browser reader).
function jobRow(v) {
  const ref = v("ref").replace(/^[★*\s]+/, "").replace(/-\s+/g, "-").trim();
  const name = v("name"), reg = v("reg").toUpperCase().replace(/\s+/g, " ").trim();
  if (!ref && !name && !reg) return null;
  const make = [v("make"), v("colour")].filter(function (s) { return s && s !== "."; }).join(" ").trim();
  let flight = v("flight").toUpperCase().replace(/\s+/g, "");
  if (/^(TBC|NOTPROVIDED|N\/A|-)?$/i.test(flight)) flight = "";
  const note = [v("location"), v("note")].filter(Boolean).join(" · ").replace(/^\.$|^·\s*/, "").trim();
  return { ref: ref, name: name, phone: v("phone"), make: make, reg: reg, flightIn: flight, flightOut: "", note: note, meet: parseDateTime(v("meet")), ret: parseDateTime(v("ret")) };
}
// lines: [{ y, items: [{ x, w, s }] }], highest y first (one page of the PDF).
export function parseJoblistLines(lines, kindHint) {
  let headIdx = -1, cols = null, kind = kindHint || "";
  for (let i = 0; i < lines.length && headIdx < 0; i++) {
    const found = [];
    lines[i].items.forEach(function (it) {
      for (let k = 0; k < JOB_COLS.length; k++) {
        if (JOB_COLS[k][1].test(it.s) && !found.some(function (f) { return f.key === JOB_COLS[k][0]; })) {
          found.push({ key: JOB_COLS[k][0], x: it.x }); return;
        }
      }
    });
    if (found.some(function (f) { return f.key === "ref"; }) && found.length >= 5) { headIdx = i; cols = found; }
    else if (/joblist/i.test(lines[i].items.map(function (t) { return t.s; }).join(" "))) {
      const t = lines[i].items.map(function (x) { return x.s; }).join(" ");
      if (/picks/i.test(t)) kind = "picks"; else if (/drops/i.test(t)) kind = "drops";
    }
  }
  if (headIdx < 0) throw new Error("Couldn't find the column headings (ID, Customer, Mobile No…) in that PDF. Is it a Joblist export?");
  cols.sort(function (a, b) { return a.x - b.x; });
  cols.forEach(function (c, i) { c.end = i + 1 < cols.length ? cols[i + 1].x : 1e6; });
  const colOf = function (x) {
    for (let i = cols.length - 1; i >= 0; i--) if (x >= cols[i].x - 6) return cols[i];
    return cols[0];
  };
  const body = lines.slice(headIdx + 1).filter(function (l) { return l.items.length; });
  const gaps = [];
  for (let g = 1; g < body.length; g++) gaps.push(body[g - 1].y - body[g].y);
  gaps.sort(function (a, b) { return a - b; });
  const pitch = gaps.length ? gaps[Math.floor(gaps.length * 0.9)] : 15;
  const split = Math.max(7, pitch * 0.6);
  const groups = []; let cur = [];
  body.forEach(function (l, i) {
    if (i && body[i - 1].y - l.y > split) { if (cur.length) groups.push(cur); cur = []; }
    cur.push(l);
  });
  if (cur.length) groups.push(cur);
  const out = [];
  groups.forEach(function (grp) {
    const cells = {};
    grp.forEach(function (line) {
      line.items.slice().sort(function (a, b) { return a.x - b.x; }).forEach(function (it) {
        const c = colOf(it.x);
        (cells[c.key] = cells[c.key] || []).push({ s: it.s, ran: false });
      });
    });
    const r = jobRow(function (k) { return cells[k] ? joinCell(cells[k]) : ""; });
    if (r) out.push(r);
  });
  return { rows: out, kind: kind, columns: cols.map(function (c) { return c.key; }) };
}

// The same booking list laid out as an HTML table (the Back Office list page), read with the Joblist's column names.
export function parseJoblistHtml(html) {
  const grid = parseHtmlTable(html);
  let hr = -1, cols = null;
  for (let r = 0; r < Math.min(grid.length, 10) && hr < 0; r++) {
    const found = {};
    grid[r].forEach(function (cell, c) { for (const [k, re] of JOB_COLS) if (!(k in found) && re.test(String(cell).trim())) { found[k] = c; break; } });
    if ("ref" in found && Object.keys(found).length >= 5) { hr = r; cols = found; }
  }
  if (hr < 0) throw new Error("Couldn't find the column headings (ID, Customer, Mobile No…) on the Back Office page.");
  const out = [];
  grid.slice(hr + 1).forEach(function (row) {
    const r = jobRow(function (k) { return k in cols ? String(row[cols[k]] || "").replace(/\s+/g, " ").trim() : ""; });
    if (r) out.push(r);
  });
  return { rows: out, kind: "", columns: Object.keys(cols) };
}

// One day's rows, checked: the right report, dates inside the day searched, times that vary.
export function checkDay(rows, kind, day, gotKind) {
  if (gotKind && gotKind !== kind) throw new Error("The booking site sent a " + gotKind.toUpperCase() + " Joblist when " + kind.toUpperCase() + " was asked for (" + day + "). Nothing was imported.");
  const field = kind === "drops" ? "ret" : "meet";
  const off = rows.filter((r) => r[field] && r[field].key && r[field].key !== day);
  if (off.length) throw new Error("The " + kind.toUpperCase() + " Joblist for " + day + " holds " + off.length + " booking(s) for other dates, so the site may not have used the date asked for. Nothing was imported.");
  const times = new Set(rows.filter((r) => r[field]).map((r) => r[field].time || "none"));
  if (rows.length >= 5 && times.size === 1) throw new Error("Every car on the " + kind.toUpperCase() + " Joblist for " + day + " has the same time, so the times couldn't be checked. Nothing was imported.");
  if (rows.length > 1000) throw new Error("More than 1000 bookings in one day; something is wrong with the report. Nothing was imported.");
  return rows.map((r) => ({ ...r, cancelled: false, status: "" }));
}

// The pages a run may open, from the settings (and nothing else).
export function pagesFor(cfg) {
  const list = [cfg.survey_path || "main"];
  ["drops", "picks"].forEach((k) => { if (cfg[k] && cfg[k].path) list.push(String(cfg[k].path).split("?")[0]); });
  return list;
}
export function postPagesFor(cfg) {
  return ["drops", "picks"].filter((k) => cfg[k] && String(cfg[k].method || "GET").toUpperCase() === "POST").map((k) => String(cfg[k].path).split("?")[0]);
}
export function ready247(cfg) { return !!(cfg && cfg.drops && cfg.drops.path && cfg.picks && cfg.picks.path); }
