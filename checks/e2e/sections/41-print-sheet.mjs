import fs from "fs";
import { check, sleep, makeDb, phone, open, scenario, browser, iso, TONIGHT, pickKind, apbDb } from "../harness.mjs";

// 30 Dec (user): TakeOff's pre-printed APL Meet & Greet sheet says "Level 3" in Step 3;
// it should be Level 0. Print sheet in the car panel prints the booking onto the stock,
// with a white box saying "Level 0" over "Level 3", positions in mm kept on this computer.
const SHOTS = process.env.PRINT_SHOTS;
const LOOKS = [null, "pro", "cards", "premium", "board", "stdplus", "ops", "ops-refined"];
// Print opens a PDF (as the booking site's print did): the test keeps what window.open was given and reads it.
const catchOpen = (page) => page.evaluate(() => { window.__opened = []; window.open = (u) => { if (u) window.__opened.push(u); return { location: { set href(x) { window.__opened.push(x); } }, close() {} }; }; });
const lastPdf = (page) => page.evaluate(async () => { const u = window.__opened[window.__opened.length - 1]; return u ? await (await fetch(u)).text() : ""; });
const mm = (v) => (v * 72 / 25.4).toFixed(2);
for (const theme of process.env.PRINT_LOOK ? [process.env.PRINT_LOOK === "standard" ? null : process.env.PRINT_LOOK] : LOOKS) {
  for (const width of [390, 1440]) {
    await scenario(async () => {
      const db = makeDb(); if (theme) db.company.brand = { ...(db.company.brand || {}), theme };
      Object.assign(db.bookings.find((b) => b.id === "p2"), { drop_at: iso(TONIGHT, "15:00"), flight: "W43451", make: "SKODA KODIAQ SE L EXECUTIVE TSI 150 4X4 DSG DARK GREY", phone: "07868 615571", note: "Keys in glovebox" });
      db.extras = [{ ref: "P2", agent: "L4PG", booked: "2026-12-21", pay: "Payment Success" }];
      const page = await phone(browser, db, { width, scale: SHOTS ? 2 : 1 });
      const look = (theme || "standard") + " " + width, name = (t) => "Print sheet (" + look + "): " + t;
      let ask = ""; page.on("dialog", (d) => { ask = d.message(); d.accept().catch(() => {}); });
      await open(page); await pickKind(page, "picks"); await page.click("#tabAll").catch(() => {}); await sleep(500);
      const row = page.locator('#main .row[data-id="p2"]');
      await row.evaluate((e) => e.scrollIntoView({ block: "center" })); await row.locator(".reg").click(); await sleep(400);
      const link = page.locator("#panelBody [data-printsheet]");
      check(name("the car panel has Print sheet"), (await link.count()) === 1);
      await link.scrollIntoViewIfNeeded(); await link.click(); await sleep(300);
      check(name("the print panel opens with Level 0 ticked"), await page.locator("#prCover").isChecked());
      await sleep(300);
      check(name("the panel shows the agent, booking date and payment"), (await page.textContent("#prExtra")) === "Agent L4PG · Booked 21-12-2026 · PAID · paid", await page.textContent("#prExtra"));
      if (SHOTS && !theme) await page.screenshot({ path: `${SHOTS}/panel-${width}.png` });
      await catchOpen(page);
      await page.click("[data-printgo]"); await sleep(400);
      const pdf = await lastPdf(page);
      check(name("prints the booking as a PDF"), /^%PDF-1\.4/.test(pdf) && /\(AF63WWH\) Tj/.test(pdf) && /\(MASON\) Tj/.test(pdf) && /\(W43451\) Tj/.test(pdf) && /\(07868 615571\) Tj/.test(pdf) && /\(15:00\) Tj/.test(pdf) && /\(Keys in glovebox\) Tj/.test(pdf), pdf.slice(0, 300));
      check(name("Agent, Booking Date, Valet Type and Outstanding Balance print on both halves"), ["L4PG", "21-12-2026", "PAID", "paid"].every((w) => (pdf.match(new RegExp("\\(" + w + "\\) Tj", "g")) || []).length === 2) &&
        pdf.includes(mm(51) + " " + (841.89 - 61 * 72 / 25.4).toFixed(2) + " Td (L4PG) Tj") && pdf.includes(mm(53) + " " + (841.89 - 259.2 * 72 / 25.4).toFixed(2) + " Td (paid) Tj"), pdf.match(/.*(L4PG|PAID|paid|21-12).*/g));
      const at = (x, y) => mm(x) + " " + (841.89 - y * 72 / 25.4).toFixed(2) + " Td ";
      const model = (pdf.match(/\/F1 ([\d.]+) Tf ([\d.]+) ([\d.]+) Td \((KODIAQ[^)]*)\) Tj/) || []);
      check(name("make, model and colour on their own lines"), pdf.includes(at(161, 68.9) + "(SKODA) Tj") && /456\.38 606\.6\d Td \(DARK GREY\) Tj/.test(pdf) && model[4] && model[4].startsWith("KODIAQ SE L") && !/GREY/.test(model[4]) && model[2] === mm(161) && model[4].length * 0.6 * +model[1] / (72 / 25.4) < 39.5, [model, pdf.match(/.*(SKODA|GREY).*/g)]);
      check(name("the right column sits 1.5 mm lower"), pdf.includes(at(161, 61.6) + "(AF63WWH) Tj") && pdf.includes(at(161, 42.1) + "(W43451) Tj"), pdf.match(/.*(AF63WWH|W43451).*/g));
      check(name("A4, Helvetica 14 like the old print"), /MediaBox \[0 0 595\.276 841\.89\]/.test(pdf) && /\/BaseFont \/Helvetica /.test(pdf) && /\/F1 14\.00 Tf/.test(pdf));
      check(name("the reg is bold on both halves"), /\/BaseFont \/Helvetica-Bold/.test(pdf) && (pdf.match(/\/F2 14\.00 Tf [\d.]+ [\d.]+ Td \(AF63WWH\) Tj/g) || []).length === 2 && !/\/F2 14\.00 Tf [\d.]+ [\d.]+ Td \(MASON\)/.test(pdf));
      check(name("a black box with Level 0 in white where Level 3 is"), pdf.includes("0 g " + mm(139.3) + " " + (841.89 - 247.7 * 72 / 25.4).toFixed(2) + " " + mm(11.6) + " " + mm(4.4) + " re f") && /1 g BT \/F1 10\.00 Tf [\d.]+ [\d.]+ Td \(Level 0\) Tj/.test(pdf), pdf.match(/.*re f.*/g));
      check(name("the customer's half has the ref and Our ref is the reg"), (pdf.match(/\(P2\) Tj/g) || []).length === 2 && (pdf.match(/\(AF63WWH\) Tj/g) || []).length === 2);
      check(name("the PDF's xref points at its objects"), (() => { const x = +pdf.match(/startxref\n(\d+)/)[1]; return pdf.slice(x, x + 4) === "xref"; })());
      // Line it up: everything 2 mm right, the box 1 mm down; kept on this computer.
      await page.click(".prmore summary"); await page.fill("#prDx", "2"); await page.fill("#prBy", "241.8");
      await page.click("[data-printtest]"); await sleep(300);
      const t = await lastPdf(page);
      check(name("the moves are used"), t.includes("0 g " + mm(141.3) + " " + (841.89 - 246.2 * 72 / 25.4).toFixed(2) + " "), t.match(/.*re f.*/g));
      check(name("the test print names every place in red and has a ruler"), /1 0 0 rg BT \/F1 14\.00 Tf [\d.]+ [\d.]+ Td \(Booking From\) Tj/.test(t) && /\(290\) Tj/.test(t));
      if (SHOTS && !theme && width > 900) fs.writeFileSync(`${SHOTS}/test-print.pdf`, t);
      await page.fill("#prK", "102.5"); await page.click("[data-printgo]"); await sleep(300);
      const sc = await lastPdf(page);
      check(name("Scale grows the page about its middle"), sc.includes("0 g " + mm(105 + (141.3 - 2 - 105) * 1.025 + 2) + " ") && /\/F1 14\.35 Tf/.test(sc), sc.match(/.*re f.*/g));
      await page.click("[data-printcover]"); await sleep(300);
      const only = await lastPdf(page);
      check(name("Level 0 only prints just the box"), /re f/.test(only) && !/AF63WWH/.test(only));
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("takeoff_print_sheet")));
      check(name("kept on this computer"), saved.dx === 2 && saved.cover.y === 241.8 && saved.k === 102.5 && saved.size === undefined, saved);
      await page.uncheck("#prCover"); await page.click("[data-printgo]"); await sleep(300);
      check(name("Level 0 can be switched off"), !/re f/.test(await lastPdf(page)));
      await page.click("[data-printreset]"); await sleep(300);
      check(name("Reset asks and puts the first guesses back"), /first guess/.test(ask) && (await page.inputValue("#prDx")) === "0");
      if (SHOTS && !theme && width > 900) { await page.check("#prCover"); await page.click("[data-printgo]"); await sleep(300); fs.writeFileSync(`${SHOTS}/data-print.pdf`, await lastPdf(page)); }
      await page.click("[data-backcar]"); await sleep(300);
      check(name("Back returns to the car"), (await page.locator("#panelBody [data-printsheet]").count()) === 1);
      if (width < 900) check(name("the print panel fits the screen"), await page.evaluate(() => document.getElementById("panelBody").scrollWidth <= document.getElementById("panelBody").clientWidth + 1));
      check(name("no errors"), page.__errors.length === 0, page.__errors);
    });
  }
}
// HES bookings: free exit; a booking with nothing saved yet prints those four lines blank.
await scenario(async () => {
  const db = makeDb(); db.extras = [{ ref: "P2", agent: "HES", booked: "2026-12-29", pay: "Payment Success" }];
  const page = await phone(browser, db, { width: 390 });
  await open(page); await pickKind(page, "picks"); await page.click("#tabAll").catch(() => {}); await sleep(500);
  for (const [id, want, line] of [["p2", "FREE up to 15 mins", "Agent HES · Booked 29-12-2026 · FREE up to 15 mins · paid"], ["p1", "", "No agent or booking date yet: they come with the next import."]]) {
    const row = page.locator(`#main .row[data-id="${id}"]`);
    await row.evaluate((e) => e.scrollIntoView({ block: "center" })); await row.locator(".reg").click(); await sleep(400);
    await page.click("#panelBody [data-printsheet]"); await sleep(500);
    check("Print sheet: panel line for " + id, (await page.textContent("#prExtra")) === line, await page.textContent("#prExtra"));
    await catchOpen(page); await page.click("[data-printgo]"); await sleep(300);
    const pdf = await lastPdf(page);
    check("Print sheet: Valet Type for " + id, want ? (pdf.match(/\(FREE up to 15 mins\) Tj/g) || []).length === 2 : !/FREE|PAID|\(paid\)/.test(pdf));
    await page.click("[data-backcar]"); await sleep(200); await page.keyboard.press("Escape"); await sleep(300);
  }
  check("Print sheet: no errors (HES / nothing saved)", page.__errors.length === 0, page.__errors);
});
// Not for other clients (their stock is not this one), and not for view-only.
await scenario(async () => {
  const page = await phone(browser, apbDb(), { width: 390 });
  await open(page); await pickKind(page, "drops"); await sleep(400);
  await page.locator('#main .row[data-id="b1"] .reg').click(); await sleep(300);
  check("Print sheet: not for Airport Parking Bay", (await page.locator("#panelBody [data-printsheet]").count()) === 0);
});
await scenario(async () => {
  const db = makeDb(); db.me = { ...db.me, role: "view" }; db.perms = {};
  const page = await phone(browser, db, { width: 390 });
  await open(page); await pickKind(page, "drops"); await sleep(400);
  await page.locator('#main .row[data-id="b1"] .reg').click(); await sleep(300);
  check("Print sheet: not for view-only", (await page.locator("#panelBody [data-printsheet]").count()) === 0);
});
// Print all (user, 30 Dec: "can I print all the picks at a time"): Menu → This sheet → Print all sheets on a PICKS day,
// one PDF with a page per car in drop-off order, the agent and booking date read for every car at once.
for (const theme of process.env.PRINT_LOOK ? [process.env.PRINT_LOOK === "standard" ? null : process.env.PRINT_LOOK] : LOOKS) {
  for (const [width, role] of [[390, "office"], [1440, "office"], [390, "bongo"]]) {
    if (role === "bongo" && theme && theme !== "ops") continue;
    await scenario(async () => {
      const db = makeDb(); if (theme) db.company.brand = { ...(db.company.brand || {}), theme };
      if (role !== "office") db.me = { ...db.me, role };
      db.extras = [{ ref: "P2", agent: "L4PG", booked: "2026-12-21", pay: "Payment Success" }, { ref: "P3", agent: "HES", booked: "2026-12-28", pay: "Payment Success" }];
      // The return flight sits on the DROPS car only: P2's page has it from there.
      db.bookings.push({ ...db.bookings.find((b) => b.ref === "P2"), id: "p2drop", sheet_id: "later-drops", flight: "BA999" });
      const page = await phone(browser, db, { width, scale: SHOTS ? 2 : 1 });
      const look = (theme || "standard") + " " + width + " " + role, name = (t) => "Print all (" + look + "): " + t;
      let ask = ""; page.on("dialog", (d) => { ask = d.message(); d.accept().catch(() => {}); });
      await open(page); await pickKind(page, "picks"); await sleep(400);
      const cars = await page.evaluate(() => document.querySelectorAll("#main .row[data-id]").length);
      const menu = async () => { const b = page.locator('#bnav [data-bn="menuBtn"]'); if (await b.count() && await b.isVisible()) await b.click(); else await page.click("#menuBtn"); await page.waitForSelector("#menu[open]"); await sleep(300); };
      await menu();
      const btn = page.locator("#menuBody [data-printall]");
      check(name("the menu has Print all sheets with the number of cars"), (await btn.count()) === 1 && (await btn.textContent()).trim() === "Print all sheets (4)", await btn.count() && await btn.textContent());
      if (SHOTS && role === "office" && (!theme || theme === "ops")) await btn.evaluate((e) => e.scrollIntoView({ block: "center" })), await page.screenshot({ path: `${SHOTS}/menu-print-all-${theme || "standard"}-${width}.png` });
      await catchOpen(page);
      db.extrasCalls = [];
      await btn.scrollIntoViewIfNeeded(); await btn.click(); await sleep(800);
      check(name("asks first, naming the sheet and the count"), /^Print 4 sheets for /.test(ask), ask);
      check(name("reads every car's agent and date in one request"), db.extrasCalls.length === 1 && /^in\.\(/.test(db.extrasCalls[0]) && ["R4", "P2", "P3", "P4"].every((r) => db.extrasCalls[0].includes(r)), db.extrasCalls);
      const pdf = await page.evaluate(async () => { const w = window.__opened; const u = w[w.length - 1]; return u ? await (await fetch(u)).text() : ""; });
      // The window is opened at the tap (blank) and then given the PDF: the stub keeps both.
      const pages = (pdf.match(/\/Type \/Page /g) || []).length;
      check(name("one PDF, a page per car"), /^%PDF-1\.4/.test(pdf) && pages === 4 && /\/Count 4 >>/.test(pdf) && pages === cars, { pages, cars, head: pdf.slice(0, 200) });
      const at = (w) => pdf.indexOf("(" + w + ") Tj");
      check(name("the return flight comes from the DROPS car"), (pdf.match(/\(BA999\) Tj/g) || []).length === 1, pdf.match(/\([A-Z]{2}\d+\) Tj/g));
      check(name("in drop-off order"), at("DY16MYO") < at("AF63WWH") && at("AF63WWH") < at("SF15LUA") && at("SF15LUA") < at("HJ12PGK"));
      check(name("each page has its own agent and valet type"), (pdf.match(/\(PAID\) Tj/g) || []).length === 2 && (pdf.match(/\(FREE up to 15 mins\) Tj/g) || []).length === 2 && (pdf.match(/\(HES\) Tj/g) || []).length === 2);
      check(name("the Level 0 box on every page"), (pdf.match(/re f/g) || []).length === 4);
      check(name("the PDF's xref points at its objects"), (() => { const x = +pdf.match(/startxref\n(\d+)/)[1]; const offs = [...pdf.slice(x).matchAll(/(\d{10}) 00000 n/g)].map((m) => +m[1]); return pdf.slice(x, x + 4) === "xref" && offs.every((o, i) => pdf.startsWith((i + 1) + " 0 obj", o)); })());
      if (SHOTS && !theme && width > 900) fs.writeFileSync(`${SHOTS}/print-all.pdf`, pdf);
      check(name("no errors"), page.__errors.length === 0, page.__errors);
    });
  }
}
// Not on DROPS, and not for view-only.
await scenario(async () => {
  const page = await phone(browser, makeDb(), { width: 390 });
  await open(page); await pickKind(page, "drops"); await sleep(400);
  await page.click("#menuBtn"); await page.waitForSelector("#menu[open]"); await sleep(200);
  check("Print all: not on a DROPS sheet", (await page.locator("#menuBody [data-printall]").count()) === 0);
});
await scenario(async () => {
  const db = makeDb(); db.me = { ...db.me, role: "view" }; db.perms = {};
  const page = await phone(browser, db, { width: 390 });
  await open(page); await pickKind(page, "picks"); await sleep(400);
  await page.click("#menuBtn"); await page.waitForSelector("#menu[open]"); await sleep(200);
  check("Print all: not for view-only", (await page.locator("#menuBody [data-printall]").count()) === 0);
});
