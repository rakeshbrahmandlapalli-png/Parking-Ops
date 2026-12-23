import { check, sleep, makeDb, phone, open, scenario, browser, iso, TONIGHT, addDays, pickKind } from "../harness.mjs";

// 23 Dec (user, CK57XZO): BROKEN DOWN mark on a DROPS car (part 152): its own block,
// out of TO DO, and the daily overstay charge stops from when it was marked.
const SHOTS = process.env.BROKEN_SHOTS;
function brokenDb(theme) {
  const db = makeDb(); if (theme) db.company.brand = { ...(db.company.brand || {}), theme };
  db.company.yards = ["CP", "NY", "S", "T"]; db.company.yard_colours = { NY: "#99F6FF" }; db.company.overstay_rate = 30;
  db.company.brand = { ...(db.company.brand || {}), collections: false };
  const old = (n, extra) => ({ sheet_id: "d0", company_id: "c1", kind: "drops", num: n, note: "", ...extra });
  db.bookings.push(
    old(28, { id: "k1", ref: "K1", reg: "AB57XYZ", name: "SAMPLE MR", make: "FORD", flight: "U22624", return_at: iso(TONIGHT, "22:40"), yard: "NY", note: "Broken down" }),
    // Back three days ago, broke down the day after: one day's charge only.
    old(29, { id: "k2", ref: "K2", reg: "BD20OLD", name: "CARRIED MS", make: "KIA", flight: "W64551", return_at: iso(addDays(TONIGHT, -3), "11:00"), yard: "NY", overstay: true, broken_at: iso(addDays(TONIGHT, -2), "11:00"), broken_by: "s2" }),
    old(30, { id: "k3", ref: "K3", reg: "OV21STA", name: "STAYING MR", make: "BMW", flight: "W64552", return_at: iso(addDays(TONIGHT, -3), "11:00"), yard: "NY", overstay: true }));
  return db;
}
const LOOKS = [null, "pro", "cards", "premium", "board", "stdplus", "ops", "ops-refined"];
for (const theme of process.env.BROKEN_LOOK ? [process.env.BROKEN_LOOK] : LOOKS) {
  for (const width of [360, 412, 1440]) {
    await scenario(async () => {
      const db = brokenDb(theme), page = await phone(browser, db, { width, scale: SHOTS ? 2 : 1 });
      let ask = ""; page.on("dialog", (d) => { ask = d.message(); d.accept().catch(() => {}); });
      const look = (theme || "standard") + " " + width, name = (t) => "Broken down (" + look + "): " + t;
      const shot = async (n) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${theme || "standard"}-${width}-${n}.png` }); };
      const todo = async () => +((await page.locator("#tabTodo").innerText()).match(/\d+/) || [-1])[0];
      const row = (id) => page.locator(`#main .row[data-id="${id}"]`);
      const secOf = (id) => row(id).evaluate((e) => { while (e && !e.classList.contains("sec")) e = e.previousElementSibling; return e ? e.textContent : ""; });
      const tapReg = async (id) => { await row(id).evaluate((e) => e.scrollIntoView({ block: "center" })); await row(id).locator(".reg").click(); };
      await open(page); await pickKind(page, "drops"); await sleep(500);
      const before = await todo();
      check(name("a car carried broken is under BROKEN DOWN with its tag"), /broken down/i.test(await secOf("k2")) && /broken down/i.test(await row("k2").innerText()) && (await row("k2").locator(".tag.ov, .st-o").count()) === 0, await row("k2").innerText());
      const k2 = await row("k2").innerText(), k3 = await row("k3").innerText();
      check(name("its charge stopped the day it broke"), /£30 DUE|£30 outstanding|£30/.test(k2) && !/£[69]0/.test(k2), k2);
      check(name("an ordinary overstay still counts every day"), /£(60|90|120)/.test(k3) && /overstay/i.test(k3), k3);
      await shot("1-before");
      await tapReg("k1"); await sleep(400);
      const btn = page.locator("#panelBody [data-broken]");
      await btn.scrollIntoViewIfNeeded();
      check(name("the car panel has the button, uncut"), await btn.evaluate((e) => e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().height >= 28 && !e.classList.contains("on")));
      await shot("2-panel");
      await btn.click(); await sleep(600);
      check(name("marked: saved and out of TO DO"), !!db.bookings.find((b) => b.id === "k1").broken_at && (await todo()) === before - 1, [before, await todo()]);
      check(name("marked: under BROKEN DOWN, still on the board"), /broken down/i.test(await secOf("k1")), await secOf("k1"));
      check(name("the tag is whole"), width >= 900 && /ops/.test(theme || "") || await row("k1").locator(".tag.bd").evaluate((e) => e.getBoundingClientRect().width > 30 && e.getBoundingClientRect().right <= e.closest(".left").getBoundingClientRect().right + 1).catch(() => false));
      await page.evaluate(() => { scrollTo(0, 0); }); if (SHOTS) { await sleep(4500); await shot("3-marked"); }
      await tapReg("k2"); await sleep(400);
      check(name("the panel says the charge is stopped"), /stopped, broken down/i.test(await page.locator("#panelBody").innerText()));
      await btn.scrollIntoViewIfNeeded(); await shot("4-panel-marked");
      await btn.click(); await sleep(600);
      check(name("off again asks when the charge comes back"), /goes back to £/.test(ask), ask);
      check(name("off again: an overstay, charged as usual"), !db.bookings.find((b) => b.id === "k2").broken_at && /£(60|90|120)/.test(await row("k2").innerText()), await row("k2").innerText());
      check(name("no errors"), page.__errors.length === 0, page.__errors);
    });
  }
}
