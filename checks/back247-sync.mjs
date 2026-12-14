// Airport Parking Bay's automatic import (247 Airport Parking Back Office): guarded client,
// sign-in, page layout survey, Joblist reading (PDF and HTML) and day checks, with a pretend
// site and made-up bookings. No real site, no real data.
//   node checks/back247-sync.mjs
// With pdfjs-dist 3.11.174 installed (PDFJS_DIR=<folder holding node_modules/pdfjs-dist>), the
// fixture PDFs are also read through BOTH public/reader.js and back247.mjs and compared.
import fs from "fs";
import vm from "vm";
import { createRequire } from "module";
import { makeClient247, assertAllowed247, surveyPage, parseJoblistLines, parseJoblistHtml, checkDay, pagesFor, postPagesFor, ready247, siteDate247 } from "../supabase/functions/takeoff-bookings/back247.mjs";
import { plan, readReport } from "../supabase/functions/takeoff-bookings/swift.mjs";

let fails = 0;
const ok = (n, c, d) => { console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  -> " + JSON.stringify(d))); if (!c) fails++; };
const throws = async (f) => { try { await f(); return ""; } catch (e) { return e.message + (e.code ? " [" + e.code + "]" : ""); } };

const BASE = "https://www.luton247airportparking.co.uk/";
const H = ["www.luton247airportparking.co.uk"];
const CFG = {
  provider: "back247", base: BASE, manual_enabled: true, login_path: "login/submit_login", survey_path: "main",
  drops: { method: "POST", path: "booking/print_joblist", fields: { date_type: "return", from: "{DATE}", to: "{DATE}" }, format: "pdf" },
  picks: { path: "booking/print_joblist_picks", fields: { from: "{DATE}", to: "{DATE}" }, format: "html" },
};

// ── settings ──
ok("dates as the Back Office boxes want them", siteDate247("2026-12-15") === "15/12/2026" && siteDate247("2026-12-15", "yyyy-mm-dd") === "2026-12-15");
ok("pages come only from the settings", JSON.stringify(pagesFor(CFG)) === JSON.stringify(["main", "booking/print_joblist", "booking/print_joblist_picks"]) && JSON.stringify(postPagesFor(CFG)) === JSON.stringify(["booking/print_joblist"]));
ok("the reader is only ready once both Joblist pages are named", ready247(CFG) && !ready247({ ...CFG, picks: undefined }) && !ready247({ provider: "back247", base: BASE }));

// ── address guard ──
const P = ["/login/submit_login", "/main", "/booking/print_joblist"];
const A = (u, m = "GET", pages = P) => throws(() => assertAllowed247(u, BASE, H, pages, m));
ok("an approved page passes", (await A(BASE + "booking/print_joblist?from=15/12/2026")) === "");
ok("another host is blocked", /another address/.test(await A("https://evil.test/main")));
ok("http is blocked", /another address/.test(await A("http://www.luton247airportparking.co.uk/main")));
ok("a page not in the settings is blocked", /approved pages/.test(await A(BASE + "booking/view/1")));
ok("pages that could change a booking are blocked even if listed", (await Promise.all(["booking/edit", "booking/delete", "booking/add_booking", "booking/upload_csv", "booking/cancel", "login/logout", "booking/update_status"].map((p) => A(BASE + p, "GET", [...P, "/" + p])))).every((m) => /could change bookings/.test(m)));
ok("the sign-in page itself is allowed", (await A(BASE + "login/submit_login", "POST")) === "");
ok("DELETE is blocked", /Blocked a DELETE/.test(await A(BASE + "main", "DELETE")));
ok("a host not on the list is refused as the base", /approved list/.test(await throws(() => assertAllowed247("https://x.test/main", "https://x.test/", H, P, "GET"))));

// ── pretend site ──
function site(opts = {}) {
  const log = [];
  const res = (status, body, headers = {}) => {
    const h = new Headers(headers);
    const r = new Response(body, { status, headers: h });
    r.headers.getSetCookie = () => headers["set-cookie"] ? [headers["set-cookie"]] : [];
    return r;
  };
  const fetch = async (url, req) => {
    const u = new URL(url); log.push(req.method + " " + u.pathname + (req.body ? " " + req.body : u.search));
    if (u.pathname === "/login/submit_login") {
      if (opts.badLogin) return res(303, "", { location: BASE + "login", "set-cookie": "icexf_session=x; path=/" });
      if (opts.loginPage) return res(200, '<form><input name="txtusername"><input type="password" name="txtpassword"></form>');
      return res(303, "", { location: BASE + "main", "set-cookie": "icexf_session=abc; path=/" });
    }
    if (!/icexf_session=abc/.test(req.headers.cookie || "")) return res(307, "", { location: BASE + "login" });
    if (opts.expired) return res(307, "", { location: BASE + "login" });
    if (u.pathname === "/main") return res(200, opts.mainHtml || "<html><title>Backoffice</title><body>ok</body></html>");
    if (u.pathname === "/booking/print_joblist") return opts.notPdf ? res(200, "<!doctype html><html><body>oops</body></html>") : res(200, new Uint8Array([...new TextEncoder().encode("%PDF-1.4 pretend")]), { "content-type": "application/pdf" });
    if (u.pathname === "/booking/print_joblist_picks") return res(200, opts.picksHtml || "<table><tr><th>ID</th></tr></table>");
    return res(404, "no");
  };
  return { fetch, log };
}
const cl = (s, extra = {}) => makeClient247({ base: BASE, login_path: CFG.login_path, pages: pagesFor(CFG), post_pages: postPagesFor(CFG), ...extra }, { fetch: s.fetch, sleep: async () => {}, user: "office", pass: "secret" });
{
  const s = site(); const c = cl(s);
  await c.login();
  ok("sign-in posts the Back Office's own fields once", s.log[0] === "POST /login/submit_login txtusername=office&txtpassword=secret");
  ok("a second sign-in is refused", /second sign-in/.test(await throws(() => c.login())));
  const pdf = await c.day(CFG.drops, "2026-12-15", "dd/mm/yyyy");
  ok("the drops Joblist is fetched with the day filled in (POST form)", pdf.pdf && s.log[1] === "POST /booking/print_joblist date_type=return&from=15%2F12%2F2026&to=15%2F12%2F2026");
  const html = await c.day(CFG.picks, "2026-12-16", "dd/mm/yyyy");
  ok("the picks page is fetched by GET with the day in its fields", html.html && s.log[2] === "GET /booking/print_joblist_picks?from=16%2F12%2F2026&to=16%2F12%2F2026");
  ok("a page not in the settings is never fetched", /approved pages/.test(await throws(() => c.page("booking/view/77"))));
}
{
  const s = site({ badLogin: true }); const c = cl(s);
  ok("a refused sign-in says so and is marked (pauses the sync for an hour)", /sign-in failed.*\[login_failed\]/.test(await throws(() => c.login())) && s.log.length === 1);
  const s2 = site({ loginPage: true });
  ok("a sign-in page shown again counts as refused", /\[login_failed\]/.test(await throws(() => cl(s2).login())));
  const s3 = cl(site(), {});
  ok("no saved login: nothing is sent", /No booking login saved/.test(await throws(() => makeClient247({ base: BASE, pages: [] }, { fetch: () => { throw new Error("sent"); }, user: "", pass: "" }).login())));
  void s3;
}
{
  const s = site({ expired: true }); const c = cl(s); await c.login();
  ok("a session that ran out stops the run", /session expired/.test(await throws(() => c.page("main"))));
  const n = site({ notPdf: true }); const c2 = cl(n); await c2.login();
  ok("a web page in place of the Joblist PDF stops the run", /web page instead of the Joblist PDF/.test(await throws(() => c2.day(CFG.drops, "2026-12-15"))));
  const m = site(); const c3 = cl(m, { max_requests: 2 }); await c3.login(); await c3.page("main");
  ok("a run stops at its request limit", /too many requests/.test(await throws(() => c3.page("main"))));
}

// ── page layout survey: structure only ──
{
  const html = `<html><head><title>Backoffice</title><script src="/assets/js/bookings.js"></script></head><body>
  <form id="filter" method="post" action="https://www.luton247airportparking.co.uk/booking/search">
    <select name="date_type"><option value="drop">Drop Date</option><option value="return" selected>Return Date</option></select>
    <input type="text" name="from_date" value="15/12/2026"><input type="hidden" name="tok" value="zzz">
    <input type="text" name="search" value="jane@example.com 07123 456789 AB12 CDE">
    <button type="submit" name="print_joblist" value="1" formaction="booking/print_joblist">Print Joblist</button>
  </form>
  <a href="booking/print_dockets?d=15/12/2026" class="btn">Print Dockets</a><a href="booking/edit/55">Edit</a>
  <table id="bookings"><thead><tr><th>ID</th><th>Customer</th></tr></thead><tbody><tr><td>APB-1</td><td>Jane Doe 07123456789 jane@example.com AB12CDE</td></tr><tr><td>APB-2</td><td>John Roe</td></tr></tbody></table>
  <script>var dt = $('#bookings').DataTable({ ajax: { url: "booking/ajax_list" } }); var who = "jane@example.com";</script></body></html>`;
  const sv = surveyPage(html, "main"), txt = JSON.stringify(sv);
  ok("survey reads the forms' fields and choices", sv.forms[0].method === "post" && sv.forms[0].fields.some((f) => f.name === "date_type" && f.options.includes("return=Return Date *")));
  ok("survey reads the print buttons and links", sv.actions.some((a) => /print_dockets/.test(a.href)) && sv.forms[0].fields.some((f) => f.formaction === "booking/print_joblist"));
  ok("survey reads script addresses and the table headings with a row count", sv.scripts[0] === "/assets/js/bookings.js" && sv.code.some((l) => /ajax_list/.test(l)) && sv.tables[0].head.join() === "ID,Customer" && sv.tables[0].rows === 2);
  ok("survey never carries a customer's details (names, emails, phones, plates, typed values)", !/Jane|Doe|Roe|jane@|07123|AB12|APB-1|zzz/.test(txt), txt);
}

// ── reading the Joblist ──
// A page as pdf.js gives it: lines from the top, each item with its x position. Made-up people.
const L = (y, ...items) => ({ y, items: items.map(([x, s]) => ({ x, w: 10, s })) });
const PAGE = [
  L(560, [20, "Joblist DROPS"]),
  L(536, [20, "ID"], [95, "Customer"], [175, "Mobile No"], [245, "Departure Date"], [315, "Return Date"], [385, "Vehicle Reg"], [445, "Make & Model"], [530, "Colour"], [585, "Flight"], [640, "Location"], [700, "Notes"]),
  L(520, [245, "10/12/2026"], [315, "15/12/2026"]),
  L(514, [20, "* VIP APB-"], [95, "Alex Example"], [175, "07000 000001"], [385, "zz01 aaa"], [445, "Ford Focus"], [530, "Blue"], [585, "U2 2154"], [640, "Yard A"], [700, "Key in box"]),
  L(508, [20, "9001"], [245, "05:30"], [315, "22:40"]),
  L(486, [245, "08/12/2026"], [315, "15/12/2026"]),
  L(480, [20, "CAP-18-900001"], [95, "Sam Sample"], [175, "07000 000002"], [385, "ZZ02 BBB"], [445, "Vauxhall Corsa"], [530, "Red"], [585, "TBC"]),
  L(474, [245, "06:10"], [315, "14:05"]),
];
{
  const r = parseJoblistLines(PAGE, "");
  ok("Joblist: kind from the title, two bookings", r.kind === "drops" && r.rows.length === 2, r);
  const a = r.rows[0], b = r.rows[1];
  ok("Joblist: a VIP reference split over two lines is one reference", a.ref === "VIP APB-9001", a.ref);
  ok("Joblist: dates and times stacked round the name are read", a.meet.key === "2026-12-10" && a.meet.time === "05:30" && a.ret.key === "2026-12-15" && a.ret.time === "22:40");
  ok("Joblist: plate upper-cased, make and colour together, flight without spaces, location and notes as the note", a.reg === "ZZ01 AAA" && a.make === "Ford Focus Blue" && a.flightIn === "U22154" && a.note === "Yard A · Key in box", a);
  ok("Joblist: TBC is no flight", b.flightIn === "");
  // The same as the browser's reader (public/reader.js), which the office uses by hand today.
  const win = {};
  vm.runInNewContext(fs.readFileSync(new URL("../public/reader.js", import.meta.url), "utf8"), { window: win, console, Promise, Math, String, Number, Date, RegExp, Object, Array, JSON, document: { querySelector: () => null, head: { appendChild() {} }, createElement: () => ({}) } });
  const web = win.TakeoffReader.parseJoblistLines(PAGE, "");
  // (The browser's dates also carry a Date object; the server's reader.mjs never had it and the import uses only key and time.)
  const noDate = (x) => JSON.stringify(x, (k, v) => (k === "date" ? undefined : v));
  ok("Joblist: the server reads exactly what the browser's manual import reads", noDate(web) === noDate(r), { web, r });
  ok("Joblist: a page without headings is refused", /column headings/.test(await throws(() => parseJoblistLines([L(500, [20, "hello"])], ""))));
}
{
  const html = `<table><tr><th>ID</th><th>Customer</th><th>Mobile No</th><th>Departure Date</th><th>Return Date</th><th>Vehicle Reg</th><th>Make & Model</th><th>Flight</th></tr>
  <tr><td>★ VIP APB-9003</td><td>Robin Notreal</td><td>07000 000006</td><td>16/12/2026 05:00</td><td>20/12/2026 21:00</td><td>zz06 fff</td><td>Audi A3</td><td>-</td></tr></table>`;
  const r = parseJoblistHtml(html);
  ok("HTML list: read with the Joblist's column names", r.rows.length === 1 && r.rows[0].ref === "VIP APB-9003" && r.rows[0].reg === "ZZ06 FFF" && r.rows[0].meet.time === "05:00" && r.rows[0].flightIn === "", r.rows[0]);
}

// ── day checks ──
{
  const row = (ret, meet = "2026-12-10 05:00") => ({ ref: "R" + Math.random(), ret: { key: ret.slice(0, 10), time: ret.slice(11) }, meet: { key: meet.slice(0, 10), time: meet.slice(11) } });
  ok("a day's rows pass and are marked not cancelled", checkDay([row("2026-12-15 10:00")], "drops", "2026-12-15", "drops")[0].cancelled === false);
  ok("a PICKS Joblist sent for DROPS is refused", /PICKS Joblist when DROPS/.test(await throws(() => checkDay([], "drops", "2026-12-15", "picks"))));
  ok("rows for another date are refused (the site ignored the date)", /other dates/.test(await throws(() => checkDay([row("2026-12-16 10:00")], "drops", "2026-12-15", ""))));
  ok("five or more cars with one time are refused", /same time/.test(await throws(() => checkDay([1, 2, 3, 4, 5].map(() => row("2026-12-15 10:00")), "drops", "2026-12-15", ""))));
  // The rows go into the same planner as TakeOff's: new bookings land on their night.
  const p = plan({ drops: checkDay([row("2026-12-15 22:40")], "drops", "2026-12-15", ""), picks: [], existing: new Map(), window: { from: "2026-12-15", to: "2026-12-16" }, cutoff: "06:00" });
  ok("Joblist rows plan like any import (new, on the return night)", p.counts.new === 1 && p.batches[0].kind === "drops" && p.batches[0].day === "2026-12-15");
}

// ── TakeOff's Swift reader is untouched by this ──
ok("Swift's report reader still refuses an unscoped report (unchanged)", /scope isn't configured/.test(await throws(() => readReport([["Ref"]], undefined))));

// ── the fixture PDFs through pdf.js (optional) ──
const dir = process.env.PDFJS_DIR;
if (dir) {
  const pdfjs = createRequire(dir.replace(/\/?$/, "/"))("pdfjs-dist/legacy/build/pdf.js");
  const lines = async (file) => {
    const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(new URL("./fixtures/" + file, import.meta.url))), isEvalSupported: false, disableFontFace: true, useSystemFonts: false }).promise;
    const pages = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const c = await (await doc.getPage(p)).getTextContent(), byY = {};
      c.items.forEach((it) => { const s = String(it.str ?? "").trim(); if (!s) return; const y = Math.round(it.transform[5]); (byY[y] = byY[y] || []).push({ x: it.transform[4], w: it.width || 0, s }); });
      pages.push(Object.keys(byY).map(Number).sort((a, b) => b - a).map((y) => ({ y, items: byY[y] })));
    }
    return pages;
  };
  const d = (await lines("joblist-247-drops.pdf")).flatMap((l) => parseJoblistLines(l, "").rows);
  const k = parseJoblistLines((await lines("joblist-247-drops.pdf"))[0], "").kind;
  ok("PDF: the drops fixture reads 5 bookings as DROPS", d.length === 5 && k === "drops", d.map((r) => r.ref));
  ok("PDF: fields read right", d[0].ref === "VIP APB-9001" && d[0].reg === "ZZ01 AAA" && d[0].ret.time === "22:40" && d[1].flightIn === "" && d[2].flightIn === "FR1234", d.slice(0, 3));
  ok("PDF: passes the day check for 15 Dec", checkDay(d, "drops", "2026-12-15", k).length === 5);
  const pk = (await lines("joblist-247-picks.pdf")).map((l) => parseJoblistLines(l, ""));
  ok("PDF: the picks fixture reads as PICKS", pk[0].kind === "picks" && pk[0].rows.length === 2 && pk[0].rows[0].meet.key === "2026-12-16");
} else console.log("SKIP PDF fixtures (set PDFJS_DIR to a folder with pdfjs-dist@3.11.174 installed)");

console.log(fails ? fails + " failed" : "all passed");
process.exit(fails ? 1 : 0);
