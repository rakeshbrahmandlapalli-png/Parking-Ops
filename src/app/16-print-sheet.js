  // ── Print sheet (user, 30 Dec) ─────────────
  // TakeOff's pre-printed APL Meet & Greet sheets: the booking is printed onto
  // the stock from the car panel. Step 3 on the stock says "Level 3"; it should
  // be "Level 0", so the print puts a black box with "Level 0" in white over it. Where
  // each thing goes is in mm from the left edge and the top of the page, kept
  // on this computer (each printer feeds a little differently): calibrate once
  // on a test copy. No database change.
  var PRINT_STOCK = {
    takeoff: {
      // Top half (the office copy) and the customer's half below the fold.
      // Each value's left end and the line it sits on (its baseline), in mm, on its label's row.
      // Measured from a flat scan of the sheet and a photo of the booking site's print on it
      // (30 Dec: that print lands Agent Ref, Telephone and most of the customer's half on the lines).
      // 31 Dec: two real prints sat the customer half (below the fold) up to 2 mm high, lines through the text; moved down.
      fields: [
        ["from", "Booking From", 51, 17.8], ["drop", "Drop Time", 51, 29.2], ["ref", "Agent Ref", 51, 67.7], ["name", "Client Name", 51, 82.4], ["tel", "Telephone", 51, 89.8],
        ["note", "Notes", 32, 139],
        // 31 Dec: a real print sat this column about 1.5 mm high (BMW X3 BLACK on the line), so it moved down;
        // the booking's one vehicle line is split into make, model and colour (it ran off the page on Car Make).
        ["to", "Booking To", 161, 19], ["collect", "Collection Time", 161, 30.4], ["flight", "Flight No", 161, 42.1], ["reg", "Car Reg", 161, 61.6],
        ["make", "Car Make", 161, 68.9], ["model", "Car Model", 161, 76], ["colour", "Car Colour", 161, 83],
        ["from2", "Booking from (customer)", 51, 160], ["drop2", "Drop off time (customer)", 51, 166.7], ["to2", "Booking to (customer)", 51, 178.3],
        ["collect2", "Collection time (customer)", 51, 185.5], ["ref2", "Our ref (customer)", 51, 204.3], ["aref2", "Agent Ref (customer)", 51, 217.2],
        ["name2", "Client Name (customer)", 51, 230.0], ["tel2", "Telephone (customer)", 51, 236.4],
        // From the booking list (setup 153, saved by each import): Agent, Booking Date, Valet Type, Outstanding Balance.
        ["agent", "Agent", 51, 61], ["booked", "Booking Date", 51, 75.7], ["valet", "Valet Type", 51, 116.6], ["bal", "Outstanding Balance", 53, 127],
        ["agent2", "Agent (customer)", 51, 210.8], ["booked2", "Booking Date (customer)", 51, 223.4], ["valet2", "Valet Type (customer)", 51, 254.1], ["bal2", "Outstanding Balance (customer)", 53, 259.2]
      ],
      // Valet Type as the booking site prints it: these agents' customers pay to leave, the rest don't.
      paidAgents: /^L4P/i, valetPaid: "PAID", valetFree: "FREE up to 15 mins",
      // "Level 3" in Step 3 ("…inside the Multi-Storey Car Park, Level 3").
      cover: { x: 139.3, y: 243.3, w: 11.6, h: 4.4, pt: 10, text: "Level 0" },
      // 14 pt like the booking site's print (16 was tried 30 Dec; the user preferred 14), the reg in bold.
      pt: 14, bold: { reg: 1, ref2: 1 }
    }
  };
  var PRINT_KEY = "takeoff_print_sheet";
  function printStock() { return S.company && !S.platform && PRINT_STOCK[S.company.slug] || null; }
  function canPrintSheet(r) { return !!(printStock() && r && !r.removed_at && (can("import") || can("intake"))); }
  // This computer's settings over the stock's own.
  function printCfg() {
    var st = printStock(), saved = {};
    try { saved = JSON.parse(localStorage.getItem(PRINT_KEY) || "{}") || {}; } catch (e) { saved = {}; }
    var pos = {}; st.fields.forEach(function (f) { var p = (saved.fields || {})[f[0]]; pos[f[0]] = p && isFinite(p[0]) && isFinite(p[1]) ? [+p[0], +p[1]] : [f[2], f[3]]; });
    var c = Object.assign({}, st.cover, saved.cover || {});
    return { dx: +saved.dx || 0, dy: +saved.dy || 0, k: +saved.k || 100, pt: +saved.size || st.pt, cover: saved.coverOn !== false, box: c, pos: pos };
  }
  function printSave(cfg) {
    var st = printStock(), fields = {};
    st.fields.forEach(function (f) { var p = cfg.pos[f[0]]; if (p[0] !== f[2] || p[1] !== f[3]) fields[f[0]] = p; });
    var cover = {}; ["x", "y", "w", "h", "pt", "text"].forEach(function (k) { if (cfg.box[k] !== st.cover[k]) cover[k] = cfg.box[k]; });
    localStorage.setItem(PRINT_KEY, JSON.stringify({ dx: cfg.dx, dy: cfg.dy, k: cfg.k, size: cfg.pt !== st.pt ? cfg.pt : undefined, coverOn: cfg.cover, cover: cover, fields: fields }));
  }
  function printDate(ts) { if (!ts) return ""; var k = londonParts(new Date(ts)).key.split("-"); return k[2] + "-" + k[1] + "-" + k[0]; }
  // Agent, booking date and payment status by reference, read when the print panel opens (setup 153).
  var PRINT_EXTRA = {};
  // Return flights by reference: the import puts them on the DROPS car only, so a PICKS car's print looks there.
  var PRINT_FLIGHT = {};
  function printFlight(r) { var own = r.flight && r.flight !== "NO FLIGHT" ? r.flight : ""; return own || PRINT_FLIGHT[r.ref] || ""; }
  async function loadPrintFlights(cars) {
    var refs = cars.filter(function (r) { return r.ref && (!r.flight || r.flight === "NO FLIGHT"); }).map(function (r) { return r.ref; }).filter(function (x, i, a) { return a.indexOf(x) === i; });
    for (var i = 0; i < refs.length; i += 100) {
      var part = refs.slice(i, i + 100), res = await sb.from("bookings").select("ref, flight").in("ref", part).is("removed_at", null);
      if (res.error) return;
      part.forEach(function (ref) { delete PRINT_FLIGHT[ref]; });
      (res.data || []).forEach(function (x) { if (x.flight && x.flight !== "NO FLIGHT") PRINT_FLIGHT[x.ref] = x.flight; });
    }
  }
  function loadPrintExtra(r) {
    if (!r || !r.ref) return;
    loadPrintFlights([r]);
    if (PRINT_EXTRA[r.ref]) return;
    PRINT_EXTRA[r.ref] = { loading: true };
    sb.from("booking_extras").select("agent, booked, pay").eq("ref", r.ref).limit(1).then(function (res) {
      PRINT_EXTRA[r.ref] = res && !res.error && res.data && res.data[0] ? res.data[0] : { none: true };
      var el = $("prExtra"); if (el) el.textContent = printExtraLine(r);
    }, function () { PRINT_EXTRA[r.ref] = { none: true }; });
  }
  function printExtras(r) {
    var st = printStock(), x = r && PRINT_EXTRA[r.ref] || {}, agent = String(x.agent || "").trim(), pay = String(x.pay || "").trim();
    var booked = x.booked ? String(x.booked).slice(0, 10).split("-").reverse().join("-") : "";
    return { agent: agent, booked: booked, valet: agent ? (st.paidAgents.test(agent) ? st.valetPaid : st.valetFree) : "",
      bal: pay ? (/success|paid/i.test(pay) ? "paid" : pay.toLowerCase()) : "" };
  }
  function printExtraLine(r) {
    var x = PRINT_EXTRA[r.ref] || {}, e = printExtras(r);
    if (x.loading) return "";
    if (!e.agent && !e.booked && !e.bal) return "No agent or booking date yet: they come with the next import.";
    return [e.agent && "Agent " + e.agent, e.booked && "Booked " + e.booked, e.valet, e.bal].filter(Boolean).join(" · ");
  }
  // "BMW X3 BLACK" -> ["BMW", "X3", "BLACK"]: the make (two-word makes kept), a colour at the end, the rest the model.
  var CAR_COLOUR = /\s+((?:(?:DARK|LIGHT|MET(?:ALLIC)?|PEARL|MATT?E?)\s+)*(?:BLACK|WHITE|SILVER|GREY|GRAY|BLUE|RED|GREEN|YELLOW|ORANGE|BROWN|BEIGE|GOLD|PURPLE|MAROON|BRONZE|NAVY|CREAM|PINK|BURGUNDY|CHAMPAGNE|TURQUOISE)(?:\s+(?:METALLIC|MET|PEARL))?)$/i;
  function splitCar(m) {
    var s = String(m || "").replace(/\s+/g, " ").trim(), make = makeOnly(s);
    if (!make) return ["", "", ""];
    var rest = s.slice(make.length).trim(), c = (" " + rest).match(CAR_COLOUR), colour = c ? c[1] : "";
    if (c) rest = (" " + rest).slice(0, c.index).trim();
    return [make, rest, colour];
  }
  // What goes on each line: the booking, and the booking list's agent, date and payment (no model or colour).
  function printValues(r) {
    var v = { from: printDate(r.drop_at), drop: hhmm(r.drop_at), to: printDate(r.return_at), collect: hhmm(r.return_at),
      flight: printFlight(r), ref: r.ref || "", name: r.name || "", tel: r.phone ? phoneLabel(r.phone) : "",
      reg: r.reg || "", note: String(r.note || "").replace(/\s+/g, " ").slice(0, 60) };
    var car = splitCar(r.make); v.make = car[0]; v.model = car[1]; v.colour = car[2];
    v.from2 = v.from; v.drop2 = v.drop; v.to2 = v.to; v.collect2 = v.collect; v.ref2 = v.reg; v.aref2 = v.ref; v.name2 = v.name; v.tel2 = v.tel;
    var e = printExtras(r);
    v.agent = v.agent2 = e.agent; v.booked = v.booked2 = e.booked; v.valet = v.valet2 = e.valet; v.bal = v.bal2 = e.bal;
    return v;
  }
  // The page as a PDF, like the booking site's own print (TCPDF, Helvetica 14): a PDF prints at its
  // real size where a web page is often shrunk to fit (the 30 Dec test print came out at about 97.5%).
  // A4 in points, the origin at the bottom left. test = each value's name in red on its line and a mm ruler.
  var PT = 72 / 25.4;
  // Helvetica widths (1/1000 em), for centring Level 0 in its box; anything else counts as 556.
  var HELV_W = { " ": 278, "0": 556, "1": 556, "2": 556, "3": 556, "4": 556, "5": 556, "6": 556, "7": 556, "8": 556, "9": 556, L: 556, e: 556, v: 500, l: 222, i: 222, r: 333, s: 500, a: 556, o: 556, n: 556, t: 278, u: 556, E: 667, G: 778, V: 667, O: 778, R: 722, F: 611, T: 611 };
  function helvWidth(t, pt) { var w = 0; for (var i = 0; i < t.length; i++) w += HELV_W[t[i]] || 556; return w / 1000 * pt; }
  // Bolder guess for capitals (most are 667-778 wide), for fitting a value on its line.
  function capsWidth(t, pt) { var w = 0; for (var i = 0; i < t.length; i++) { var ch = t[i]; w += /[A-Z]/.test(ch) && !HELV_W[ch] ? 700 : (HELV_W[ch] || 556); } return w / 1000 * pt; }
  // A PDF string: Latin-1 only, brackets and backslashes escaped.
  function pdfStr(t) { return "(" + String(t).replace(/[^\x20-\x7e\xa0-\xff]/g, "?").replace(/([()\\])/g, "\\$1") + ")"; }
  // One page's drawing: the booking (or the test names) and the Level 0 box.
  function printPage(r, cfg, mode) {
    var st = printStock(), b = cfg.box, v = r ? printValues(r) : {}, test = mode === "test", k = (cfg.k || 100) / 100, ops = [];
    // A scale over 100 makes up for a print shrunk about the page's middle; then the moves.
    function X(mm) { return ((105 + (mm - 105) * k + cfg.dx) * PT).toFixed(2); }
    function Y(mm) { return (841.89 - (148.5 + (mm - 148.5) * k + cfg.dy) * PT).toFixed(2); }
    function text(x, y, t, pt, grey, f) { ops.push((grey || "0") + " g BT /" + (f || "F1") + " " + (pt * k).toFixed(2) + " Tf " + X(x) + " " + Y(y) + " Td " + pdfStr(t) + " Tj ET"); }
    if (mode !== "cover") st.fields.forEach(function (f) {
      var t = test ? f[1] : v[f[0]], p = cfg.pos[f[0]]; if (!t) return;
      if (test) ops.push("1 0 0 RG 0.5 w " + X(p[0]) + " " + Y(p[1]) + " m " + X(p[0] + 30) + " " + Y(p[1]) + " l S"), ops.push("1 0 0 rg BT /F1 " + (cfg.pt * k).toFixed(2) + " Tf " + X(p[0]) + " " + Y(p[1]) + " Td " + pdfStr(t) + " Tj ET");
      else {
        // A long model stops at the line's end (about 200 mm): smaller type down to 9 pt, then cut.
        var pt = cfg.pt, room = 200 - p[0], wide = function (q) { return capsWidth(t, q) / PT; };
        if (room > 20 && wide(pt) > room) { pt = Math.max(9, pt * room / wide(pt)); while (t.length > 1 && wide(pt) > room) t = t.slice(0, -1); }
        text(p[0], p[1], t, pt, "", st.bold && st.bold[f[0]] ? "F2" : "");
      }
    });
    // A printer has no white ink, so a white box can't hide "Level 3": a black box with Level 0 in white does.
    if (cfg.cover || mode === "cover") {
      ops.push("0 g " + X(b.x) + " " + Y(b.y + b.h) + " " + (b.w * k * PT).toFixed(2) + " " + (b.h * k * PT).toFixed(2) + " re f");
      var tw = helvWidth(b.text, b.pt) / PT, cap = b.pt * 0.718 / PT;
      text(b.x + (b.w - tw) / 2, b.y + (b.h + cap) / 2, b.text, b.pt, "1");
    }
    if (test) for (var i = 10; i <= 290; i += 10) { ops.push("1 0 0 RG 0.3 w " + X(0) + " " + Y(i) + " m " + X(8) + " " + Y(i) + " l S"); ops.push("1 0 0 rg BT /F1 6 Tf " + X(1) + " " + Y(i - 0.8) + " Td " + pdfStr(i) + " Tj ET"); }
    return ops.join("\n");
  }
  // The PDF: one page per drawing (Print all puts every car of a PICKS day in one file).
  function printPdf(r, cfg, mode) { return printDoc([printPage(r, cfg, mode)]); }
  function printDoc(bodies) {
    var n = bodies.length, font = 3 + 2 * n, bold = font + 1, kids = [], objs = ["<< /Type /Catalog /Pages 2 0 R >>", ""];
    bodies.forEach(function (body, i) {
      var pg = 3 + 2 * i; kids.push(pg + " 0 R");
      objs.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.276 841.89] /Resources << /Font << /F1 " + font + " 0 R /F2 " + bold + " 0 R >> >> /Contents " + (pg + 1) + " 0 R >>");
      objs.push("<< /Length " + body.length + " >>\nstream\n" + body + "\nendstream");
    });
    objs[1] = "<< /Type /Pages /Kids [" + kids.join(" ") + "] /Count " + n + " >>";
    objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    var out = "%PDF-1.4\n", at = [];
    objs.forEach(function (o, i) { at.push(out.length); out += (i + 1) + " 0 obj\n" + o + "\nendobj\n"; });
    var xref = out.length;
    out += "xref\n0 " + (objs.length + 1) + "\n0000000000 65535 f \n" + at.map(function (n) { return String(n).padStart(10, "0") + " 00000 n \n"; }).join("") +
      "trailer\n<< /Size " + (objs.length + 1) + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n";
    return out;
  }
  // Opens the PDF to print, as the booking site's print did; a blocked window downloads it instead.
  function printSheet(r, mode, ready, file, win) {
    var pdf = ready || printPdf(r, printCfg(), mode), bytes = new Uint8Array(pdf.length);
    for (var i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i) & 255;
    var url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    var w = win || window.open(url, "_blank");
    if (win) { try { win.location.href = url; } catch (e) { w = null; } }
    if (!w) { var a = document.createElement("a"); a.href = url; a.download = file || (r && r.reg || "sheet") + "-sheet.pdf"; document.body.appendChild(a); a.click(); a.remove(); }
    setTimeout(function () { URL.revokeObjectURL(url); }, 120000);
  }
  // In the car panel: the button, and the positions to line it up.
  function printLinkHtml(r) { return canPrintSheet(r) ? '<button type="button" class="link prsheet" data-printsheet>Print sheet</button>' : ""; }
  function openPrintPanel(r) {
    var c = printCfg(), st = printStock();
    function num(id, val, word) { return '<label class="prn"><span>' + esc(word) + '</span><input id="' + id + '" type="number" step="0.5" inputmode="decimal" value="' + esc(val) + '"></label>'; }
    var fields = st.fields.map(function (f) { return '<div class="prrow"><span>' + esc(f[1]) + "</span>" + num("prx_" + f[0], c.pos[f[0]][0], "Left") + num("pry_" + f[0], c.pos[f[0]][1], "Top") + "</div>"; }).join("");
    loadPrintExtra(r);
    $("panelBody").innerHTML = '<h2 id="panelTitle">Print sheet</h2><p class="sub">' + esc(r.reg || "NO REG") + " · " + esc(r.name || "") + "</p>" +
      '<p class="hint" id="prExtra">' + esc(printExtraLine(r)) + "</p>" +
      '<div class="prsheet-p">' +
      '<label class="prcheck"><input type="checkbox" id="prCover"' + (c.cover ? " checked" : "") + "> Print Level 0 over Level 3</label>" +
      '<div class="pbtns"><button type="button" class="save" data-printgo>Print</button></div>' +
      '<details class="prmore"><summary>Line up the print (mm, this computer)</summary>' +
      '<p class="hint">Measured from the left edge and the top of the page; Top is the line the text sits on. Print a test on plain paper, hold it over a sheet and adjust. Print at 100% (Actual size); if it still comes out small, raise Scale.</p>' +
      '<div class="prrow"><span>Move everything</span>' + num("prDx", c.dx, "Right") + num("prDy", c.dy, "Down") + "</div>" +
      '<div class="prrow"><span>Text size (pt), scale (%)</span>' + num("prPt", c.pt, "Size") + num("prK", c.k, "Scale") + "</div>" +
      '<div class="prrow"><span>Level 0 box</span>' + num("prBx", c.box.x, "Left") + num("prBy", c.box.y, "Top") + "</div>" +
      '<div class="prrow"><span></span>' + num("prBw", c.box.w, "Width") + num("prBh", c.box.h, "Height") + "</div>" +
      '<div class="prrow"><span></span>' + num("prBpt", c.box.pt, "Size (pt)") + "</div>" + fields +
      '<div class="pbtns"><button type="button" data-printtest>Print test</button><button type="button" data-printcover>Print Level 0 only</button><button type="button" data-printreset>Reset</button></div></details>' +
      '</div><div class="pbtns"><button type="button" data-backcar>Back</button></div>';
  }
  // What's typed in the panel, saved on this computer before printing.
  function printRead() {
    var c = printCfg(), st = printStock();
    function n(id, d) { var el = $(id); var x = el ? parseFloat(el.value) : NaN; return isFinite(x) ? x : d; }
    c.cover = !!($("prCover") && $("prCover").checked);
    c.dx = n("prDx", c.dx); c.dy = n("prDy", c.dy); c.pt = Math.max(5, Math.min(20, n("prPt", c.pt))); c.k = Math.max(80, Math.min(120, n("prK", c.k)));
    c.box = Object.assign({}, c.box, { x: n("prBx", c.box.x), y: n("prBy", c.box.y), w: Math.max(1, n("prBw", c.box.w)), h: Math.max(1, n("prBh", c.box.h)), pt: Math.max(5, Math.min(30, n("prBpt", c.box.pt))) });
    st.fields.forEach(function (f) { c.pos[f[0]] = [n("prx_" + f[0], c.pos[f[0]][0]), n("pry_" + f[0], c.pos[f[0]][1])]; });
    printSave(c);
  }
  function printTap(r, t) {
    if (t.dataset.printsheet !== undefined) { openPrintPanel(r); return true; }
    if (t.dataset.printgo !== undefined) { printRead(); printSheet(r, "data"); return true; }
    if (t.dataset.printtest !== undefined) { printRead(); printSheet(r, "test"); return true; }
    if (t.dataset.printcover !== undefined) { printRead(); printSheet(null, "cover"); return true; }
    if (t.dataset.printreset !== undefined) { if (!confirm("Put every position back to the first guess?")) return true; localStorage.removeItem(PRINT_KEY); openPrintPanel(r); return true; }
    return false;
  }
  // Print all (user, 30 Dec: "can I print all the picks at a time … the 31st pick dockets"): every car on the open
  // PICKS sheet in one PDF, a page each, in drop-off order, with this computer's line-up and the Level 0 box.
  function printAllCars() { return (S.rows || []).filter(function (r) { return !r.removed_at; }).slice().sort(function (a, b) { return String(a.drop_at || "").localeCompare(String(b.drop_at || "")) || String(a.reg || "").localeCompare(String(b.reg || "")); }); }
  function canPrintAll(sh) { return !!(sh && sh.kind === "picks" && printStock() && (can("import") || can("intake")) && printAllCars().length); }
  function printAllHtml(sh, icon) { return canPrintAll(sh) ? '<button type="button" data-printall>' + (icon || "") + "<span>Print all sheets (" + printAllCars().length + ")</span></button>" : ""; }
  // The agent, booking date and payment for every car, 100 references a request.
  async function loadPrintExtras(cars) {
    var refs = cars.map(function (r) { return r.ref; }).filter(function (x, i, a) { return x && !PRINT_EXTRA[x] && a.indexOf(x) === i; });
    for (var i = 0; i < refs.length; i += 100) {
      var part = refs.slice(i, i + 100), res = await sb.from("booking_extras").select("ref, agent, booked, pay").in("ref", part);
      if (res.error) return;
      part.forEach(function (ref) { PRINT_EXTRA[ref] = { none: true }; });
      (res.data || []).forEach(function (x) { PRINT_EXTRA[x.ref] = x; });
    }
  }
  async function printAll(btn) {
    var sh = sheet(), cars = printAllCars(); if (!canPrintAll(sh)) return;
    if (!confirm("Print " + cars.length + " sheets for " + sheetLabel(sh) + "?\n\nOne PDF, a page for each car, in drop-off order.")) return;
    // The window opens now, while the tap still counts, and gets the PDF once the details are read.
    var win = window.open("", "_blank");
    if (btn) btn.disabled = true;
    try {
      await loadPrintExtras(cars);
      await loadPrintFlights(cars);
      var cfg = printCfg();
      printSheet(null, "data", printDoc(cars.map(function (r) { return printPage(r, cfg, "data"); })), "picks-" + sh.day + "-sheets.pdf", win);
    } catch (e) { if (win) win.close(); toast("Couldn't make the sheets: " + (e && e.message || e), true); }
    finally { if (btn) btn.disabled = false; }
  }
