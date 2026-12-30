  // ── sign-in ───────────────────────────────
  var linkFromHash = (location.hash.match(/^#t=([A-Za-z0-9_-]{32,64})$/) || [])[1];
  if (linkFromHash) {
    try { localStorage.setItem(LINK_KEY, linkFromHash); } catch (e) {}
    history.replaceState(null, "", location.pathname);
  }

  // ── several people on one computer (the office PC, 27 Dec) ──
  // Each person signs in with their own link and PIN. The links opened or pasted
  // here stay on this device with the person's name, so Switch user is: tap your
  // name, type your PIN. Nobody is picked for you, and nobody can use a name
  // without its PIN. A phone with one link works as before.
  var PEOPLE_KEY = "takeoff_people";
  function people() {
    try { var l = JSON.parse(localStorage.getItem(PEOPLE_KEY) || "[]"); return Array.isArray(l) ? l.filter(function (p) { return p && /^[A-Za-z0-9_-]{32,64}$/.test(p.t); }) : []; } catch (e) { return []; }
  }
  function savePeople(l) { try { localStorage.setItem(PEOPLE_KEY, JSON.stringify(l)); } catch (e) {} }
  // A name from the sign-in replaces an older link with the same name (a reset link: the old one is dead).
  function rememberPerson(t, n) {
    if (!/^[A-Za-z0-9_-]{32,64}$/.test(t || "")) return;
    var l = people(), hit = l.filter(function (p) { return p.t === t; })[0];
    if (n) l = l.filter(function (p) { return p.t === t || String(p.n).toUpperCase() !== String(n).toUpperCase(); });
    if (hit) { if (n) hit.n = n; } else l.push({ t: t, n: n || "" });
    savePeople(l);
  }
  function forgetPerson(t) {
    savePeople(people().filter(function (p) { return p.t !== t; }));
    if (storedLink() === t) { try { localStorage.removeItem(LINK_KEY); } catch (e) {} }
  }
  function personName(p) { return p.n || "New person"; }
  function manyPeople() { return people().length > 1; }
  // Phones from before 27 Dec have just the one link.
  rememberPerson(storedLink(), "");
  if (linkFromHash) S.chosen = linkFromHash;

  async function start() {
    brandFromServer(location.hostname);
    var setupHash = location.hash.match(/^#setup(?:=([a-z0-9-]{1,60}))?$/);
    if (setupHash) {
      S.setupCompany = setupHash[1] || "";
      brandFromServer(S.setupCompany || location.hostname);
      only("setupGate"); $("setupName").focus(); return;
    }
    var session = (await sb.auth.getSession()).data.session;
    // A new personal link on a phone signed in as someone else: that person signs out.
    if (session && linkFromHash) { await sb.auth.signOut(); session = null; }
    if (session) return loadApp();
    showSignIn();
  }
  function storedLink() { try { return localStorage.getItem(LINK_KEY) || ""; } catch (e) { return ""; } }
  // The link the PIN is for: the name tapped on a shared computer, else this phone's link.
  function signInLink() { return manyPeople() ? (S.chosen || "") : storedLink(); }
  function showSignIn(message) {
    if (!storedLink() && people().length) { try { localStorage.setItem(LINK_KEY, people()[0].t); } catch (e) {} }
    show("linkBack", people().length > 0);
    if (!storedLink()) return only("noLink");
    only("pinGate"); $("pinErr").textContent = message || ""; $("pin").value = "";
    drawPeople();
  }
  function drawPeople() {
    var many = manyPeople(), l = people(), chosen = many ? l.filter(function (p) { return p.t === S.chosen; })[0] : null;
    $("pinPeople").innerHTML = many ? l.map(function (p) {
      var on = chosen && p.t === chosen.t;
      return '<button type="button" class="btn ghost' + (on ? " on" : "") + '" data-person="' + esc(p.t) + '" aria-pressed="' + !!on + '">' + esc(personName(p)) + "</button>";
    }).join("") + '<button type="button" class="link" data-addperson>+ Add a person</button>' : "";
    show("pinPeople", many);
    var ready = !many || !!chosen;
    $("pinTitle").textContent = many && !chosen ? "Who's signing in?" : "Enter your PIN";
    $("pinNote").textContent = many ? (chosen ? "Signing in as " + personName(chosen) + "." : "Tap your name, then type your PIN.") : "The 4 numbers the office gave you with your link.";
    show("pin", ready); show("pinGo", ready);
    $("forget").textContent = many ? (chosen ? "Remove " + personName(chosen) + " from this computer" : "") : "Not your phone? Remove the link";
    show("forget", !many || !!chosen);
    if (ready) $("pin").focus();
  }
  $("pinPeople").addEventListener("click", function (e) {
    var b = e.target.closest("button"); if (!b) return;
    if (b.dataset.addperson !== undefined) { $("pinErr").textContent = ""; only("noLink"); show("linkBack", true); $("linkPaste").focus(); return; }
    if (b.dataset.person) { S.chosen = b.dataset.person; $("pinErr").textContent = ""; $("pin").value = ""; drawPeople(); }
  });
  $("linkBack").addEventListener("click", function () { $("linkErr").textContent = ""; showSignIn(); });

  $("pinForm").addEventListener("submit", async function (e) {
    e.preventDefault();
    var pin = $("pin").value.trim();
    if (!/^\d{4}$/.test(pin)) { $("pinErr").textContent = "Enter your 4-digit PIN."; return; }
    $("pinGo").disabled = true; $("pinErr").textContent = "";
    try {
      var token = signInLink();
      if (!token) { $("pinErr").textContent = "Tap your name first."; return; }
      var r = await callFunction("staff-login", { token: token, pin: pin }, false);
      var v = await sb.auth.verifyOtp({ type: "magiclink", token_hash: r.token_hash });
      if (v.error) throw v.error;
      try { localStorage.setItem(LINK_KEY, token); } catch (e) {}
      rememberPerson(token, r.name || ""); S.chosen = "";
      await loadApp();
    } catch (err) { $("pinErr").textContent = err.message || String(err); $("pin").value = ""; }
    finally { $("pinGo").disabled = false; }
  });
  document.addEventListener("input", function (e) { if (e.target && e.target.id === "handoverText") S.handoverDraft = e.target.value; });
  $("pin").addEventListener("input", function () { if (/^\d{4}$/.test(this.value)) $("pinForm").requestSubmit(); });
  // The Home Screen app on an iPhone keeps its own storage, so a link opened in
  // Safari never reaches it. Accepts the whole link, a message containing it, or
  // just the code after "#t=".
  function linkFromPaste(text) {
    var s = String(text || "").trim();
    var m = s.match(/[#&?]t=([A-Za-z0-9_-]{32,64})/) || s.match(/^([A-Za-z0-9_-]{32,64})$/);
    return m ? m[1] : "";
  }
  $("linkForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var token = linkFromPaste($("linkPaste").value);
    if (!token) { $("linkErr").textContent = "That isn't a " + brandName() + " link. Copy the whole link the office sent you."; return; }
    try { localStorage.setItem(LINK_KEY, token); } catch (err) { $("linkErr").textContent = "This phone won't let " + brandName() + " save your link. Turn off private browsing and try again."; return; }
    rememberPerson(token, ""); S.chosen = token;
    $("linkErr").textContent = ""; $("linkPaste").value = "";
    showSignIn();
  });
  $("forget").addEventListener("click", function () {
    if (manyPeople()) {
      var p = people().filter(function (x) { return x.t === S.chosen; })[0]; if (!p) return;
      if (!confirm("Remove " + personName(p) + " from this computer? They'll need their link to sign in here again.")) return;
      forgetPerson(p.t); S.chosen = ""; return showSignIn();
    }
    if (!confirm("Remove your " + brandName() + " link from this phone? You'll need the office to send it again.")) return;
    forgetPerson(storedLink());
    try { localStorage.removeItem(LINK_KEY); localStorage.removeItem(BRAND_KEY); } catch (e) {}
    only("noLink"); show("linkBack", false);
  });

  $("setupForm").addEventListener("submit", async function (e) {
    e.preventDefault();
    var name = $("setupName").value.trim(), code = $("setupCode").value;
    if (!name || !code) { $("setupErr").textContent = "Enter your name and the setup code."; return; }
    $("setupGo").disabled = true; $("setupErr").textContent = "";
    try {
      // "#setup" sets up the default company; "#setup=<slug>" sets up that
      // company. One app, so the first owner of each has to say which.
      var slug = (S.setupCompany || "").trim();
      var r = await callFunction("manage-staff", { action: "setup", code: code, name: name,
        company: slug || "takeoff", app_url: location.origin + "/" }, false);
      $("setupDone").innerHTML = issuedHtml(r) + '<a class="btn brand" href="' + esc(r.link) + '">Sign in on this device</a>';
      show("setupDone", true); $("setupGo").classList.add("hidden");
    } catch (err) { $("setupErr").textContent = err.message; }
    finally { $("setupGo").disabled = false; }
  });

  sb.auth.onAuthStateChange(function (event) {
    if (event === "SIGNED_OUT" && S.me) { S.me = null; teardown(); showSignIn("You've been signed out. Enter your PIN to sign in again."); }
  });

  // ── loading ───────────────────────────────
  var channel = null;
  async function loadApp() {
    try { await loadAppInner(); } catch (err) { oopsLog(err); bootTrouble(); }
  }
  // Loading went wrong somewhere: never a blank page, always a way back in.
  function bootTrouble() {
    if (S.me && !$("app").classList.contains("hidden")) return;
    only("boot");
    $("boot").innerHTML = "Something went wrong while loading. Check your signal and try again.<br><br>";
    var again = document.createElement("button"); again.className = "btn"; again.textContent = "Try again";
    again.onclick = function () { location.reload(); }; $("boot").appendChild(again);
  }
  async function loadAppInner(quiet) {
    if (!quiet) { only("boot"); $("boot").textContent = "Loading…"; }
    var me = await sb.rpc("me");
    if (me.error) {
      // Only a real sign-in problem signs out. Anything else (no signal, the
      // server down) opens the last board this phone had, if there is one.
      if (isAuth(me.error)) { toast(me.error.message, true); await sb.auth.signOut(); return showSignIn(); }
      if (openFromSnap()) return;
      $("boot").innerHTML = (isDown(me) ? "Can't reach the server just now. Check your signal, or it may be down for a few minutes." : "Couldn't load: " + esc(me.error.message)) + "<br><br>";
      var again = document.createElement("button"); again.className = "btn"; again.textContent = "Try again"; again.onclick = loadApp; $("boot").appendChild(again);
      // And by itself: when the phone says it's back online, or every 15 s (saved taps then go through).
      S.bootFailed = true; clearTimeout(S.bootRetry); S.bootRetry = setTimeout(function () { if (S.bootFailed && !S.me) loadApp(); }, 15000);
      return;
    }
    S.bootFailed = false; clearTimeout(S.bootRetry);
    if (!me.data || !me.data.id) {
      // Clock-in access (part 137): a clocked-out person keeps their sign-in
      // so they can open Attendance, and sees nothing else.
      var gate = await sb.rpc("clock_gate_status");
      if (!gate.error && gate.data && gate.data.closed) return clockedOut(gate.data);
      await sb.auth.signOut(); return showSignIn("Your access is switched off. Speak to the office.");
    }
    if (!S.me || S.me.id !== me.data.id || S.me.company_id !== me.data.company_id) resetNotificationCentre();
    S.me = me.data;
    // A saved link without a name yet (phones from before 27 Dec): this is whose it is.
    if (!homeSaved() && people().some(function (p) { return p.t === storedLink() && !p.n; })) rememberPerson(storedLink(), S.me.name);
    sb.rpc("i_am_here").then(function () {}, function () {});
    var res = await Promise.all([
      sb.rpc("my_permissions"),
      sb.from("companies").select("*").eq("id", S.me.company_id).single(),
      sb.from("staff").select("*").order("name"),
      loadSheets(),
      sb.rpc("clock_gate_status")
    ]);
    // Before part 137 is installed the call fails: nobody is gated.
    S.gated = !!(res[4] && !res[4].error && res[4].data && res[4].data.gated);
    // Locked people keep a saved board too, but only while clocked in (clockedOut() wipes it).
    if (S.gated && !S.gatedSince) S.gatedSince = Date.now();
    // The sign-in ended between "me" and the rest (2 Nov, RAIHAN: the server cancelled a sign-in
    // whose old key was used again, and every read came back 401). Not the signal: ask for the PIN.
    if (res.some(function (x) { return x && x.error && (x.status === 401 || isAuth(x.error)); })) {
      S.me = null; snapForget();
      try { await sb.auth.signOut({ scope: "local" }); } catch (e) {}
      return showSignIn("Your sign-in ended. Enter your PIN to sign in again.");
    }
    if (!res[1].data || res.some(function (x) { return x && x.error && isDown(x); })) { if (openFromSnap()) return; throw new Error("Couldn't load the company"); }
    S.offline = false;
    S.perms = res[0].data || {};
    S.company = res[1].data;
    applyBrand(S.company);
    S.staff = {}; (res[2].data || []).forEach(function (p) { S.staff[p.id] = p; });
    // The product owner's own login: no board, just the Clients page.
    S.platform = !!(S.company && S.company.slug === "platform");
    if (S.platform) { try { localStorage.removeItem(HOME_KEY); } catch (e) {} S.view = "clients"; only("app"); render(); return; }
    loadQueue();
    pickDefaultSheet();
    await loadRows();
    subscribe();
    only("app");
    render();
    flush();
    ptResume();
    loadLastDownload();
    startNotificationCentre(); startCallQueue();
  }
  var PICKER_DAYS = 90;
  async function loadSheets() {
    // The picker holds 90 days back and anything imported ahead. Older days
    // are on the Archive screen and are never deleted.
    var r = await sb.from("sheets").select("*").gte("day", addDaysKey(londonParts(new Date()).key, -PICKER_DAYS))
      .order("day", { ascending: false }).order("kind").limit(400);
    if (!r.error) {
      S.sheets = (r.data || []).filter(function (x) { return !x.archived_at; });
      S.handArchived = (r.data || []).filter(function (x) { return x.archived_at; });
      // The clock-in lock switched on while the app was open (31 Oct, SUGU): the
      // server answers with no sheets at all, and the board said "No day sheets yet".
      // Ask whether this person is clocked out, and show that screen instead.
      if (!r.data || !r.data.length) { if (S.me && !S.gateOn && !S.platform) gateCheck(false); }
    }
    return r;
  }
  // The DROPS sheet for the shift running now (it runs to 06:00 next morning).
  function currentShiftKey() {
    var now = londonParts(new Date()), end = (S.company && S.company.drops_day_end || "06:00:00").slice(0, 5);
    return now.time <= end ? addDaysKey(now.key, -1) : now.key;
  }
  // A refresh keeps the sheet that was open; a fresh start of the app opens
  // the current DROPS again.
  function openSheetKey() { return "open_sheet_" + (S.company ? S.company.id : ""); }
  function pickDefaultSheet() {
    if (S.sheetId && sheet()) return;
    var kept = null; try { kept = sessionStorage.getItem(openSheetKey()); } catch (e) {}
    if (kept && S.sheets.some(function (s) { return s.id === kept; })) { S.sheetId = kept; return; }
    var key = currentShiftKey();
    var hit = S.sheets.filter(function (s) { return s.kind === "drops" && s.day === key; })[0] ||
              S.sheets.filter(function (s) { return s.kind === "drops" && s.day <= key; })[0] || S.sheets[0];
    S.sheetId = hit ? hit.id : null;
  }
  // Loads can overlap (waking, signal back, refresh, live updates, a sheet
  // switch). Only the newest one for the sheet on screen may fill the board,
  // so a late answer can never put one sheet's cars under another's name.
  var loadSeq = 0;
  function rowsOrder(sh) { return sh && sh.kind === "picks" ? "drop_at" : "return_at"; }
  function fetchSheetRows(id, sh) {
    return sb.from("bookings").select("*").eq("sheet_id", id).order(rowsOrder(sh), { ascending: true, nullsFirst: false });
  }
  function takeRows(want, r, sh) {
    // A different sheet: the filters picked on the last one don't apply here.
    if (S.rowsSheet !== want) { S.catFilter = ""; S.yardFilter = ""; }
    S.rowsSheet = want;
    S.rows = (r.data || []).filter(function (x) { return !x.removed_at; });
    S.removed = (r.data || []).filter(function (x) { return x.removed_at; });
    loadKeys(want);
    if (sh && sh.kind === "picks") loadPtUnsaved(want);
  }
  async function loadRows() {
    if (!S.sheetId) { S.rows = []; return; }
    var sh = sheet(), want = S.sheetId, seq = ++loadSeq;
    try { if (sh && !sh.archived_at) sessionStorage.setItem(openSheetKey(), want); } catch (e) {}
    var r = await fetchSheetRows(want, sh);
    if (seq !== loadSeq || want !== S.sheetId) return;
    if (r.error) {
      // Keep showing the sheet that's loaded, not another sheet's name over it.
      if (S.rowsSheet && S.rowsSheet !== S.sheetId) S.sheetId = S.rowsSheet;
      toast(isDown(r) ? "The server isn't answering. Still showing what was loaded." : r.error.message, true); return;
    }
    takeRows(want, r, sh);
  }
  // Switching sheets (day picker, Drops | Picks, Choose shift, Archive). The
  // sheet on screen stays untouched until the new one's cars have arrived: in
  // between the board shows only "Loading ...", with no old car to tap. Only
  // the newest request may land; a failure puts the old sheet back.
  // o: { view, stay, q, filter, archive } (what the old entry points set).
  var switchSeq = 0;
  function sheetByIdAny(id, extra) {
    return S.sheets.concat(S.handArchived || [], S.archiveSheet ? [S.archiveSheet] : [], extra ? [extra] : []).filter(function (x) { return x.id === id; })[0] || null;
  }
  function loadingHtml(sw) {
    var sh = sw.sheet;
    return '<div class="msg sheetload" role="status" aria-live="polite" data-loading="' + esc(sw.id) + '">' +
      (sw.failed ? '<b>Couldn\'t load ' + esc(sh ? sheetLabel(sh) : "that sheet") + '.</b><br>' + esc(sw.failed) + '<br><br><button type="button" class="btn brand" data-sheetretry>Try again</button> <button type="button" class="btn ghost" data-sheetback>Back to ' + esc(sw.prevLabel || "the last sheet") + '</button>'
        : 'Loading ' + esc(sh ? sheetLabel(sh) : "the sheet") + "…") + "</div>";
  }
  async function switchSheet(id, o) {
    o = o || {};
    if (!id) return;
    var sh = sheetByIdAny(id, o.archive);
    if (!S.switching && id === S.sheetId && !o.force) return;
    var prev = S.switching ? S.switching.prev : { sheetId: S.sheetId, label: sheet() ? sheetLabel(sheet()) : "" };
    var seq = ++switchSeq;
    // A car open from the old sheet must not stay up under the new one.
    panelRow = null; if ($("panel").open) $("panel").close();
    if ($("shiftPick").open) $("shiftPick").close();
    S.switching = { id: id, sheet: sh, seq: seq, o: o, prev: prev, prevLabel: prev.label, failed: "" };
    render();
    var r;
    try { r = await fetchSheetRows(id, sh); } catch (e) { r = { error: e }; }
    if (seq !== switchSeq || !S.switching) return;          // a newer choice owns the screen
    if (r.error) {
      S.switching.failed = isDown(r) ? "The server isn't answering." : (r.error.message || "Try again.");
      render(); return;
    }
    var stay = !!o.stay;
    if (o.archive) S.archiveSheet = o.archive;
    else if (S.archiveSheet && S.archiveSheet.id !== id) S.archiveSheet = null;   // leaving an archived sheet
    S.switching = null; loadSeq++;
    S.sheetId = id; S.q = o.q || ""; S.boardQueue = o.queue || ""; S.other = null; S.yardFilter = ""; S.catFilter = ""; S.runs = null; S.flTile = "";
    if (o.filter) S.filter = o.filter;
    S.view = stay ? S.view : "board"; if (stay) S.activity = null;
    S.rowsSheet = null;                                      // fresh sheet: filters reset in takeRows
    takeRows(id, r, sh);
    if (sh && !sh.archived_at) { try { sessionStorage.setItem(openSheetKey(), id); } catch (e) {} }
    render(); window.scrollTo(0, 0);
  }
  function sheetRetry() { var w = S.switching; if (w) switchSheet(w.id, Object.assign({}, w.o, { force: true })); }
  function sheetBack() {
    var w = S.switching; if (!w) return;
    switchSeq++; S.switching = null;                         // the old sheet was never touched
    render();
  }
  // PICKS cars whose PT was ticked over 2 hours ago but whose photos aren't
  // saved in the app (database part 51): shown to the office on the row.
  S.ptUnsaved = {};
  async function loadPtUnsaved(sheetId) {
    if (!can("import")) return;
    var u = await sb.rpc("pt_unsaved", { p_sheet: sheetId });
    if (u.error || sheetId !== S.sheetId) return;
    var m = {}; (u.data || []).forEach(function (id) { m[id] = 1; });
    var changed = Object.keys(m).join() !== Object.keys(S.ptUnsaved).join();
    S.ptUnsaved = m;
    if (changed && !$("panel").open) render();
  }
  setInterval(function () { var sh = sheet(); if (S.me && sh && sh.kind === "picks" && document.visibilityState === "visible") loadPtUnsaved(sh.id); }, 10 * 60000);
  function dropRemoved(id) { S.removed = (S.removed || []).filter(function (x) { return x.id !== id; }); }
  // A yard picker open on a row must not be redrawn out from under the finger.
  function yardOpen() { var a = document.activeElement; return !!(a && a.dataset && a.dataset.yard !== undefined); }

  function subscribe() {
    if (channel) sb.removeChannel(channel);
    var ch = channel = sb.channel("bookings-" + S.company.id);
    ch.on("postgres_changes", { event: "*", schema: "public", table: "bookings", filter: "company_id=eq." + S.company.id }, onChange)
      // A new import on any phone shows up in everyone's sheet list.
      .on("postgres_changes", { event: "*", schema: "public", table: "sheets", filter: "company_id=eq." + S.company.id }, function () {
        loadSheets().then(function () { var had = S.sheetId; pickDefaultSheet(); return had === S.sheetId ? null : loadRows(); }).then(function () { if (!$("panel").open && !yardOpen()) render(); });
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "parking_lanes", filter: "company_id=eq." + S.company.id }, laneChanged)
      .on("postgres_changes", { event: "*", schema: "public", table: "parking_positions", filter: "company_id=eq." + S.company.id }, laneChanged)
      .on("postgres_changes", { event: "*", schema: "public", table: "key_check_sessions", filter: "company_id=eq." + S.company.id }, keyChanged)
      .on("postgres_changes", { event: "*", schema: "public", table: "key_check_entries", filter: "company_id=eq." + S.company.id }, keyChanged);
    // A customer calling (part 117): every office phone pops it up. Only with the add-on, so the table is there.
    if (callsAddon()) ch.on("postgres_changes", { event: "*", schema: "public", table: "customer_calls", filter: "company_id=eq." + S.company.id }, function (p) { window.dispatchEvent(new CustomEvent("takeoff:call", { detail: p.new })); });
    if (textsAddon()) ch.on("postgres_changes", { event: "INSERT", schema: "public", table: "customer_sms", filter: "company_id=eq." + S.company.id }, function (p) { if (panelRow && p.new && p.new.booking_id === panelRow.id) carTexts(panelRow); });
    ch.subscribe(function (status) {
        if (ch !== channel) return;   // an old link closing late (after sign-out and back in)
        var was = S.live; S.live = status === "SUBSCRIBED"; renderSync();
        // Back after the live link dropped: changes made meanwhile were missed.
        // A short drop (weak signal) fetches just those; a long one, the sheet.
        if (S.live) loadCallQueue();
        if (S.live && liveLost) {
          if (keyAllowed()) loadKeys(S.sheetId);
          var gone = liveLostAt; liveLost = false;
          (Date.now() - gone < QUICK_BACK ? catchUp(gone - 10000) : loadRows()).then(function () { if (!$("panel").open && !yardOpen()) render(); });
        }
        if (was && !S.live) { liveLost = true; liveLostAt = Date.now(); }
      });
  }
  var liveLost = false, liveLostAt = 0;
  function teardown() { resetCallQueue(); resetNotificationCentre(); resetLanes(); resetTopup(); if (channel) sb.removeChannel(channel); channel = null; liveLost = false; S.rows = []; S.keys = null; keyLoadSeq++; clearTimeout(keyLiveTimer); snapForget(); }

  // ── the last board, kept on the phone ──
  // If the server can't be reached when the app opens, the team still sees the
  // last board this phone loaded and can keep tapping: the taps are saved on
  // the phone and go through when the server answers again. Cleared on sign-out.
  var SNAP_KEY = "takeoff_snap", snapTimer = null;
  function snapSave() {
    if (!S.me || !S.company || S.platform) return;
    clearTimeout(snapTimer);
    snapTimer = setTimeout(function () {
      try {
        localStorage.setItem(SNAP_KEY, JSON.stringify({ v: 1, at: S.offline ? S.offlineAt : new Date().toISOString(), me: S.me, perms: S.perms, company: S.company,
          until: S.gated ? snapUntil() : null,
          staff: S.staff, sheets: S.sheets, handArchived: S.handArchived, sheetId: S.rowsSheet || S.sheetId, rows: S.rows, removed: S.removed }));
      } catch (e) {}
    }, 2000);
  }
  // A locked person's saved board stops opening when the shift can no longer be open:
  // the database closes every shift 14 hours after clock-in (part 140).
  var GATE_SNAP_MS = 14 * 3600000;
  function snapUntil() {
    var a = S.me && attendanceAccess[S.me.id], inAt = a && a.shift && a.shift.clock_in_at ? new Date(a.shift.clock_in_at).getTime() : 0;
    return (inAt || S.gatedSince || Date.now()) + GATE_SNAP_MS;
  }
  function snapForget() { clearTimeout(snapTimer); try { localStorage.removeItem(SNAP_KEY); } catch (e) {} }
  function openFromSnap() {
    var x = null; try { x = JSON.parse(localStorage.getItem(SNAP_KEY) || "null"); } catch (e) {}
    if (!x || !x.me || !x.company || !x.rows) return false;
    if (x.until && Date.now() > x.until) { snapForget(); return false; }
    S.gated = !!x.until;
    S.me = x.me; S.perms = x.perms || {}; S.company = x.company; S.staff = x.staff || {};
    S.sheets = x.sheets || []; S.handArchived = x.handArchived || []; S.sheetId = x.sheetId; S.rowsSheet = x.sheetId;
    S.rows = x.rows; S.removed = x.removed || [];
    S.offline = true; S.offlineAt = x.at; S.live = false;
    try { applyBrand(S.company); } catch (e) {}
    loadQueue(); only("app"); render();
    toast("The server can't be reached. Showing the board from " + hhmm(x.at) + "; taps are saved and go through when it's back.", true);
    clearTimeout(S.reconnect); S.reconnect = setTimeout(reconnect, 15000);
    return true;
  }
  // Offline: try the server every 15 s (then less often); when it answers,
  // load everything fresh and send the saved taps.
  async function reconnect() {
    if (!S.offline) return;
    var me; try { me = await sb.rpc("me"); } catch (e) { me = { error: e }; }
    // An answer with nobody in it (clocked out while offline, or switched off): loading again
    // shows Clocked out or signs out, and wipes the saved board.
    if (me && !me.error) {
      try { await loadAppInner(true); if (!S.offline) toast("Back online. Board up to date."); }
      catch (e) { oopsLog(e); if (S.me) { S.offline = true; renderSync(); clearTimeout(S.reconnect); S.reconnect = setTimeout(reconnect, 20000); } }
      return;
    }
    if (me && me.error && isAuth(me.error)) { S.offline = false; S.me = null; teardown(); await sb.auth.signOut(); return showSignIn(); }
    S.reconnectWait = Math.min(120000, (S.reconnectWait || 10000) * 1.5);
    S.reconnect = setTimeout(reconnect, S.reconnectWait);
  }

  // ── clock in to see the board (part 137) ──
  // Only for people the trial lists. Clocked out: the board, the saved offline
  // copy and every open panel go; what stays is their name and a way to clock in.
  function clockedOut(st) {
    var was = !!S.me;
    S.gateOn = st; S.gated = true; S.gatedSince = 0; attendanceAccess = {};
    if (S.me) { S.me = null; teardown(); }
    snapForget();
    try { $("panel").close(); } catch (e) {}
    S.rows = []; S.removed = []; S.sheets = []; S.handArchived = []; S.staff = {}; S.company = null;
    setMain("", "gate");
    only("boot");
    $("boot").innerHTML = '<div class="gatebox">' + (st.company ? '<p class="gate-co">' + esc(st.company) + "</p>" : "") +
      '<h2>Clocked out</h2><p class="gate-hi">' + esc(st.name ? "Hi " + st.name : "Hi") + '</p><p class="gate-when" id="gateWhen">&nbsp;</p>' +
      (st.attendance ? clockSlideHtml("in") : "") +
      '<p class="gate-note">Customer details stay hidden until you clock in.</p>' +
      '<div class="gate-more"><button class="btn ghost" type="button" id="gateAgain">Check again</button>' +
      '<button class="btn ghost" type="button" id="gateOut">Sign out</button></div></div>';
    $("gateAgain").onclick = function () { gateCheck(true); if (st.attendance) clockLocate(); };
    $("gateOut").onclick = async function () { S.gateOn = null; await sb.auth.signOut(); showSignIn(); };
    gateWhen();
    if (st.attendance) clockLocate();
    if (was) toast("Clocked out. Clock in to see the board again.");
  }
  // When their last shift ended, from Attendance (read-only; nothing shows if it can't be read).
  async function gateWhen() {
    var line = "Not clocked in today.";
    try {
      var uid = ((await sb.auth.getSession()).data.session || {}).user;
      var r = uid ? await sb.from("aero_shifts").select("clock_out_at").eq("user_id", uid.id).not("clock_out_at", "is", null).order("clock_out_at", { ascending: false }).limit(1) : null;
      var out = r && !r.error && r.data && r.data[0] && r.data[0].clock_out_at;
      if (out && londonDay(out) === londonDay(new Date().toISOString())) line = "Clocked out at " + hhmm(out) + " today.";
    } catch (e) {}
    if ($("gateWhen") && S.gateOn) $("gateWhen").textContent = line;
  }
  function londonDay(ts) { return fmt("ymd", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ts)); }
  async function gateCheck(byHand) {
    var r; try { r = await sb.rpc("clock_gate_status"); } catch (e) { r = { error: e }; }
    if (r.error || !r.data) { if (byHand) toast(r.error ? r.error.message || String(r.error) : "Try again.", true); return; }
    if (S.gateOn && !r.data.closed) { S.gateOn = null; return loadApp(); }
    if (S.gateOn && byHand) toast("You're not clocked in yet.", true);
    if (!S.gateOn && S.me && r.data.closed) clockedOut(r.data);
  }
  setInterval(function () { if ((S.gated || S.gateOn) && document.visibilityState === "visible") gateCheck(false); }, 30000);
  document.addEventListener("visibilitychange", function () { if ((S.gated || S.gateOn) && document.visibilityState === "visible") gateCheck(false); });

  var redraw = null;
  function onChange(p) {
    var n = p.new || {}, o = p.old || {}, id = n.id || o.id;
    var idx = S.rows.findIndex(function (r) { return r.id === id; });
    if (p.eventType === "DELETE") { if (idx >= 0) S.rows.splice(idx, 1); dropRemoved(id); }
    else if (n.sheet_id === S.sheetId && n.removed_at) { if (idx >= 0) S.rows.splice(idx, 1); dropRemoved(id); S.removed.push(n); }
    else if (n.sheet_id === S.sheetId) {
      dropRemoved(id);
      if (S.pending[id]) return;                   // our own tap is still saving; its answer wins
      var before = idx >= 0 ? S.rows[idx] : null;
      if (idx >= 0) S.rows[idx] = n; else S.rows.push(n);
      // Flash a row someone else tapped, not every flight-time refresh.
      if (!before || TAP_FIELDS.some(function (k) { return before[k] !== n[k]; })) flashId = id;
    } else if (idx >= 0) S.rows.splice(idx, 1);
    clearTimeout(redraw); redraw = setTimeout(function () { if ((S.view === "board" || S.view === "flights") && !$("panel").open && !yardOpen()) render(); }, 150);
  }
  var flashId = null;
  var TAP_FIELDS = ["yard", "sent_at", "called_at", "called_word", "cleared_at", "clear_word", "intake", "pt_at", "pick_called", "note", "charge_method", "exit_method"];

