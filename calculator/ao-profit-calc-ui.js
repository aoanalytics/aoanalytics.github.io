/**
 * ao-profit-calc-ui.js (Nov 24, owner: "can we create our own options profit calculator?", "Dashboard + free website",
 * "Singles + common spreads", "I want a 1:1 of options profit calculator, can we maybe make it a chat + calculator?").
 *
 * The screen for AOProfitCalc (ao-profit-calc.js): the trade and its numbers on the left, the profit and loss table or
 * chart in the middle, the chat on the right. One element per page that lives across redraws: the Pro page and the
 * Simple screen only draw an empty [data-pc-mount] box, and the calculator moves itself into it, so a redraw never
 * loses the trade, the chat or the cursor.
 *
 *   AOProfitCalcUI.create(el, opts)   opts: { live, chain(t) -> Promise<schwab chain>, levels(t) -> Promise<{callWall,
 *                                     putWall, kingNode, gammaFlip}>, ask(question, context) -> Promise<text>, store }
 *   AOProfitCalcUI.open({ ticker, legs })  the dashboard: open the calculator on a trade (contract cards, chat)
 *
 * Prices on the dashboard are the live chain's mark and IV. Without a chain (the free page), premiums are Black-Scholes
 * estimates and the screen says so. Education only: it shows what a trade could do, never what to do.
 */
(function (global) {
  "use strict";
  var doc = global.document;
  function E() { return global.AOProfitCalc; }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function num(v) { if (v === null || v === undefined || v === "") return null; var n = Number(v); return isFinite(n) ? n : null; }
  function fx(v, d) { v = num(v); return v == null ? "" : v.toLocaleString("en-US", { minimumFractionDigits: d == null ? 2 : d, maximumFractionDigits: d == null ? 2 : d }); }
  function usd(v, dec) { v = num(v); if (v == null) return "No limit"; var a = Math.abs(v); return (v < 0 ? "-$" : "$") + a.toLocaleString("en-US", { maximumFractionDigits: dec == null ? (a >= 1000 ? 0 : 2) : dec, minimumFractionDigits: dec == null ? (a >= 1000 ? 0 : 2) : dec }); }
  function signed(v) { v = num(v); if (v == null) return ""; var a = Math.round(Math.abs(v)); return (v > 0 ? "+" : v < 0 ? "-" : "") + a.toLocaleString("en-US"); }
  function lv(v) { var P = E(); return P ? P.lv(v) : String(v); }
  var GROUPS = [["Bullish", ["long_call", "bull_call", "bull_put", "short_put", "covered_call"]], ["Bearish", ["long_put", "bear_put", "bear_call"]],
    ["Big move", ["long_straddle", "long_strangle"]], ["Quiet", ["iron_condor", "iron_fly", "short_straddle", "short_strangle", "call_fly", "put_fly"]], ["Other", ["protective_put", "custom"]]];
  var QUICK = ["SPY", "SPX", "QQQ", "IWM", "TSLA", "NVDA", "META", "AMD", "AAPL", "MU"];

  /* ------------------------------------------------------------------ chain helpers (Schwab shape) */
  function chainExps(ch) {
    var m = {}; [ch && ch.callExpDateMap, ch && ch.putExpDateMap].forEach(function (x) { Object.keys(x || {}).forEach(function (k) { m[k.slice(0, 10)] = 1; }); });
    return Object.keys(m).filter(function (d) { return /^\d{4}-\d{2}-\d{2}$/.test(d); }).sort();
  }
  function chainSide(ch, type, exp) {
    var map = ch && (type === "C" ? ch.callExpDateMap : ch.putExpDateMap); if (!map) return null;
    var k = Object.keys(map).filter(function (x) { return x.slice(0, 10) === exp; })[0];
    return k ? map[k] : null;
  }
  function chainStrikes(ch, exp) {
    var m = {}; ["C", "P"].forEach(function (ty) { var s = chainSide(ch, ty, exp); Object.keys(s || {}).forEach(function (k) { if (num(k) > 0) m[Number(k)] = 1; }); });
    return Object.keys(m).map(Number).sort(function (a, b) { return a - b; });
  }
  function chainContract(ch, type, exp, strike) {
    var s = chainSide(ch, type, exp); if (!s) return null;
    var k = Object.keys(s).filter(function (x) { return Math.abs(Number(x) - strike) < 1e-6; })[0], arr = k ? s[k] : null;
    if (!arr || !arr.length) return null;
    // round SPY strikes can carry a twin contract (an adjusted or non-standard series, "O:B1SPY..."): price the standard
    // one, the series with an OCC symbol and an IV, and fall back to any with a real market
    var mkt = function (c) { return num(c.bid) > 0 || num(c.ask) > 0 || num(c.mark) > 0; };
    var std = function (c) { var s = String(c.symbol || ""); return !/^O:/.test(s) && !/^[A-Z]+\d\w*\s/.test(s); };
    var best = arr.filter(function (c) { return std(c) && mkt(c) && num(c.volatility) > 0; })[0] || arr.filter(function (c) { return std(c) && mkt(c); })[0] ||
      arr.filter(function (c) { return mkt(c) && num(c.volatility) > 0; })[0] || arr.filter(mkt)[0] || arr[0];
    var mark = num(best.mark), bid = num(best.bid), ask = num(best.ask);
    var px = mark > 0 ? mark : bid > 0 && ask > 0 ? (bid + ask) / 2 : num(best.last);
    var iv = num(best.volatility); iv = iv > 0 && iv < 500 ? iv / 100 : null;
    return { price: px > 0 ? Math.round(px * 100) / 100 : null, iv: iv, bid: bid, ask: ask };
  }
  function nearest(list, v) { var b = null; list.forEach(function (x) { if (b == null || Math.abs(x - v) < Math.abs(b - v)) b = x; }); return b; }
  function atmIv(ch, exp, spot) {
    var ks = chainStrikes(ch, exp), k = nearest(ks, spot); if (k == null) return null;
    var c = chainContract(ch, "C", exp, k), p = chainContract(ch, "P", exp, k), a = [c && c.iv, p && p.iv].filter(function (x) { return x > 0; });
    return a.length ? a.reduce(function (s, x) { return s + x; }, 0) / a.length : null;
  }

  /* ------------------------------------------------------------------ the calculator */
  /* Nov 26 (owner: share and save trades from the free calculator): a trade in a link. ?t= carries the ticker, the
     price and up to four legs (side, quantity, type, strike, expiry, premium, IV), so whoever opens it sees the same
     trade with the same premiums. No account, nothing stored on a server. */
  function b64u(s) { var b = global.btoa ? global.btoa(unescape(encodeURIComponent(s))) : Buffer.from(s, "utf8").toString("base64"); return b.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
  function unb64u(s) { s = String(s).replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return global.atob ? decodeURIComponent(escape(global.atob(s))) : Buffer.from(s, "base64").toString("utf8"); }
  function encodeTrade(S) {
    var r = function (v, d) { v = num(v); return v == null ? null : Math.round(v * Math.pow(10, d)) / Math.pow(10, d); };
    return b64u(JSON.stringify({ v: 1, t: S.ticker, s: r(S.spot, 2), l: (S.legs || []).slice(0, 4).map(function (l) {
      return [l.side > 0 ? 1 : -1, Math.max(1, Math.round(num(l.qty) || 1)), l.type, l.type === "S" ? null : r(l.strike, 2), l.type === "S" ? null : l.expiry, r(l.price, 2), r(l.iv, 4)];
    }) }));
  }
  function decodeTrade(str, today) {
    var o; try { o = JSON.parse(unb64u(String(str || "").slice(0, 900))); } catch (e) { return null; }
    if (!o || o.v !== 1 || !Array.isArray(o.l)) return null;
    var tk = String(o.t || "").toUpperCase().replace(/[^A-Z.]/g, "").slice(0, 6); if (!tk) return null;
    var legs = o.l.slice(0, 4).map(function (a) {
      if (!Array.isArray(a)) return null;
      var type = a[2] === "C" || a[2] === "P" || a[2] === "S" ? a[2] : null; if (!type) return null;
      var leg = { side: a[0] < 0 ? -1 : 1, qty: Math.min(10000, Math.max(1, Math.round(num(a[1]) || 1))), type: type };
      if (type !== "S") {
        if (!(num(a[3]) > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(String(a[4] || "")) || (today && a[4] < today)) return null;
        leg.strike = num(a[3]); leg.expiry = a[4];
      }
      if (num(a[5]) != null && num(a[5]) >= 0) { leg.price = num(a[5]); leg.user = true; }
      if (num(a[6]) > 0 && num(a[6]) < 5) leg.iv = num(a[6]);
      return leg;
    }).filter(Boolean);
    if (!legs.length) return null;
    return { ticker: tk, spot: num(o.s) > 0 ? num(o.s) : null, legs: legs };
  }

  function create(el, opts) {
    opts = opts || {};
    var P = E();
    var S = { ticker: "SPY", spot: null, rate: 0.04, legs: [], view: "table", unit: "$", ivShift: 0, dateIdx: 0, zoom: 1, chain: null, chainT: "", chainAt: 0, levels: null,
      msgs: [], busy: false, strat: "long_call", live: !!opts.live, loading: false, err: "" };
    var saved = null; try { saved = opts.store && JSON.parse(global.localStorage.getItem(opts.store) || "null"); } catch (e) { saved = null; }
    if (saved && saved.legs) { ["ticker", "spot", "legs", "view", "unit", "strat"].forEach(function (k) { if (saved[k] != null) S[k] = saved[k]; }); S.legs = S.legs.filter(function (l) { return l.type === "S" || l.expiry >= P.etDay(Date.now()); }); }
    if (!S.live && !(S.spot > 0)) S.spot = opts.exampleSpot || 600;
    S.msgs.push({ who: "a", text: S.live ? "Type a trade or pick one on the left. Try \"long " + S.ticker + " call Friday\", \"iron condor next Friday\", or ask \"what if it closes at 700?\"" : "Type a trade or pick one on the left. Premiums here are estimates from the IV you set. Alfred members see live prices." });

    // Nov 26: anonymous usage counts (ao-calc-usage.js on the server); does nothing unless the page passes opts.track
    function track(e, k) { if (typeof opts.track === "function") { try { opts.track(e, k); } catch (x) { /* counting never breaks the tool */ } } }

    /* Nov 26 (owner: "get them to maybe sign up ... offer them 14 day free trial after they try the calculator"):
       the free page asks at three moments, and never blocks the tool: "Send me this trade", a closable card after the
       third trade, and an open question the free page can't answer. opts.capture = { url, trialUrl, privacyUrl, visitor(),
       src } turns it on (the website only). opts.shareBase is where trade links point. */
    var CAP = opts.capture && opts.capture.url ? opts.capture : null;
    var CAPW = "", CAPST = "", CAPTO = "", CAPSENT = false;
    function lsGet(k) { try { return global.localStorage.getItem(k); } catch (e) { return null; } }
    function lsSet(k, v) { try { global.localStorage.setItem(k, v); } catch (e) { /* this page view only */ } }
    function shareLink() { return String(opts.shareBase || "https://tradewithao.com/calculator/") + "?t=" + encodeTrade(S) + "&src=share"; }
    function doShare() {
      if (!S.legs.length) return;
      var link = shareLink(), done = function (how) { S.msgs.push({ who: "a", text: how + " Anyone who opens it sees this trade:\n" + link }); paintChat(); };
      track("share");
      var nav = global.navigator, coarse = global.matchMedia && global.matchMedia("(pointer: coarse)").matches;
      if (coarse && nav && nav.share) { nav.share({ title: S.ticker + " trade on Alfred", text: S.ticker + " · " + P.describe(S.legs), url: link }).catch(function () { /* closed the sheet */ }); return; }
      if (nav && nav.clipboard && nav.clipboard.writeText) nav.clipboard.writeText(link).then(function () { done("Link copied."); }, function () { done("Here's the link."); });
      else done("Here's the link.");
    }
    function built() { if (!CAP) return; lsSet("ao.calc.built", String((Number(lsGet("ao.calc.built")) || 0) + 1)); paintPromo(); }
    function promoDue() {
      if (!CAP || lsGet("ao.calc.lead") || !S.legs.length || (Number(lsGet("ao.calc.built")) || 0) < 3) return false;
      return Date.now() - (Number(lsGet("ao.calc.promox")) || 0) > 7 * 864e5;
    }
    function paintPromo() {
      var p = el && el.querySelector("[data-pc-promo]"); if (!p) return;
      p.innerHTML = promoDue() ? '<div class="pcalc-promo"><div><b>Want live prices and dealer levels on this trade?</b><span>Try the full Alfred desk free for 14 days. No card needed.</span></div>' +
        '<button type="button" class="pcalc-cta" data-pc-act="cap:trial">Try it free</button><button type="button" class="pcalc-x" data-pc-act="promox" aria-label="Close">×</button></div>' : "";
    }
    var CAPCOPY = {
      save: ["Send me this trade", "Get a link to this trade in your inbox, plus 14 days of the full Alfred desk free.", "Send it"],
      trial: ["Try the full Alfred desk free for 14 days", "Live prices and dealer levels on every trade, the 1 to 5 read on your tickers, Sentinel alerts and Ask Alfred. No card needed.", "Start free"],
      ask: ["Ask Alfred anything", "A free account gets you 3 questions a day, plus 14 days of the full desk to start. No card needed.", "Get my free account"]
    };
    var CAPERR = { invalid: "That doesn't look like a valid address.", throwaway: "Use your real inbox. Throwaway inboxes can't get a trial.", rate: "Too many tries. Give it a few minutes.", consent: "Please try again." };
    function openCap(want) { if (!CAP) return; CAPW = CAPCOPY[want] ? want : "save"; CAPST = ""; track("capture", CAPW); paintCap(); var i = el.querySelector('[data-pc-in="cap"]'); if (i) try { i.focus(); } catch (e) { /* nicety */ } }
    function closeCap() { CAPW = ""; CAPST = ""; paintCap(); }
    function trialHref() { return String(CAP.trialUrl) + (CAPTO ? "?email=" + encodeURIComponent(CAPTO) + "&src=calculator" : "?src=calculator"); }
    function paintCap() {
      var c = el && el.querySelector("[data-pc-cap]"); if (!c) return;
      if (!CAPW) { c.innerHTML = ""; c.hidden = true; return; }
      var t = CAPCOPY[CAPW], ok = CAPST === "ok", err = CAPST.indexOf("err:") === 0 ? CAPERR[CAPST.slice(4)] || "Something went wrong. Try again." : "";
      c.hidden = false;
      c.innerHTML = '<div class="pcalc-subg" data-pc-act="capx"></div><div class="pcalc-subox" role="dialog" aria-modal="true" aria-label="' + esc(t[0]) + '">' +
        '<button type="button" class="pcalc-x" data-pc-act="capx" aria-label="Close">×</button>' +
        (ok ? (CAPSENT ? '<b class="pcalc-su-h">Check your inbox</b><p>We sent ' + (CAPW === "save" ? "your trade link and " : "") + "your free trial link to " + esc(CAPTO) + ". Or start right now:</p>"
          : '<b class="pcalc-su-h">You\'re in</b><p>Start your 14 days of the full desk right now with ' + esc(CAPTO) + ":</p>") +
          '<a class="pcalc-cta is-big" data-pc-trial href="' + esc(trialHref()) + '" target="_blank" rel="noopener">Start my 14 days free</a><p class="pcalc-su-s">No card needed. The calculator stays free either way.</p>'
          : '<b class="pcalc-su-h">' + esc(t[0]) + "</b><p>" + esc(t[1]) + '</p><form class="pcalc-suf" data-pc-capf novalidate><input data-pc-in="cap" type="email" name="e" inputmode="email" autocomplete="email" maxlength="254" placeholder="you@example.com" aria-label="Your email" value="' + esc(CAPTO) + '">' +
          '<button type="submit" class="pcalc-cta"' + (CAPST === "busy" ? " disabled" : "") + ">" + (CAPST === "busy" ? "Sending…" : esc(t[2])) + "</button></form>" +
          (err ? '<p class="pcalc-su-err" role="alert">' + esc(err) + "</p>" : "") +
          '<p class="pcalc-su-s">We\'ll email you ' + (CAPW === "save" ? "this trade and " : "") + 'occasional updates about Alfred from A&amp;O Analytics. Unsubscribe anytime. <a href="' + esc(CAP.privacyUrl || "/privacy.html") + '" target="_blank" rel="noopener">Privacy</a></p>') +
        "</div>";
    }
    function submitCap(addr) {
      addr = String(addr || "").trim(); CAPTO = addr;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(addr)) { CAPST = "err:invalid"; paintCap(); return; }
      CAPST = "busy"; paintCap();
      var body = { email: addr, consent: true, want: CAPW, v: typeof CAP.visitor === "function" ? CAP.visitor() : "", src: CAP.src || "", t: S.legs.length && CAPW === "save" ? encodeTrade(S) : "" };
      global.fetch(CAP.url, { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify(body) })
        .then(function (r) { return r.json().catch(function () { return { ok: false }; }); })
        .then(function (j) { if (j && j.ok) { CAPST = "ok"; CAPSENT = !!j.emailed; lsSet("ao.calc.lead", "1"); paintPromo(); } else CAPST = "err:" + ((j && j.reason) || "x"); paintCap(); })
        .catch(function () { CAPST = "err:x"; paintCap(); });
    }
    function save() { if (!opts.store) return; try { global.localStorage.setItem(opts.store, JSON.stringify({ ticker: S.ticker, spot: S.spot, legs: S.legs, view: S.view, unit: S.unit, strat: S.strat })); } catch (e) { /* this viewer only */ } }
    function state() { return { ticker: S.ticker, spot: S.spot, rate: S.rate, now: Date.now(), legs: S.legs }; }
    function exps() { var e = chainExps(S.chain), today = P.etDay(Date.now()); return e.filter(function (d) { return d >= today; }); }
    function defaultExp() {
      var e = exps(), today = P.etDay(Date.now()), fri = P.parseDate("friday", today) || P.nextWeekday(today);
      if (e.length) { var f = e.filter(function (d) { return d >= fri; })[0]; return f || e[e.length - 1]; }
      return fri;
    }

    /* prices: the chain's mark and IV when there is one, else Black-Scholes from the leg's IV, marked as an estimate.
       A price the member typed (or gave in the chat) is never replaced. keepPrices keeps an estimate already shown. */
    function fill(keepPrices) {
      var base = null;
      S.legs.forEach(function (l) {
        if (l.type === "S") { if (num(l.price) == null && S.spot > 0) l.price = Math.round(S.spot * 100) / 100; return; }
        if (l.atm && S.spot > 0) { var ks0 = S.chain ? chainStrikes(S.chain, l.expiry) : []; l.strike = ks0.length ? nearest(ks0, S.spot) : Math.round(S.spot / P.strikeStep(S.spot)) * P.strikeStep(S.spot); delete l.atm; }
        var c = S.chain ? chainContract(S.chain, l.type, l.expiry, Number(l.strike)) : null;
        if (c && c.iv) l.iv = Math.round(c.iv * 10000) / 10000;
        else if (!(num(l.iv) > 0)) { base = base == null ? (S.chain && atmIv(S.chain, l.expiry, S.spot)) || 0.25 : base; l.iv = base; }
        if (!l.user) {
          if (c && c.price != null) { l.price = c.price; l.estimated = false; l.live = true; }
          else if (!keepPrices || num(l.price) == null || l.live) { delete l.price; l.live = false; }
        }
      });
      P.priceMissing(state());
    }
    function snap() { // dates and strikes onto the listed ones
      if (!S.chain) return;
      var e = exps();
      S.legs.forEach(function (l) {
        if (l.type === "S") return;
        if (e.length && e.indexOf(l.expiry) < 0) l.expiry = e.filter(function (d) { return d >= l.expiry; })[0] || e[e.length - 1];
        var ks = chainStrikes(S.chain, l.expiry); if (ks.length && !l.atm) l.strike = nearest(ks, Number(l.strike));
      });
    }
    function loadTicker(t, then) {
      t = String(t || "").toUpperCase().replace(/[^A-Z.]/g, "").slice(0, 6); if (!t) return;
      var changed = t !== S.ticker; S.ticker = t;
      if (!S.live || typeof opts.chain !== "function") { if (then) then(); paint(); return; }
      if (!changed && S.chain && S.chainT === t && Date.now() - S.chainAt < 60000) { if (then) then(); paint(); return; }
      S.loading = true; S.err = ""; if (changed) { S.chain = null; S.levels = null; } paint();
      opts.chain(t).then(function (ch) {
        S.loading = false;
        if (!ch || ch.status === "ERROR" || !chainExps(ch).length) { S.err = "No live chain for " + t + " right now. Prices below are estimates."; S.chain = null; }
        else { S.chain = ch; S.chainT = t; S.chainAt = Date.now(); var u = num(ch.underlyingPrice) || num(ch.underlying && ch.underlying.last); if (u > 0) S.spot = u; }
        if (then) then(); paint();
      }).catch(function () { S.loading = false; S.err = "Could not load the chain for " + t + ". Prices below are estimates."; if (then) then(); paint(); });
      if (typeof opts.levels === "function") opts.levels(t).then(function (L) { if (S.ticker === t) { S.levels = L || null; paintView(); } }).catch(function () { /* the chart works without them */ });
    }
    function setStrategy(key) {
      S.strat = key;
      if (!(S.spot > 0)) return;
      S.legs = P.build(key, S.spot, defaultExp(), (S.chain && atmIv(S.chain, defaultExp(), S.spot)) || 0.25);
      snap(); fill(); S.dateIdx = 0; save(); paint();
    }

    /* ------------------------------------------------------------------ drawing */
    function paint() {
      if (!el) return;
      if (!el.querySelector(".pcalc")) el.innerHTML = '<div class="pcalc"><section class="pcalc-l" data-pc-l></section><section class="pcalc-c"><div data-pc-ctrl></div><div class="pcalc-view" data-pc-view></div><div data-pc-promo></div></section><section class="pcalc-r" data-pc-chat></section><div class="pcalc-su" data-pc-cap hidden></div></div>';
      var ae = doc && doc.activeElement, fn = ae && el.contains(ae) ? ae.getAttribute("data-pc-f") || ae.getAttribute("data-pc-in") : null, sel = fn && ae.selectionStart != null ? ae.selectionStart : null;
      el.querySelector("[data-pc-l]").innerHTML = left();
      el.querySelector("[data-pc-ctrl]").innerHTML = controls();
      paintView();
      paintChat();
      paintPromo();
      if (fn) { var n = el.querySelector('[data-pc-f="' + fn + '"],[data-pc-in="' + fn + '"]'); if (n) { try { n.focus(); if (sel != null && n.setSelectionRange) n.setSelectionRange(sel, sel); } catch (e) { /* focus is a nicety */ } } }
    }
    function left() {
      var st = state(), x = st.legs.length ? P.atExpiry(st) : null, cost = P.netCost(st), pop = x ? P.chanceOfProfit(st) : null, em = P.expectedMove(st), g = st.legs.length ? P.greeks(st, Date.now()) : null;
      var anyEst = S.legs.some(function (l) { return l.type !== "S" && !l.live && !l.user; });
      var src = S.loading ? '<span class="pcalc-badge">Loading…</span>' : S.live && S.chain ? '<span class="pcalc-badge is-live">Live chain</span>' : '<span class="pcalc-badge is-est">Estimates</span>';
      var head = '<div class="pcalc-tk"><form data-pc-tk><input data-pc-in="tk" name="t" value="' + esc(S.ticker) + '" maxlength="6" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="Ticker"></form>' +
        (S.live ? '<b class="pcalc-spot">' + (S.spot > 0 ? fx(S.spot) : "…") + "</b>" : '<label class="pcalc-spot-in"><small>Price</small><input data-pc-f="spot" type="number" step="0.01" min="0" value="' + esc(S.spot) + '" aria-label="Stock price"></label>') + src + "</div>" +
        (S.live ? '<div class="pcalc-quick">' + QUICK.map(function (q) { return '<button type="button" data-pc-act="tk:' + q + '"' + (q === S.ticker ? ' class="is-on"' : "") + ">" + q + "</button>"; }).join("") + "</div>" : "") +
        (S.err ? '<p class="pcalc-warn">' + esc(S.err) + "</p>" : "") +
        (!S.live ? '<p class="pcalc-note">Example price. Type today\'s price for ' + esc(S.ticker) + ".</p>" : "");
      var strat = '<label class="pcalc-lab">Strategy</label><select class="pcalc-sel" data-pc-f="strat" aria-label="Strategy">' + GROUPS.map(function (g2) {
        return '<optgroup label="' + g2[0] + '">' + g2[1].map(function (k) { var s = P.STRATEGIES.filter(function (q) { return q[0] === k; })[0]; return '<option value="' + k + '"' + (k === S.strat ? " selected" : "") + ">" + esc(s[1]) + "</option>"; }).join("") + "</optgroup>";
      }).join("") + "</select>";
      var legs = '<div class="pcalc-legs">' + S.legs.map(legRow).join("") + (S.legs.length < 4 ? '<button type="button" class="pcalc-add" data-pc-act="add">+ Add a leg</button>' : "") + "</div>";
      var stats = !S.legs.length ? "" : '<div class="pcalc-stats">' +
        stat(cost >= 0 ? "Net debit" : "Net credit", usd(Math.abs(cost)), cost >= 0 ? "paid to open" : "received to open") +
        stat("Max profit", x ? usd(x.maxProfit) : "", x && x.maxProfit == null ? "if price keeps rising" : x ? x.maxProfitWhere : "", "up") +
        stat("Max loss", x ? (x.maxLoss == null ? "No limit" : usd(Math.abs(x.maxLoss))) : "", x && x.maxLoss == null ? "short calls lose more as price rises" : x ? x.maxLossWhere : "", "dn") +
        stat(x && x.breakevens.length > 1 ? "Breakevens" : "Breakeven", x && x.breakevens.length ? x.breakevens.map(lv).join(" / ") : "None", x ? "at " + P.dayLabel(x.expiry) + " close" : "") +
        stat("Chance of profit", pop == null ? "" : pop + "%", "model estimate") +
        stat("Expected move", em == null ? "" : "±" + lv(em), x ? "by " + P.dayLabel(x.expiry) : "") +
        (g ? stat("Delta", fx(g.delta, 1), "shares of exposure") + stat("Theta", usd(g.theta), "per day") : "") + "</div>";
      var fine = '<p class="pcalc-fine">' + (anyEst ? "Premiums marked est. are Black-Scholes estimates from the IV shown. " : "") + "Values are theoretical, before fees, with each leg's IV held unless you move the slider. Options stop trading at 4:00 PM ET. Education only, not financial advice.</p>";
      return head + strat + legs + stats + fine;
    }
    function stat(k, v, sub, cls) { return '<div class="pcalc-st"><span>' + esc(k) + '</span><b class="' + (cls || "") + '">' + esc(v || "–") + "</b>" + (sub ? "<small>" + esc(sub) + "</small>" : "") + "</div>"; }
    function legRow(l, i) {
      var e = exps(), ks = S.chain && l.type !== "S" ? chainStrikes(S.chain, l.expiry) : [];
      var expC = l.type === "S" ? "" : e.length ? '<select data-pc-f="exp:' + i + '" aria-label="Expiry">' + e.slice(0, 40).map(function (d) { var dd = Math.max(0, Math.round((P.closeMs(d) - Date.now()) / 864e5)); return '<option value="' + d + '"' + (d === l.expiry ? " selected" : "") + ">" + P.dayLabel(d) + " (" + (dd === 0 ? "0d" : dd + "d") + ")</option>"; }).join("") + "</select>"
        : '<input data-pc-f="exp:' + i + '" type="date" value="' + esc(l.expiry) + '" aria-label="Expiry">';
      var kC = l.type === "S" ? '<span class="pcalc-shr">Shares</span>' : ks.length ? '<select data-pc-f="k:' + i + '" aria-label="Strike">' + ks.filter(function (k) { return Math.abs(k - (S.spot || k)) <= (S.spot || k) * 0.25 || k === Number(l.strike); }).map(function (k) { return '<option value="' + k + '"' + (k === Number(l.strike) ? " selected" : "") + ">" + lv(k) + "</option>"; }).join("") + "</select>"
        : '<input data-pc-f="k:' + i + '" type="number" step="0.5" min="0" value="' + esc(l.strike) + '" aria-label="Strike">';
      return '<div class="pcalc-leg ' + (l.side > 0 ? "is-long" : "is-short") + '">' +
        '<div class="pcalc-leg1"><button type="button" class="pcalc-side" data-pc-act="side:' + i + '" aria-label="Switch long or short">' + (l.side > 0 ? "Long" : "Short") + "</button>" +
        '<input class="pcalc-qty" data-pc-f="q:' + i + '" type="number" min="1" step="1" value="' + esc(l.qty) + '" aria-label="Quantity">' +
        '<select data-pc-f="ty:' + i + '" aria-label="Type"><option value="C"' + (l.type === "C" ? " selected" : "") + '>Call</option><option value="P"' + (l.type === "P" ? " selected" : "") + '>Put</option><option value="S"' + (l.type === "S" ? " selected" : "") + ">Shares</option></select>" +
        kC + '<button type="button" class="pcalc-x" data-pc-act="rm:' + i + '" aria-label="Remove leg ' + (i + 1) + '">×</button></div>' +
        '<div class="pcalc-leg2">' + expC + '<label><small>Price</small><input data-pc-f="px:' + i + '" type="number" step="0.01" min="0" value="' + esc(l.price == null ? "" : l.price) + '" aria-label="Premium">' + (l.type !== "S" && !l.live && !l.user ? "<em>est.</em>" : "") + "</label>" +
        (l.type === "S" ? "" : '<label><small>IV %</small><input data-pc-f="iv:' + i + '" type="number" step="0.1" min="1" value="' + esc(l.iv ? Math.round(l.iv * 1000) / 10 : "") + '" aria-label="Implied volatility"></label>') + "</div></div>";
    }
    function cols() { var st = state(); return S.legs.length ? P.columns(Object.assign(st, { now: Date.now() }), 14) : []; }
    function controls() {
      if (!S.legs.length) return "";
      var cs = cols(), di = Math.min(S.dateIdx, Math.max(0, cs.length - 1)), cur = cs[di];
      return '<div class="pcalc-bar"><div class="pcalc-seg"><button type="button" data-pc-act="view:table"' + (S.view === "table" ? ' class="is-on"' : "") + '>Table</button><button type="button" data-pc-act="view:chart"' + (S.view === "chart" ? ' class="is-on"' : "") + ">Chart</button></div>" +
        (S.view === "table" ? '<div class="pcalc-seg"><button type="button" data-pc-act="unit:$"' + (S.unit === "$" ? ' class="is-on"' : "") + '>$</button><button type="button" data-pc-act="unit:%"' + (S.unit === "%" ? ' class="is-on"' : "") + ">% of risk</button></div>" : "") +
        '<span class="pcalc-desc">' + esc(S.ticker + " · " + P.describe(S.legs)) + "</span>" +
        '<button type="button" class="pcalc-share" data-pc-act="share" title="Copy a link to this trade">Share</button>' +
        (CAP ? '<button type="button" class="pcalc-share is-mail" data-pc-act="cap:save" title="Get this trade in your inbox">Send to me</button>' : "") + "</div>" +
        '<div class="pcalc-sl"><label><span>IV <b data-pc-lbl="iv">' + (S.ivShift > 0 ? "+" : "") + S.ivShift + ' pts</b></span><input type="range" min="-30" max="30" step="1" value="' + S.ivShift + '" data-pc-sl="iv" aria-label="Move IV"></label>' +
        (S.view === "chart" ? '<label><span>Date <b data-pc-lbl="date">' + esc(cur ? cur.label : "") + '</b></span><input type="range" min="0" max="' + Math.max(0, cs.length - 1) + '" step="1" value="' + di + '" data-pc-sl="date" aria-label="Chart date"></label>' : "") +
        '<label><span>Range <b data-pc-lbl="zoom">' + (S.zoom === 1 ? "auto" : S.zoom.toFixed(1) + "×") + '</b></span><input type="range" min="0.4" max="3" step="0.1" value="' + S.zoom + '" data-pc-sl="zoom" aria-label="Price range"></label>' +
        (S.ivShift || S.zoom !== 1 ? '<button type="button" class="pcalc-reset" data-pc-act="resetsl">Reset</button>' : "") + "</div>";
    }
    function baseSpan() { var st = state(), em = P.expectedMove(st) || (S.spot || 100) * 0.02; return Math.max(em * 4, (S.spot || 100) * 0.03); }
    function paintView() {
      var v = el && el.querySelector("[data-pc-view]"); if (!v) return;
      if (!S.legs.length) { v.innerHTML = '<div class="pcalc-empty"><b>Build a trade to see what it can make or lose.</b><p>Pick a strategy on the left, or type one in the chat.</p></div>'; return; }
      if (!(S.spot > 0)) { v.innerHTML = '<div class="pcalc-empty"><b>Waiting for the price of ' + esc(S.ticker) + "…</b></div>"; return; }
      v.innerHTML = S.view === "chart" ? chartHtml(v.clientWidth || 760) : tableHtml();
    }
    function tableHtml() {
      var st = state(), t = P.table(st, { rows: 25, ivShift: S.ivShift / 100, span: baseSpan() * S.zoom, cols: 14 }); if (!t) return "";
      var mx = 1; t.cells.forEach(function (r) { r.forEach(function (c) { if (Math.abs(c) > mx) mx = Math.abs(c); }); });
      var x = P.atExpiry(st), be = x ? x.breakevens : [], spotRow = -1, bd = Infinity;
      t.prices.forEach(function (p, i) { if (Math.abs(p - S.spot) < bd) { bd = Math.abs(p - S.spot); spotRow = i; } });
      var lvl = levelMarks();
      var h = '<div class="pcalc-tw" data-alx-keep="pcalc-tw"><table class="pcalc-t"><thead><tr><th class="pcalc-k">' + esc(S.ticker) + "</th>" + t.cols.map(function (c) { return "<th" + (c.expiry ? ' class="is-exp"' : c.now ? ' class="is-now"' : "") + ">" + esc(c.label) + "</th>"; }).join("") + "<th class=\"pcalc-k2\">vs now</th></tr></thead><tbody>";
      t.prices.forEach(function (p, i) {
        var tag = "", near = function (k) { return Math.abs(p - k) < t.step / 2; };
        lvl.forEach(function (L) { if (near(L.k)) tag += '<i class="pcalc-lv is-' + L.cls + '" title="' + esc(L.name + " " + lv(L.k)) + '">' + esc(L.short) + "</i>"; });
        if (be.some(near)) tag += '<i class="pcalc-lv is-be" title="Breakeven at expiry">BE</i>';
        var chg = (p - S.spot) / S.spot * 100;
        h += '<tr class="' + (i === spotRow ? "is-spot" : "") + '"><th class="pcalc-k">' + lv(p) + tag + "</th>" + t.cells[i].map(function (v, j) {
          var a = Math.pow(Math.min(1, Math.abs(v) / mx), 0.6), bg = v > 0 ? "rgba(2,228,118," + (0.08 + a * 0.5).toFixed(3) + ")" : v < 0 ? "rgba(248,60,92," + (0.08 + a * 0.5).toFixed(3) + ")" : "transparent";
          var shown = S.unit === "%" && t.pct[i][j] != null ? signed(t.pct[i][j]) + "%" : signed(v);
          return '<td style="background:' + bg + '" title="' + esc(lv(p) + " · " + t.cols[j].label + ": " + usd(v) + (t.pct[i][j] != null ? " (" + t.pct[i][j] + "% of risk)" : "")) + '">' + shown + "</td>";
        }).join("") + '<td class="pcalc-k2">' + (chg > 0 ? "+" : "") + chg.toFixed(1) + "%</td></tr>";
      });
      return h + "</tbody></table></div><p class=\"pcalc-cap\">Profit or loss of the whole trade at each price (rows) and time (columns)" + (S.ivShift ? ", IV moved " + (S.ivShift > 0 ? "+" : "") + S.ivShift + " points" : "") + ". The yellow row is the price now." + (t.risk ? " % is of " + usd(t.risk) + " at risk." : "") + "</p>";
    }
    function levelMarks() {
      var L = S.levels, out = [], k;
      if (!L) return out;
      var nOf = function (x) { return x && typeof x === "object" ? num(x.strike) : num(x); };
      if ((k = nOf(L.callWall)) > 0) out.push({ k: k, name: "Call wall", short: "CW", cls: "cw" });
      if ((k = nOf(L.putWall)) > 0) out.push({ k: k, name: "Put wall", short: "PW", cls: "pw" });
      if ((k = nOf(L.kingNode)) > 0) out.push({ k: k, name: "King node", short: "K", cls: "kg" });
      if ((k = num(L.gammaFlip)) > 0) out.push({ k: k, name: "Gamma flip", short: "FL", cls: "fl" });
      return out;
    }
    function chartHtml(W) {
      var st = state(), cs = cols(), di = Math.min(S.dateIdx, Math.max(0, cs.length - 1)), at = cs[di] ? cs[di].at : Date.now();
      var c = P.curve(st, { n: 180, at: at, ivShift: S.ivShift / 100, span: baseSpan() * S.zoom * 0.6 }); if (!c) return "";
      W = Math.max(320, Math.min(1400, W)); var H = W < 560 ? 280 : 360, L = 62, R = 14, T = 16, B = 34;
      var ys = []; c.pts.forEach(function (p) { ys.push(p.exp, p.on); });
      var y0 = Math.min.apply(null, ys.concat([0])), y1 = Math.max.apply(null, ys.concat([0])), pad = (y1 - y0) * 0.08 || 50; y0 -= pad; y1 += pad;
      var X = function (s) { return L + (s - c.lo) / (c.hi - c.lo) * (W - L - R); }, Y = function (v) { return T + (y1 - v) / (y1 - y0) * (H - T - B); };
      var path = function (k) { return c.pts.map(function (p, i) { return (i ? "L" : "M") + X(p.S).toFixed(1) + " " + Y(p[k]).toFixed(1); }).join(""); };
      var area = function (pos) { // the expiry line's profit (green) or loss (red) area against zero
        return "M" + X(c.pts[0].S).toFixed(1) + " " + Y(0).toFixed(1) + c.pts.map(function (p) { var v = pos ? Math.max(0, p.exp) : Math.min(0, p.exp); return "L" + X(p.S).toFixed(1) + " " + Y(v).toFixed(1); }).join("") + "L" + X(c.pts[c.pts.length - 1].S).toFixed(1) + " " + Y(0).toFixed(1) + "Z";
      };
      var g = "", i, n = 5;
      for (i = 0; i <= n; i++) { var v = y0 + (y1 - y0) * i / n, yy = Y(v); g += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + yy.toFixed(1) + '" y2="' + yy.toFixed(1) + '" class="pcalc-gl"/><text x="' + (L - 8) + '" y="' + (yy + 4).toFixed(1) + '" text-anchor="end" class="pcalc-ax">' + signed(v) + "</text>"; }
      for (i = 0; i <= 6; i++) { var s = c.lo + (c.hi - c.lo) * i / 6; g += '<text x="' + X(s).toFixed(1) + '" y="' + (H - 12) + '" text-anchor="middle" class="pcalc-ax">' + lv(Math.round(s * 100) / 100) + "</text>"; }
      var em = P.expectedMove(st), band = em ? '<rect x="' + X(S.spot - em).toFixed(1) + '" y="' + T + '" width="' + Math.max(0, X(S.spot + em) - X(S.spot - em)).toFixed(1) + '" height="' + (H - T - B) + '" class="pcalc-em"/>' : "";
      var marks = levelMarks().filter(function (m) { return m.k > c.lo && m.k < c.hi; }).map(function (m) { return '<line x1="' + X(m.k).toFixed(1) + '" x2="' + X(m.k).toFixed(1) + '" y1="' + T + '" y2="' + (H - B) + '" class="pcalc-mk is-' + m.cls + '"/><text x="' + (X(m.k) + 4).toFixed(1) + '" y="' + (T + 12) + '" class="pcalc-mt is-' + m.cls + '">' + esc(m.short + " " + lv(m.k)) + "</text>"; }).join("");
      var x = P.atExpiry(st), be = (x ? x.breakevens : []).filter(function (b) { return b > c.lo && b < c.hi; }).map(function (b) { return '<circle cx="' + X(b).toFixed(1) + '" cy="' + Y(0).toFixed(1) + '" r="4" class="pcalc-be"/><text x="' + X(b).toFixed(1) + '" y="' + (Y(0) + 18).toFixed(1) + '" text-anchor="middle" class="pcalc-bt">' + lv(b) + "</text>"; }).join("");
      var spot = '<line x1="' + X(S.spot).toFixed(1) + '" x2="' + X(S.spot).toFixed(1) + '" y1="' + T + '" y2="' + (H - B) + '" class="pcalc-spotl"/><text x="' + (X(S.spot) + 4).toFixed(1) + '" y="' + (H - B - 6) + '" class="pcalc-spott">Now ' + lv(S.spot) + "</text>";
      var lab = cs[di] ? cs[di].label : "";
      return '<div class="pcalc-chart" data-pc-chart data-w="' + W + '"><svg viewBox="0 0 ' + W + " " + H + '" width="100%" height="' + H + '" role="img" aria-label="Profit and loss chart">' + band + g +
        '<path d="' + area(true) + '" class="pcalc-ap"/><path d="' + area(false) + '" class="pcalc-an"/><line x1="' + L + '" x2="' + (W - R) + '" y1="' + Y(0).toFixed(1) + '" y2="' + Y(0).toFixed(1) + '" class="pcalc-zero"/>' +
        marks + spot + '<path d="' + path("exp") + '" class="pcalc-le"/><path d="' + path("on") + '" class="pcalc-lo"/>' + be +
        '<g class="pcalc-hov" data-pc-hov style="display:none"><line y1="' + T + '" y2="' + (H - B) + '" class="pcalc-hl"/><circle r="4" class="pcalc-hd1"/><circle r="4" class="pcalc-hd2"/></g></svg>' +
        '<div class="pcalc-tip" data-pc-tip hidden></div></div>' +
        '<div class="pcalc-leg-k"><span><i class="is-exp"></i>At expiry (' + esc(x ? P.dayLabel(x.expiry) : "") + ")</span><span><i class=\"is-on\"></i>" + esc(lab === "Now" ? "Now" : lab) + (S.ivShift ? ", IV " + (S.ivShift > 0 ? "+" : "") + S.ivShift : "") + "</span>" + (em ? '<span><i class="is-em"></i>Expected move ±' + lv(em) + "</span>" : "") + (S.levels ? '<span><i class="is-lv"></i>Dealer levels (estimates)</span>' : "") + "</div>";
    }
    function chartHover(e) {
      var box = e.target.closest && e.target.closest("[data-pc-chart]"); if (!box) return;
      var svg = box.querySelector("svg"), hov = box.querySelector("[data-pc-hov]"), tip = box.querySelector("[data-pc-tip]"); if (!svg || !hov) return;
      var r = svg.getBoundingClientRect(), W = Number(box.getAttribute("data-w")) || r.width, H = r.height, px = (e.clientX - r.left) / r.width * W;
      var st = state(), cs = cols(), di = Math.min(S.dateIdx, Math.max(0, cs.length - 1)), c = P.curve(st, { n: 180, at: cs[di] ? cs[di].at : Date.now(), ivShift: S.ivShift / 100, span: baseSpan() * S.zoom * 0.6 });
      var L = 62, R = 14; if (!c || px < L || px > W - R) { hov.style.display = "none"; tip.hidden = true; return; }
      var s = c.lo + (px - L) / (W - L - R) * (c.hi - c.lo), ve = P.pnl(st, s, P.closeMs(P.firstExpiry(st))), vo = P.pnl(st, s, Math.min(cs[di] ? cs[di].at : Date.now(), P.closeMs(P.firstExpiry(st))), S.ivShift / 100);
      var ys = []; c.pts.forEach(function (p) { ys.push(p.exp, p.on); }); var y0 = Math.min.apply(null, ys.concat([0])), y1 = Math.max.apply(null, ys.concat([0])), pad = (y1 - y0) * 0.08 || 50; y0 -= pad; y1 += pad;
      var T = 16, B = 34, VH = W < 560 ? 280 : 360, Y = function (v) { return T + (y1 - v) / (y1 - y0) * (VH - T - B); }; void H;
      hov.style.display = ""; var ln = hov.querySelector("line"); ln.setAttribute("x1", px); ln.setAttribute("x2", px);
      var d1 = hov.querySelector(".pcalc-hd1"), d2 = hov.querySelector(".pcalc-hd2"); d1.setAttribute("cx", px); d1.setAttribute("cy", Y(ve)); d2.setAttribute("cx", px); d2.setAttribute("cy", Y(vo));
      tip.hidden = false; tip.innerHTML = "<b>" + esc(S.ticker) + " " + fx(s) + "</b><span>At expiry <em class=\"" + (ve >= 0 ? "up" : "dn") + "\">" + usd(ve) + "</em></span><span>" + esc(cs[di] ? cs[di].label : "Now") + ' <em class="' + (vo >= 0 ? "up" : "dn") + '">' + usd(vo) + "</em></span>";
      var tx = (e.clientX - r.left) + 14; if (tx > r.width - 170) tx = (e.clientX - r.left) - 170; tip.style.left = tx + "px"; tip.style.top = "10px";
    }
    function paintChat() {
      var c = el && el.querySelector("[data-pc-chat]"); if (!c) return;
      var list = c.querySelector("[data-pc-msgs]");
      if (!list) {
        c.innerHTML = '<div class="pcalc-ch-h"><b>Ask Alfred</b><small>Builds and checks the trade in plain words</small></div><div class="pcalc-msgs" data-pc-msgs></div>' +
          '<div class="pcalc-sug" data-pc-sug></div><form class="pcalc-ask" data-pc-ask><input data-pc-in="ask" name="q" maxlength="300" autocomplete="off" placeholder="Long SPY 720 call Friday at 3.20" aria-label="Message"><button type="submit" aria-label="Send">↑</button></form>';
        list = c.querySelector("[data-pc-msgs]");
      }
      list.innerHTML = S.msgs.slice(-40).map(function (m) {
        if (m.cta === "ask") return CAP ? '<div class="pcalc-m is-a is-cta"><span>Alfred can answer that with a free account: 3 questions a day, no card.</span><button type="button" class="pcalc-cta" data-pc-act="cap:ask">Get 3 free questions a day</button></div>' : "";
        return '<div class="pcalc-m is-' + m.who + '">' + esc(m.text).replace(/\n/g, "<br>") + "</div>";
      }).join("") + (S.busy ? '<div class="pcalc-m is-a is-busy">Thinking…</div>' : "");
      list.scrollTop = list.scrollHeight;
      var x = S.legs.length ? P.atExpiry(state()) : null, up = S.spot > 0 ? lv(Math.round(S.spot * 1.01)) : "";
      var sug = S.legs.length ? ["Breakeven?", "Max loss?", "Chance of profit?", up ? "What if " + S.ticker + " is at " + up + " Friday" : "", "IV down 5", "Make it 2"] : ["Long " + S.ticker + " call Friday", "Iron condor next Friday", "Bull call spread Friday", "Long " + S.ticker + " put 0dte"];
      c.querySelector("[data-pc-sug]").innerHTML = sug.filter(Boolean).map(function (s) { return '<button type="button" data-pc-say="' + esc(s) + '">' + esc(s) + "</button>"; }).join("");
      void x;
    }
    function summaryLine() {
      var st = state(), x = P.atExpiry(st); if (!x) return "";
      return "Max profit " + (x.maxProfit == null ? "no limit" : usd(x.maxProfit)) + ", max loss " + (x.maxLoss == null ? "no limit" : usd(Math.abs(x.maxLoss))) + (x.breakevens.length ? ", breakeven " + x.breakevens.map(lv).join(" and ") : "") + ".";
    }
    function say(text) {
      text = String(text || "").trim(); if (!text) return;
      S.msgs.push({ who: "u", text: text });
      var st = Object.assign(state(), { now: Date.now() }), r = P.chat(text, st, { spot: S.spot, iv: (S.chain && atmIv(S.chain, defaultExp(), S.spot)) || 0.25 });
      if (r.kind === "build" || r.kind === "edit") {
        var ns = r.state, tkChanged = ns.ticker && ns.ticker !== S.ticker;
        var apply = function () {
          S.legs = (ns.legs || []).map(function (l) { var o = Object.assign({}, l); if (num(o.price) != null) o.user = true; return o; });
          if (ns.netPrice != null) { var tmp = Object.assign(state(), { netPrice: ns.netPrice }); S.legs.forEach(function (l) { delete l.user; }); fill(true); P.spreadNetPrice(tmp); S.legs.forEach(function (l) { if (l.type !== "S") { l.user = true; l.estimated = false; } }); }
          // a strategy named without strikes is built around the price (the parser only knew the old price)
          if (r.kind === "build" && tkChanged && /^Built a /.test(r.text) && !/\d{2,}/.test(text.replace(/\b\d{1,2}\/\d{1,2}\b/g, "").replace(/\b[01]\s*dte\b/gi, ""))) { var key = (P.STRATEGIES.filter(function (q) { return r.text.toLowerCase().indexOf(q[1].toLowerCase()) >= 0; })[0] || [S.strat])[0]; S.legs = P.build(key, S.spot, S.legs[0] ? S.legs[0].expiry : defaultExp(), 0.25); }
          snap(); fill(true);
          var named = P.STRATEGIES.filter(function (q) { return r.text.toLowerCase().indexOf("built a " + q[1].toLowerCase()) === 0; })[0]; S.strat = named ? named[0] : S.legs.length === 1 ? (S.legs[0].type === "P" ? "long_put" : "long_call") : "custom";
          if (named == null && S.legs.length === 1 && S.legs[0].side < 0) S.strat = "custom";
          S.dateIdx = 0; save(); track(r.kind === "build" ? "trade" : "question"); if (r.kind === "build") built();
          S.msgs.push({ who: "a", text: (r.kind === "build" ? "Built: " + P.describe(S.legs) + (S.ticker ? " on " + S.ticker : "") + "." : r.text) + (S.legs.length ? "\n" + summaryLine() : "") + (S.legs.some(function (l) { return l.type !== "S" && !l.live && !l.user; }) ? "\nPremiums marked est. are estimates." : "") });
          paint();
        };
        // the chain may still be on its way (first open, a refresh): wait for it so the reply quotes the live prices
        var whenReady = function (fn) { var t0 = Date.now(); (function wait() { if (!S.loading || Date.now() - t0 > 12000) { S.busy = false; fn(); } else { S.busy = true; paintChat(); setTimeout(wait, 250); } })(); };
        if (tkChanged) loadTicker(ns.ticker, apply); else whenReady(apply);
        paint();
        return;
      }
      if (r.kind === "answer") { track("question"); S.msgs.push({ who: "a", text: r.text }); paintChat(); return; }
      if (typeof opts.ask === "function") {
        track("ask"); S.busy = true; paintChat();
        // the trade in words Ask Alfred reads as context and never as a position to track (its tracker listens for
        // "long", "bought" and "700 put"): "+1 of the 700 strike put expiring Nov 27, -1 of the 705 strike put ..."
        var words = S.legs.map(function (l) { var n = (l.side > 0 ? "+" : "-") + l.qty; return l.type === "S" ? n + " shares" : n + " of the " + lv(l.strike) + " strike " + (l.type === "C" ? "call" : "put") + " expiring " + P.dayLabel(l.expiry); }).join(", ");
        var cost = P.netCost(state());
        var ctx = S.legs.length ? "My question is about a trade I am only modeling on the profit calculator, not a position: " + S.ticker + " (price " + fx(S.spot) + "), " + words + ". Net " + (cost >= 0 ? "debit " : "credit ") + usd(Math.abs(cost)) + ". " + summaryLine() + " Question:" : "";
        opts.ask(text, ctx, S.ticker).then(function (a) { S.busy = false; S.msgs.push({ who: "a", text: a || r.text }); paintChat(); })
          .catch(function () { S.busy = false; S.msgs.push({ who: "a", text: r.text }); paintChat(); });
        return;
      }
      // the free page has no Ask Alfred bar: the free account offer below takes that line's place
      track("question"); S.msgs.push({ who: "a", text: CAP && r.question ? String(r.text).replace(/ For anything else, ask Alfred from the top bar\.$/, "") : r.text });
      if (CAP && r.question) S.msgs.push({ who: "a", cta: "ask" });
      paintChat();
    }

    /* ------------------------------------------------------------------ events (delegated, so redraws keep working) */
    function onClick(e) {
      var go = e.target.closest && e.target.closest("[data-pc-trial]"); if (go && el.contains(go)) { track("trial"); return; } // a real link: let it open
      var b = e.target.closest && e.target.closest("[data-pc-act],[data-pc-say]"); if (!b || !el.contains(b)) return;
      e.preventDefault();
      if (b.hasAttribute("data-pc-say")) { say(b.getAttribute("data-pc-say")); return; }
      var a = String(b.getAttribute("data-pc-act")).split(":"), i = Number(a[1]);
      if (a[0] === "share") { doShare(); return; }
      if (a[0] === "cap") { openCap(a[1]); return; }
      if (a[0] === "capx") { closeCap(); return; }
      if (a[0] === "promox") { lsSet("ao.calc.promox", String(Date.now())); paintPromo(); return; }
      if (a[0] === "tk") { loadTicker(a[1], function () { setStrategy(S.strat === "custom" ? "long_call" : S.strat); }); return; }
      if (a[0] === "view") { if (a[1] === "chart" && S.view !== "chart") track("chart"); S.view = a[1]; save(); el.querySelector("[data-pc-ctrl]").innerHTML = controls(); paintView(); return; }
      if (a[0] === "unit") { S.unit = a[1]; save(); el.querySelector("[data-pc-ctrl]").innerHTML = controls(); paintView(); return; }
      if (a[0] === "resetsl") { S.ivShift = 0; S.zoom = 1; el.querySelector("[data-pc-ctrl]").innerHTML = controls(); paintView(); return; }
      if (a[0] === "side") { S.legs[i].side = -S.legs[i].side; S.strat = "custom"; }
      if (a[0] === "rm") { S.legs.splice(i, 1); S.strat = S.legs.length ? "custom" : S.strat; }
      if (a[0] === "add" && S.legs.length < 4) { var l0 = S.legs[0], ks = S.chain ? chainStrikes(S.chain, l0 ? l0.expiry : defaultExp()) : [], k = nearest(ks, (S.spot || 100) * 1.01) || Math.round((S.spot || 100) * 1.01); S.legs.push({ side: 1, type: "C", strike: k, expiry: l0 && l0.expiry || defaultExp(), qty: 1, iv: l0 && l0.iv || 0.25 }); S.strat = "custom"; fill(true); }
      save(); paint();
    }
    function onChange(e) {
      var f = e.target.getAttribute && e.target.getAttribute("data-pc-f"); if (!f) return;
      var v = e.target.value, a = f.split(":"), i = Number(a[1]), l = S.legs[i];
      if (a[0] === "strat") { setStrategy(v); track("strategy", v); built(); return; }
      if (a[0] === "spot") { var sp = num(v); if (sp > 0) { S.spot = sp; S.legs.forEach(function (x) { if (x.type === "S" && !x.user) x.price = sp; }); fill(); } save(); paint(); return; }
      if (!l) return;
      if (a[0] === "q") l.qty = Math.max(1, Math.round(num(v) || 1));
      if (a[0] === "ty") { l.type = v; if (v === "S") { l.qty = 100; delete l.strike; delete l.expiry; l.price = S.spot; } else { l.qty = l.qty >= 100 ? 1 : l.qty; l.strike = l.strike || (S.chain ? nearest(chainStrikes(S.chain, defaultExp()), S.spot) : Math.round(S.spot)); l.expiry = l.expiry || defaultExp(); delete l.user; } S.strat = "custom"; fill(); }
      if (a[0] === "k") { l.strike = num(v); delete l.user; fill(); S.strat = "custom"; }
      if (a[0] === "exp") { l.expiry = v; delete l.user; snap(); fill(); S.dateIdx = 0; }
      if (a[0] === "px") { var p = num(v); if (p != null && p >= 0) { l.price = p; l.user = true; l.estimated = false; } else { delete l.user; delete l.price; fill(); } }
      if (a[0] === "iv") { var iv = num(v); if (iv > 0) { l.iv = iv / 100; if (!l.user && !l.live) { delete l.price; fill(true); } } }
      save(); paint();
    }
    function onInput(e) {
      var s = e.target.getAttribute && e.target.getAttribute("data-pc-sl"); if (!s) return;
      var v = Number(e.target.value), lab = el.querySelector('[data-pc-lbl="' + s + '"]');
      if (s === "iv") { S.ivShift = v; if (lab) lab.textContent = (v > 0 ? "+" : "") + v + " pts"; }
      if (s === "date") { S.dateIdx = v; var c = cols()[v]; if (lab) lab.textContent = c ? c.label : ""; }
      if (s === "zoom") { S.zoom = v; if (lab) lab.textContent = v === 1 ? "auto" : v.toFixed(1) + "×"; }
      paintView();
    }
    function onSubmit(e) {
      var f = e.target; if (!f || !el.contains(f)) return;
      if (f.hasAttribute("data-pc-capf")) { e.preventDefault(); if (CAPST !== "busy") submitCap(f.querySelector("input").value); return; }
      if (f.hasAttribute("data-pc-ask")) { e.preventDefault(); var q = f.querySelector("input"); var t = q.value; q.value = ""; say(t); return; }
      if (f.hasAttribute("data-pc-tk")) { e.preventDefault(); var t2 = f.querySelector("input").value; loadTicker(t2, function () { setStrategy(S.strat === "custom" ? "long_call" : S.strat); }); }
    }
    el.addEventListener("click", onClick);
    el.addEventListener("change", onChange);
    el.addEventListener("input", onInput);
    el.addEventListener("submit", onSubmit);
    el.addEventListener("keydown", function (e) { if (e.key === "Escape" && CAPW) closeCap(); });
    el.addEventListener("mousemove", chartHover);
    el.addEventListener("mouseleave", function () { var t = el.querySelector("[data-pc-tip]"), h = el.querySelector("[data-pc-hov]"); if (t) t.hidden = true; if (h) h.style.display = "none"; });
    if (global.ResizeObserver) { var lastW = 0; new global.ResizeObserver(function () { var v = el.querySelector("[data-pc-view]"); if (v && S.view === "chart" && Math.abs((v.clientWidth || 0) - lastW) > 24) { lastW = v.clientWidth; paintView(); } }).observe(el); }

    var api = {
      el: el, S: S, say: say, paint: paint,
      load: function (o) { o = o || {}; if (o.legs && o.legs.length) { S.legs = o.legs.map(function (l) { return Object.assign({ qty: 1, side: 1 }, l); }); S.strat = S.legs.length === 1 && S.legs[0].side > 0 ? (S.legs[0].type === "P" ? "long_put" : "long_call") : "custom"; S.dateIdx = 0; } loadTicker(o.ticker || S.ticker, function () { if (!S.legs.length) setStrategy(S.strat); else { snap(); fill(); save(); } }); },
      refresh: function () { if (S.live && Date.now() - S.chainAt > 60000) loadTicker(S.ticker, function () { fill(); }); }
    };
    paint();
    return api;
  }

  /* ------------------------------------------------------------------ the dashboard: Pro page, Simple screen, mount */
  var CALC = null, PENDING = null;
  function dashboardCalc() {
    if (CALC || !doc) return CALC;
    var box = doc.createElement("div"); box.className = "pcalc-host";
    var send = beacon("/api/public/calc-event", "dashboard");
    CALC = create(box, {
      live: true, store: "ao.calc.v1", track: send,
      chain: function (t) { var sc = /^(SPX|NDX|RUT|XSP)$/.test(t) ? 80 : 60; return global.fetch("/api/chains?symbol=" + encodeURIComponent(t) + "&strikeCount=" + sc + "&includeUnderlyingQuote=true", { credentials: "same-origin" }).then(function (r) { return r.json(); }); },
      levels: function (t) { return global.fetch("/api/dealer/full?ticker=" + encodeURIComponent(t), { credentials: "same-origin" }).then(function (r) { return r.json(); }).then(function (j) { return j && j.ok ? j : null; }); },
      ask: function (q, ctx, t) {
        return global.fetch("/api/ask-ao", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question: (ctx ? ctx + "\n\n" : "") + q, ticker: t, history: [] }) })
          .then(function (r) { return r.json(); }).then(function (b) { return b && typeof b.answer === "string" ? b.answer : null; });
      }
    });
    CALC.load(PENDING || {}); PENDING = null;
    send("view");
    return CALC;
  }
  function attach() {
    if (!doc) return;
    var m = doc.querySelector("[data-pc-mount]"); if (!m) return;
    var c = dashboardCalc(); if (!c) return;
    if (c.el.parentNode !== m) {
      var ae = doc.activeElement, key = ae && c.el.contains(ae) ? ae.getAttribute("data-pc-in") || ae.getAttribute("data-pc-f") : null;
      m.appendChild(c.el); c.refresh();
      if (key) { var n = c.el.querySelector('[data-pc-in="' + key + '"],[data-pc-f="' + key + '"]'); if (n) try { n.focus(); } catch (e) { /* nicety */ } }
      if (c.S.view === "chart") c.paint();
    }
  }
  function open(o) {
    PENDING = o || {}; if (CALC) { CALC.load(PENDING); PENDING = null; }
    var SH = global.AOAlfredShell;
    if (SH && SH._S && SH._S.root && global.AOAlfred && global.AOAlfred.on && global.AOAlfred.on() && SH.go) { SH.go("calc"); try { global.scrollTo(0, 0); } catch (e) { /* nicety */ } return; }
    var btn = doc && doc.querySelector('[data-ao-simple-screen="calc"]');
    if (!btn && doc) { btn = doc.createElement("button"); btn.type = "button"; btn.setAttribute("data-ao-simple-screen", "calc"); btn.style.display = "none"; doc.body.appendChild(btn); global.setTimeout(function () { if (btn.parentNode) btn.parentNode.removeChild(btn); }, 1000); }
    if (btn) btn.click();
  }

  /* Nov 24 (owner: "Calculate button on every contract card"): a small Calc chip beside each contract the desk names
     (the tile's contract, the three-contract rows). One tap opens that contract in the calculator, priced from the chain.
     The chips are added after each redraw, so the cards' own markup is untouched. */
  function parseContract(text, tk) {
    var m = /^\s*(?:([A-Z][A-Z.]{0,6})\s+)?(?:(\d{1,2})\/(\d{1,2})\s+)?(\d+(?:\.\d+)?)([CP])(?:\s+(\d{1,2})\/(\d{1,2}))?\s*$/.exec(String(text || ""));
    if (!m) return null;
    var t = (m[1] || tk || "").toUpperCase(), mo = Number(m[2] || m[6]), dd = Number(m[3] || m[7]);
    if (!t || !mo || !dd) return null;
    var P = E(), today = P ? P.etDay(Date.now()) : new Date().toISOString().slice(0, 10), y = Number(today.slice(0, 4));
    var exp = y + "-" + ("0" + mo).slice(-2) + "-" + ("0" + dd).slice(-2); if (exp < today) exp = (y + 1) + exp.slice(4);
    return { ticker: t, legs: [{ side: 1, type: m[5], strike: Number(m[4]), expiry: exp, qty: 1 }] };
  }
  function chip(c) { var l = c.legs[0]; return '<span class="pcalc-go" role="button" tabindex="0" data-pc-calc="' + esc(c.ticker + "|" + l.expiry + "|" + l.strike + "|" + l.type) + '" title="Open ' + esc(c.ticker + " " + l.strike + l.type) + ' in the profit calculator" aria-label="Open in the profit calculator">Profit calc</span>'; }
  /* Nov 26 (owner, Cockpit screenshot: "why does it say CALC"): the chip is off the tiles, where it was clipped at the
     edge and read as a stray label. It stays on the three-contract rows of an opened setup, with its full name. */
  function decorate() {
    if (!doc || !doc.querySelectorAll) return;
    var rows = doc.querySelectorAll("[data-ao-3c] .ao-3c-r"), i, n, c, t, b;
    for (i = 0; i < rows.length; i++) {
      n = rows[i]; if (n.querySelector(".pcalc-go")) continue;
      if (n.closest && n.closest(".alx-tile, .ds-tile")) continue;
      t = n.parentNode.getAttribute("data-ao-3c"); b = n.querySelector("b"); c = b ? parseContract(b.textContent, t) : null;
      if (c) { n.insertAdjacentHTML("beforeend", chip(c)); if (n.classList) n.classList.add("has-calc"); }
    }
  }
  function onCalcTap(e) {
    var g = e.target && e.target.closest && e.target.closest("[data-pc-calc]"); if (!g) return;
    if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault(); e.stopPropagation(); if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    var p = String(g.getAttribute("data-pc-calc")).split("|");
    open({ ticker: p[0], legs: [{ side: 1, type: p[3], strike: Number(p[2]), expiry: p[1], qty: 1 }] });
  }
  function proPage(K) {
    return K.head("LAB", "Options profit calculator", "Build any trade, see what it can make or lose at each price and date, and ask about it in plain words.") +
      '<div class="pcalc-mount" data-pc-mount></div>';
  }
  function simpleScreen() {
    return '<div class="aov2 pcalc-simple"><header class="pcalc-sh"><h1>Profit Calculator</h1><p>Build a trade and see what it can make or lose at each price and date. Type it in the chat or pick it on the left.</p></header><div class="pcalc-mount" data-pc-mount></div></div>';
  }
  function wire() {
    var SH = global.AOAlfredShell;
    if (SH && SH.registerPage && !SH.PAGES.calc) {
      SH.registerPage("calc", proPage);
      try {
        var lab = (SH.NAV || []).filter(function (g) { return g[0] === "LAB"; })[0];
        if (lab && !lab[1].some(function (x) { return x[0] === "calc"; })) lab[1].splice(1, 0, ["calc", "Profit Calculator"]);
        if (SH.BRIDGE && !SH.BRIDGE.calc) SH.BRIDGE.calc = ["RESEARCH & TOOLS", "Options profit calculator", "Any trade, every price and date, with a chat that builds it.", "rules"];
      } catch (e) { /* the page still opens by its route */ }
    }
    if (global.AOV2Kit && global.AOV2Kit.register && !global.AOV2Kit.has("calc")) global.AOV2Kit.register("calc", { title: "Profit Calculator", simple: simpleScreen, pro: simpleScreen });
  }
  if (doc && !global.__AO_PC_NO_AUTO) {
    wire();
    if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", wire);
    var pend = false;
    if (global.MutationObserver) new global.MutationObserver(function () { if (pend) return; pend = true; (global.requestAnimationFrame || setTimeout)(function () { pend = false; var m = doc.querySelector("[data-pc-mount]"); if (m && (!CALC || CALC.el.parentNode !== m)) attach(); try { decorate(); } catch (e) { /* the cards work without the chip */ } }); }).observe(doc.documentElement, { childList: true, subtree: true });
    doc.addEventListener("click", onCalcTap, true);
    doc.addEventListener("keydown", onCalcTap, true);
  }
  /* Nov 26: the sender for anonymous usage counts. One random id per browser (localStorage "ao.calc.vid"), never
     tied to an account. sendBeacon with text/plain, so a cross-site page needs no preflight. */
  function beacon(url, surface) {
    var vid = null;
    try { vid = global.localStorage.getItem("ao.calc.vid"); } catch (e) { vid = null; }
    if (!vid || !/^[A-Za-z0-9_-]{8,64}$/.test(vid)) {
      vid = global.crypto && global.crypto.randomUUID ? global.crypto.randomUUID() : (Math.random().toString(36).slice(2) + Date.now().toString(36));
      try { global.localStorage.setItem("ao.calc.vid", vid); } catch (e) { /* counted once per page load instead */ }
    }
    var send = function (e, k, src) {
      var o = { e: e, s: surface, v: vid }; if (k) o.k = String(k); if (src) o.src = String(src);
      var body = JSON.stringify(o);
      try { if (global.navigator && global.navigator.sendBeacon && global.navigator.sendBeacon(url, new global.Blob([body], { type: "text/plain" }))) return; } catch (x) { /* fall back */ }
      try { if (global.fetch) global.fetch(url, { method: "POST", body: body, keepalive: true, mode: "no-cors", headers: { "Content-Type": "text/plain" } }).catch(function () {}); } catch (x) { /* counting is best effort */ }
    };
    send.vid = vid; // the sign-up form links an address to this browser's earlier anonymous visits
    return send;
  }
  global.AOProfitCalcUI = { beacon: beacon, encodeTrade: encodeTrade, decodeTrade: decodeTrade, create: create, open: open, attach: attach, wire: wire, _parseContract: parseContract, _decorate: decorate, _chainContract: chainContract, _chainExps: chainExps, _chainStrikes: chainStrikes, _proPage: proPage, _simpleScreen: simpleScreen };
})(typeof window !== "undefined" ? window : this);
