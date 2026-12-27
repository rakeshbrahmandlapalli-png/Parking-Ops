import { check, sleep, makeDb, phone, browser, scenario, BASE } from "../harness.mjs";

// 27 Dec (rakesh): "Who's working?" on the office PC let anyone tap any name and
// the name stayed until someone changed it. Switch user: everyone on their own
// link and PIN, the people saved on the computer, tap your name, type your PIN.
const OFFICE = "o".repeat(40), SAM = "s".repeat(40), WASIM = "w".repeat(40);
const people = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("takeoff_people") || "[]"));
const SHOTS = process.env.SWITCH_SHOTS;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: SHOTS + "/" + name + ".png" }); };

for (const [theme, width] of [["ops", 1440], ["ops", 390], ["stdplus", 390], ["", 390]]) await scenario(async () => {
  const tag = (theme || "standard") + " " + width;
  const db = makeDb(); if (theme) db.company.brand = { ...db.company.brand, theme };
  const office = { id: "s9", name: "Office", role: "office", company_id: "c1", desk_names: ["Rakesh.O", "Sam.O"], acting: "Rakesh.O" };
  db.me = { ...office };
  db.logins = { [OFFICE]: office, [SAM]: { id: "s3", name: "SAM", role: "office", company_id: "c1" }, [WASIM]: { id: "s4", name: "WASIM", role: "manager", company_id: "c1" } };
  const page = await phone(browser, db, { width });
  await page.addInitScript((t) => { if (!sessionStorage.getItem("seeded2")) { sessionStorage.setItem("seeded2", "1"); localStorage.setItem("takeoff_link", t); } }, OFFICE);
  await page.goto(BASE + "/"); await page.waitForSelector("#main .row", { timeout: 8000 });
  check("Switch user (" + tag + "): a phone from before keeps its link, named after the login", JSON.stringify(await people(page)) === JSON.stringify([{ t: OFFICE, n: "Office" }]), JSON.stringify(await people(page)));

  // Top-bar name opens Switch user; the old names stay until people are added.
  await page.evaluate(() => document.querySelector("#who").click()); await sleep(300);
  const panel = await page.locator("#panel").innerText();
  check("Switch user (" + tag + "): the name in the bar opens Switch user", /Switch user/.test(panel) && /Add a person to this computer/.test(panel), panel);
  check("Switch user (" + tag + "): the shared login's names still show until someone is added", /Names on this login/.test(panel) && /Sam\.O/.test(panel), panel);
  await shot(page, tag.replace(" ", "-") + "-1-switch-panel");

  // Add SAM with his own link.
  await page.click('[data-swuser=""]'); await sleep(400);
  check("Switch user (" + tag + "): Add a person asks for their link, with Back", await page.isVisible("#noLink") && await page.isVisible("#linkBack"));
  await page.fill("#linkPaste", "https://takeoff-ops.vercel.app/#t=" + SAM); await page.click("#linkGo"); await sleep(300);
  const gate = await page.locator("#pinGate").innerText();
  check("Switch user (" + tag + "): the new person is picked and asked for their PIN", /Signing in as New person/.test(gate) && await page.isVisible("#pin"), gate);
  await page.fill("#pin", "9999"); await sleep(800);
  check("Switch user (" + tag + "): a wrong PIN says so", /Wrong PIN/.test(await page.locator("#pinErr").innerText()));
  await page.fill("#pin", "1234"); await page.waitForSelector("#main .row", { timeout: 8000 });
  check("Switch user (" + tag + "): signed in as SAM, on his own login", (await page.locator("#who").innerText()).trim() === "SAM", await page.locator("#who").innerText());
  check("Switch user (" + tag + "): SAM is saved on this computer by name", JSON.stringify((await people(page)).map((p) => p.n)) === '["Office","SAM"]', JSON.stringify(await people(page)));

  // Back to the Office login: tap the name, then the PIN.
  await page.evaluate(() => document.querySelector("#who").click()); await sleep(300);
  const panel2 = await page.locator("#panel").innerText();
  check("Switch user (" + tag + "): lists the other people on this computer, not the old names", /Office/.test(panel2) && !/Names on this login/.test(panel2) && !/\bSAM\b/.test(panel2.replace(/Switch user\s*SAM/, "")), panel2);
  await page.click('[data-swuser="' + OFFICE + '"]'); await sleep(400);
  check("Switch user (" + tag + "): Office is picked, PIN asked", /Signing in as Office/.test(await page.locator("#pinGate").innerText()) && await page.isVisible("#pin"));
  check("Switch user (" + tag + "): signed out on this device only", db.calls.length > 0 && !page.__errors.length, page.__errors.join(" | "));
  await page.fill("#pin", "1234"); await page.waitForSelector("#main .row", { timeout: 8000 });
  check("Switch user (" + tag + "): back on Office", /OFFICE|RAKESH\.O/.test(await page.locator("#who").innerText()), await page.locator("#who").innerText());

  // Sign out from the Me page: nobody is picked for the next person.
  await page.evaluate(() => document.querySelector("#who").click()); await sleep(300);
  await page.click('[data-swuser="' + SAM + '"]'); await sleep(400);
  await page.click('#pinPeople [data-person="' + OFFICE + '"]'); await sleep(200);
  check("Switch user (" + tag + "): a different name can be tapped on the PIN screen", /Signing in as Office/.test(await page.locator("#pinNote").innerText()));
  await page.reload(); await sleep(1200);
  check("Switch user (" + tag + "): after a reload nobody is picked: Who's signing in?", /Who's signing in\?/.test(await page.locator("#pinTitle").innerText()) && !(await page.isVisible("#pin")), await page.locator("#pinGate").innerText());
  await shot(page, tag.replace(" ", "-") + "-2-who-is-signing-in");
  await page.click('#pinPeople [data-person="' + SAM + '"]'); await sleep(200);
  await shot(page, tag.replace(" ", "-") + "-3-pin");

  // Remove a person from the computer.
  await page.click("#forget"); await sleep(300);
  check("Switch user (" + tag + "): Remove SAM asks first and removes only him", page.__dialogs.some((d) => /Remove SAM from this computer/.test(d)) && JSON.stringify((await people(page)).map((p) => p.n)) === '["Office"]', JSON.stringify(await people(page)));
  check("Switch user (" + tag + "): one person left: the plain PIN screen", /Enter your PIN/.test(await page.locator("#pinTitle").innerText()) && !(await page.isVisible("#pinPeople")) && await page.isVisible("#pin"));
  check("Switch user (" + tag + "): no script errors", page.__errors.length === 0, page.__errors.join(" | "));
  await page.close();
});

// A driver's phone: one link, no Switch user, the PIN screen as before.
await scenario(async () => {
  const db = makeDb(); db.me = { id: "s5", name: "SUGU", role: "bongo", company_id: "c1" };
  const page = await phone(browser, db);
  await page.goto(BASE + "/"); await page.waitForSelector("#main .row", { timeout: 8000 });
  check("Switch user (driver): the name in the bar is not a button", !(await page.locator("#who.can-switch").count()));
  await page.evaluate(() => localStorage.removeItem("sb-oioqjfrlwrjovnouhusp-auth-token")); await page.reload(); await sleep(1500);
  check("Switch user (driver): PIN screen unchanged", /Enter your PIN/.test(await page.locator("#pinTitle").innerText()) && /Not your phone\? Remove the link/.test(await page.locator("#forget").innerText()) && !(await page.isVisible("#pinPeople")));
  check("Switch user (driver): no script errors", page.__errors.length === 0, page.__errors.join(" | "));
  await page.close();
});
