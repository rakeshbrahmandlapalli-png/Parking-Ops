import fs from "fs";
import { check, sleep, makeDb, phone, open, scenario, browser, iso, TONIGHT, pickKind, apbDb } from "../harness.mjs";

// 30 Dec (user): TakeOff's pre-printed APL Meet & Greet sheet says "Level 3" in Step 3;
// it should be Level 0. Print sheet in the car panel prints the booking onto the stock,
// with a white box saying "Level 0" over "Level 3", positions in mm kept on this computer.
const SHOTS = process.env.PRINT_SHOTS;
const LOOKS = [null, "pro", "cards", "premium", "board", "stdplus", "ops", "ops-refined"];
const frameHtml = (page) => page.evaluate(() => { const f = document.getElementById("printFrame"); return f ? f.contentDocument.documentElement.outerHTML : ""; });
const box = (page, sel) => page.evaluate((s) => { const f = document.getElementById("printFrame"); const e = f && f.contentDocument.querySelector(s); return e ? { left: e.style.left, top: e.style.top, width: e.style.width, text: e.textContent } : null; }, sel);
for (const theme of process.env.PRINT_LOOK ? [process.env.PRINT_LOOK === "standard" ? null : process.env.PRINT_LOOK] : LOOKS) {
  for (const width of [390, 1440]) {
    await scenario(async () => {
      const db = makeDb(); if (theme) db.company.brand = { ...(db.company.brand || {}), theme };
      Object.assign(db.bookings.find((b) => b.id === "p2"), { drop_at: iso(TONIGHT, "15:00"), flight: "W43451", make: "VW GOLF", phone: "07868 615571" });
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
      if (SHOTS && !theme) await page.screenshot({ path: `${SHOTS}/panel-${width}.png` });
      await page.click("[data-printgo]"); await sleep(400);
      const html = await frameHtml(page);
      check(name("prints the booking"), /AF63WWH/.test(html) && /MASON/.test(html) && /W43451/.test(html) && /VW GOLF/.test(html) && /07868 615571/.test(html) && /15:00/.test(html), html.slice(0, 300));
      check(name("A4, no margins"), /@page\{size:A4;margin:0\}/.test(html));
      const cv = await box(page, ".cv");
      check(name("the Level 0 box sits where Level 3 is"), cv && cv.text === "Level 0" && cv.left === "139.3mm" && cv.top === "240.8mm" && cv.width === "11.6mm", cv);
      check(name("the customer's half has the ref"), /data-f="aref2"[^>]*>P2</.test(html));
      // Line it up: everything 2 mm right, the box 1 mm down; kept after a reload.
      await page.click(".prmore summary"); await page.fill("#prDx", "2"); await page.fill("#prBy", "241.8");
      await page.click("[data-printtest]"); await sleep(300);
      const t = await box(page, ".cv");
      check(name("the moves are used"), t && t.left === "141.3mm" && t.top === "241.8mm", t);
      check(name("the test print outlines every place and has a ruler"), /class="f t"/.test(await frameHtml(page)) && /class="ru"/.test(await frameHtml(page)));
      if (SHOTS && !theme && width > 900) { const p2 = await browser.newPage({ viewport: { width: 794, height: 1123 } }); await p2.setContent(await frameHtml(page)); await p2.screenshot({ path: `${SHOTS}/test-print.png` }); await p2.close(); }
      await page.click("[data-printcover]"); await sleep(300);
      const only = await frameHtml(page);
      check(name("Level 0 only prints just the box"), /class="cv"/.test(only) && !/AF63WWH/.test(only));
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("takeoff_print_sheet")));
      check(name("kept on this computer"), saved.dx === 2 && saved.cover.y === 241.8, saved);
      await page.uncheck("#prCover"); await page.click("[data-printgo]"); await sleep(300);
      check(name("Level 0 can be switched off"), !/class="cv/.test(await frameHtml(page)));
      await page.click("[data-printreset]"); await sleep(300);
      check(name("Reset asks and puts the first guesses back"), /first guess/.test(ask) && (await page.inputValue("#prDx")) === "0");
      if (SHOTS && !theme && width > 900) { await page.check("#prCover"); await page.click("[data-printgo]"); await sleep(300); const p2 = await browser.newPage({ viewport: { width: 794, height: 1123 } }); await p2.setContent(await frameHtml(page)); fs.writeFileSync(`${SHOTS}/data-print.html`, await frameHtml(page)); await p2.screenshot({ path: `${SHOTS}/data-print.png` }); await p2.close(); }
      await page.click("[data-backcar]"); await sleep(300);
      check(name("Back returns to the car"), (await page.locator("#panelBody [data-printsheet]").count()) === 1);
      if (width < 900) check(name("the print panel fits the screen"), await page.evaluate(() => document.getElementById("panelBody").scrollWidth <= document.getElementById("panelBody").clientWidth + 1));
      check(name("no errors"), page.__errors.length === 0, page.__errors);
    });
  }
}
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
