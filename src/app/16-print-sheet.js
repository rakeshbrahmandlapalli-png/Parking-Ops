  // ── Print sheet (user, 30 Dec) ─────────────
  // TakeOff's pre-printed APL Meet & Greet sheets: the booking is printed onto
  // the stock from the car panel. Step 3 on the stock says "Level 3"; it should
  // be "Level 0", so the print puts a white box with "Level 0" over it. Where
  // each thing goes is in mm from the left edge and the top of the page, kept
  // on this computer (each printer feeds a little differently): calibrate once
  // on a test copy. No database change.
  var PRINT_STOCK = {
    takeoff: {
      // Top half (the office copy) and the customer's half below the fold.
      // Each value's left end and the line it sits on (its baseline), in mm, on its label's row.
      // Measured from a flat scan of the sheet and a photo of the booking site's print on it
      // (30 Dec: that print lands Agent Ref, Telephone and most of the customer's half on the lines).
      fields: [
        ["from", "Booking From", 51, 17.8], ["drop", "Drop Time", 51, 29.2], ["ref", "Agent Ref", 51, 67.7], ["name", "Client Name", 51, 82.4], ["tel", "Telephone", 51, 89.8],
        ["note", "Notes", 32, 139],
        ["to", "Booking To", 161, 17.5], ["collect", "Collection Time", 161, 28.9], ["flight", "Flight No", 161, 40.6], ["reg", "Car Reg", 161, 60.1], ["make", "Car Make", 161, 67],
        ["from2", "Booking from (customer)", 51, 159], ["drop2", "Drop off time (customer)", 51, 165.7], ["to2", "Booking to (customer)", 51, 177.1],
        ["collect2", "Collection time (customer)", 51, 184.3], ["ref2", "Our ref (customer)", 51, 202.5], ["aref2", "Agent Ref (customer)", 51, 215.4],
        ["name2", "Client Name (customer)", 51, 228.2], ["tel2", "Telephone (customer)", 51, 234.6]
      ],
      // "Level 3" in Step 3 ("…inside the Multi-Storey Car Park, Level 3").
      cover: { x: 139.3, y: 240.8, w: 11.6, h: 4.4, pt: 10, text: "Level 0" },
      pt: 12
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
    return { dx: +saved.dx || 0, dy: +saved.dy || 0, pt: +saved.pt || st.pt, cover: saved.coverOn !== false, box: c, pos: pos };
  }
  function printSave(cfg) {
    var st = printStock(), fields = {};
    st.fields.forEach(function (f) { var p = cfg.pos[f[0]]; if (p[0] !== f[2] || p[1] !== f[3]) fields[f[0]] = p; });
    var cover = {}; ["x", "y", "w", "h", "pt", "text"].forEach(function (k) { if (cfg.box[k] !== st.cover[k]) cover[k] = cfg.box[k]; });
    localStorage.setItem(PRINT_KEY, JSON.stringify({ dx: cfg.dx, dy: cfg.dy, pt: cfg.pt, coverOn: cfg.cover, cover: cover, fields: fields }));
  }
  function printDate(ts) { if (!ts) return ""; var k = londonParts(new Date(ts)).key.split("-"); return k[2] + "-" + k[1] + "-" + k[0]; }
  // What goes on each line: only what the booking has (no agent, model, colour or valet type here).
  function printValues(r) {
    var v = { from: printDate(r.drop_at), drop: hhmm(r.drop_at), to: printDate(r.return_at), collect: hhmm(r.return_at),
      flight: r.flight && r.flight !== "NO FLIGHT" ? r.flight : "", ref: r.ref || "", name: r.name || "", tel: r.phone ? phoneLabel(r.phone) : "",
      reg: r.reg || "", make: /^[-\s.]*$/.test(r.make || "") ? "" : r.make, note: String(r.note || "").replace(/\s+/g, " ").slice(0, 60) };
    v.from2 = v.from; v.drop2 = v.drop; v.to2 = v.to; v.collect2 = v.collect; v.ref2 = v.reg; v.aref2 = v.ref; v.name2 = v.name; v.tel2 = v.tel;
    return v;
  }
  // The page: A4, no margins, everything placed in mm. test = outlines and a mm ruler, to line it up.
  function printHtml(r, cfg, mode) {
    var st = printStock(), b = cfg.box, v = r ? printValues(r) : {}, test = mode === "test";
    function at(x, y) { return "left:" + (x + cfg.dx).toFixed(1) + "mm;top:" + (y + cfg.dy).toFixed(1) + "mm"; }
    var out = "";
    if (mode !== "cover") st.fields.forEach(function (f) {
      var t = test ? f[1] : v[f[0]]; if (!t) return;
      // The positions are the line the text sits on; with line-height 1 that is 0.85 em under the box's top (Arial / Helvetica).
      out += '<div class="f' + (test ? " t" : "") + '" data-f="' + f[0] + '" style="' + at(cfg.pos[f[0]][0], cfg.pos[f[0]][1] - cfg.pt * 0.3528 * 0.85) + '">' + esc(t) + "</div>";
    });
    if (cfg.cover || mode === "cover") out += '<div class="cv' + (test ? " t" : "") + '" style="' + at(b.x, b.y) + ";width:" + b.w + "mm;height:" + b.h + "mm;font-size:" + b.pt + 'pt;line-height:' + b.h + 'mm">' + esc(b.text) + "</div>";
    if (test) for (var i = 0; i <= 290; i += 10) out += '<div class="ru" style="top:' + i + 'mm">' + i + "</div>";
    return "<!DOCTYPE html><html><head><meta charset=utf-8><title>" + esc(r ? (r.reg || "Booking") + " sheet" : "Sheet") + "</title><style>" +
      "@page{size:A4;margin:0}html,body{margin:0;padding:0}body{position:relative;width:210mm;height:297mm;overflow:hidden;font-family:Helvetica,Arial,sans-serif;color:#000;-webkit-print-color-adjust:exact;print-color-adjust:exact}" +
      ".f{position:absolute;white-space:nowrap;font-size:" + cfg.pt + "pt;line-height:1}.t{outline:.2mm solid #d00}" +
      ".cv{position:absolute;background:#fff;white-space:nowrap;overflow:hidden;padding-left:.3mm;box-sizing:border-box}" +
      ".ru{position:absolute;left:1mm;font-size:6pt;color:#d00;border-top:.2mm solid #d00;width:6mm}" +
      "</style></head><body>" + out + "</body></html>";
  }
  function printSheet(r, mode) {
    var old = $("printFrame"); if (old) old.remove();
    var f = document.createElement("iframe"); f.id = "printFrame"; f.setAttribute("aria-hidden", "true"); f.tabIndex = -1;
    f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
    document.body.appendChild(f);
    var d = f.contentDocument; d.open(); d.write(printHtml(r, printCfg(), mode)); d.close();
    setTimeout(function () { try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { toast("Couldn't open printing.", true); } }, 50);
  }
  // In the car panel: the button, and the positions to line it up.
  function printLinkHtml(r) { return canPrintSheet(r) ? '<button type="button" class="link prsheet" data-printsheet>Print sheet</button>' : ""; }
  function openPrintPanel(r) {
    var c = printCfg(), st = printStock();
    function num(id, val, word) { return '<label class="prn"><span>' + esc(word) + '</span><input id="' + id + '" type="number" step="0.5" inputmode="decimal" value="' + esc(val) + '"></label>'; }
    var fields = st.fields.map(function (f) { return '<div class="prrow"><span>' + esc(f[1]) + "</span>" + num("prx_" + f[0], c.pos[f[0]][0], "Left") + num("pry_" + f[0], c.pos[f[0]][1], "Top") + "</div>"; }).join("");
    $("panelBody").innerHTML = '<h2 id="panelTitle">Print sheet</h2><p class="sub">' + esc(r.reg || "NO REG") + " · " + esc(r.name || "") + "</p>" +
      '<div class="prsheet-p">' +
      '<label class="prcheck"><input type="checkbox" id="prCover"' + (c.cover ? " checked" : "") + "> Print Level 0 over Level 3</label>" +
      '<div class="pbtns"><button type="button" class="save" data-printgo>Print</button></div>' +
      '<details class="prmore"><summary>Line up the print (mm, this computer)</summary>' +
      '<p class="hint">Measured from the left edge and the top of the page; Top is the line the text sits on. Print a test on plain paper, hold it over a sheet and adjust.</p>' +
      '<div class="prrow"><span>Move everything</span>' + num("prDx", c.dx, "Right") + num("prDy", c.dy, "Down") + "</div>" +
      '<div class="prrow"><span>Text size (pt)</span>' + num("prPt", c.pt, "Size") + "</div>" +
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
    c.dx = n("prDx", c.dx); c.dy = n("prDy", c.dy); c.pt = Math.max(5, Math.min(20, n("prPt", c.pt)));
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
