/**
 * ao-profit-calc.js (Nov 24, owner: "can we create our own options profit calculator?", "I want a 1:1 of options profit
 * calculator, can we maybe make it a chat + calculator?"): Alfred's options profit calculator. The same features a
 * standard profit calculator has (strategy picker, legs, a profit and loss table by price and date, a chart, breakevens,
 * max profit and loss, chance of profit, IV and date sliders), in our own design, plus a chat that builds and questions
 * the trade in plain words.
 *
 * This file is the math and the chat, shared by the dashboard (ao-profit-calc-ui.js) and the free page on the website.
 * Pure: no page, no network. Prices are Black-Scholes with each leg's own IV; an option at its expiry is worth what it
 * is in the money. A theoretical value, not a quote. Education only: nothing here tells anyone to trade.
 *
 *   state = { ticker, spot, rate, now, legs: [{ side: 1 long | -1 short, type: "C" | "P" | "S" (shares), strike, expiry
 *             "YYYY-MM-DD", qty, price (per share), iv (decimal, 0.2 = 20%) }] }
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.AOProfitCalc = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  var DAY = 86400000, MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function num(v) { if (v === null || v === undefined || v === "") return null; var n = Number(v); return isFinite(n) ? n : null; }
  function r2(v) { return v == null || !isFinite(v) ? null : Math.round(v * 100) / 100; }
  function ncdf(x) {
    var t = 1 / (1 + 0.2316419 * Math.abs(x)), d = 0.3989422804014327 * Math.exp(-x * x / 2);
    var p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return x >= 0 ? 1 - p : p;
  }
  function npdf(x) { return 0.3989422804014327 * Math.exp(-x * x / 2); }

  /* ------------------------------------------------------------------ time */
  function isDst(day) {
    var d = new Date(day + "T12:00:00Z"), y = d.getUTCFullYear();
    var mar = new Date(Date.UTC(y, 2, 1)), nov = new Date(Date.UTC(y, 10, 1));
    var start = Date.UTC(y, 2, 1 + ((7 - mar.getUTCDay()) % 7) + 7), end = Date.UTC(y, 10, 1 + ((7 - nov.getUTCDay()) % 7));
    return d.getTime() >= start && d.getTime() < end;
  }
  /** 4:00 PM New York on a date, in ms. */
  function closeMs(day) { return Date.parse(day + "T21:00:00Z") - (isDst(day) ? 3600000 : 0); }
  /** "YYYY-MM-DD" in New York. */
  function etDay(ms) {
    try { return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(ms)); } catch (e) { return new Date(ms - 5 * 3600000).toISOString().slice(0, 10); }
  }
  function addDays(day, n) { return new Date(Date.parse(day + "T12:00:00Z") + n * DAY).toISOString().slice(0, 10); }
  function weekday(day) { return new Date(day + "T12:00:00Z").getUTCDay(); }
  /* US market holidays (NYSE), so the table never shows a day the market is shut */
  var HOLIDAYS = { "2026-01-01": 1, "2026-01-19": 1, "2026-02-16": 1, "2026-04-03": 1, "2026-05-25": 1, "2026-06-19": 1, "2026-07-03": 1, "2026-09-07": 1, "2026-11-26": 1, "2026-12-25": 1,
    "2027-01-01": 1, "2027-01-18": 1, "2027-02-15": 1, "2027-03-26": 1, "2027-05-31": 1, "2027-06-18": 1, "2027-07-05": 1, "2027-09-06": 1, "2027-11-25": 1, "2027-12-24": 1 };
  function tradingDay(d) { return weekday(d) !== 0 && weekday(d) !== 6 && !HOLIDAYS[d]; }
  function nextWeekday(day) { var d = day; do { d = addDays(d, 1); } while (!tradingDay(d)); return d; }
  function dayLabel(day) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || "")); return m ? MON[Number(m[2]) - 1] + " " + Number(m[3]) : String(day || ""); }
  /** Years from atMs to the leg's 4:00 PM ET expiry; 0 at or after it. */
  function yearsLeft(expiry, atMs) { return Math.max(0, closeMs(expiry) - atMs) / (365 * DAY); }
  function thirdFriday(y, m) { var f = new Date(Date.UTC(y, m, 1)).getUTCDay(); return new Date(Date.UTC(y, m, 1 + ((5 - f + 7) % 7) + 14)).toISOString().slice(0, 10); }

  /* ------------------------------------------------------------------ pricing */
  /** Black-Scholes price and greeks per share. T years, iv decimal. */
  function bs(S, K, T, iv, call, r) {
    r = r == null ? 0.04 : r;
    if (!(K > 0)) return { price: 0, delta: 0, gamma: 0, theta: 0, vega: 0 };
    if (!(S > 0)) return { price: call ? 0 : K * Math.exp(-r * Math.max(0, T || 0)), delta: call ? 0 : -1, gamma: 0, theta: 0, vega: 0 };
    if (!(T > 0) || !(iv > 0)) { var intr = Math.max(0, call ? S - K : K - S); return { price: intr, delta: call ? (S > K ? 1 : 0) : (S < K ? -1 : 0), gamma: 0, theta: 0, vega: 0 }; }
    var sq = Math.sqrt(T), d1 = (Math.log(S / K) + (r + iv * iv / 2) * T) / (iv * sq), d2 = d1 - iv * sq, df = Math.exp(-r * T);
    var price = call ? S * ncdf(d1) - K * df * ncdf(d2) : K * df * ncdf(-d2) - S * ncdf(-d1);
    var theta = (-(S * npdf(d1) * iv) / (2 * sq) - (call ? r * K * df * ncdf(d2) : -r * K * df * ncdf(-d2))) / 365;
    return { price: price, delta: call ? ncdf(d1) : ncdf(d1) - 1, gamma: npdf(d1) / (S * iv * sq), theta: theta, vega: S * npdf(d1) * sq / 100 };
  }
  function impliedVol(price, S, K, T, call, r) {
    if (!(price > 0 && S > 0 && K > 0 && T > 0)) return null;
    var lo = 0.01, hi = 5;
    if (bs(S, K, T, lo, call, r).price > price || bs(S, K, T, hi, call, r).price < price) return null;
    for (var i = 0; i < 60; i++) { var mid = (lo + hi) / 2; if (bs(S, K, T, mid, call, r).price > price) hi = mid; else lo = mid; }
    return (lo + hi) / 2;
  }
  function mult(leg) { return leg.type === "S" ? 1 : 100; }
  /** One leg's value per share at price S and time atMs, IV moved by ivShift (decimal points, 0.05 = +5). */
  function legValue(leg, S, atMs, r, ivShift) {
    if (leg.type === "S") return S;
    var T = yearsLeft(leg.expiry, atMs), iv = Math.max(0.01, (num(leg.iv) || 0.3) + (ivShift || 0));
    return bs(S, num(leg.strike), T, iv, leg.type === "C", r).price;
  }
  function legsOf(state) { return (state && state.legs || []).filter(function (l) { return l && (l.type === "S" || (num(l.strike) > 0 && /^\d{4}-\d{2}-\d{2}$/.test(String(l.expiry || "")))) && num(l.qty) > 0; }); }
  /** Money paid to open (positive) or received (negative). */
  function netCost(state) { return legsOf(state).reduce(function (s, l) { return s + l.side * l.qty * mult(l) * (num(l.price) || 0); }, 0); }
  /** Profit or loss of the whole position at price S and time atMs. */
  function pnl(state, S, atMs, ivShift) {
    var r = state.rate == null ? 0.04 : state.rate;
    return legsOf(state).reduce(function (s, l) { return s + l.side * l.qty * mult(l) * (legValue(l, S, atMs, r, ivShift) - (num(l.price) || 0)); }, 0);
  }
  /** The first expiry among the option legs (the date the table and the chart run to). */
  function firstExpiry(state) {
    var e = legsOf(state).filter(function (l) { return l.type !== "S"; }).map(function (l) { return l.expiry; }).sort();
    return e[0] || null;
  }
  function greeks(state, atMs) {
    var r = state.rate == null ? 0.04 : state.rate, S = num(state.spot), g = { delta: 0, gamma: 0, theta: 0, vega: 0 };
    legsOf(state).forEach(function (l) {
      var k = l.side * l.qty * mult(l);
      if (l.type === "S") { g.delta += k; return; }
      var b = bs(S, num(l.strike), yearsLeft(l.expiry, atMs), num(l.iv) || 0.3, l.type === "C", r);
      g.delta += k * b.delta; g.gamma += k * b.gamma; g.theta += k * b.theta; g.vega += k * b.vega;
    });
    return { delta: r2(g.delta), gamma: Math.round(g.gamma * 1000) / 1000, theta: r2(g.theta), vega: r2(g.vega) };
  }

  /* ------------------------------------------------------------------ what the trade can do at expiry */
  /** Breakevens, max profit and max loss at the first expiry (null = no limit). */
  function atExpiry(state) {
    var exp = firstExpiry(state), S0 = num(state.spot);
    if (!exp || !(S0 > 0)) return null;
    var at = closeMs(exp), hi = S0 * 4, n = 4000, pts = [];
    var strikes = legsOf(state).filter(function (l) { return l.type !== "S"; }).map(function (l) { return num(l.strike); });
    for (var i = 0; i <= n; i++) pts.push(hi * i / n);
    strikes.forEach(function (k) { pts.push(k); });
    pts = pts.filter(function (x, i, a) { return a.indexOf(x) === i; }).sort(function (a, b) { return a - b; });
    var vals = pts.map(function (S) { return pnl(state, S, at); });
    var maxP = -Infinity, maxL = Infinity, be = [];
    vals.forEach(function (v, i) {
      if (v > maxP) maxP = v; if (v < maxL) maxL = v;
      if (i > 0) { var a = vals[i - 1]; if ((a < 0 && v >= 0) || (a > 0 && v <= 0)) { var x = pts[i - 1] + (pts[i] - pts[i - 1]) * (0 - a) / ((v - a) || 1); if (x > 0.01) be.push(r2(x)); } }
    });
    // the slope past the last point says whether profit or loss keeps growing as price rises
    var up = pnl(state, hi * 1.5, at) - pnl(state, hi, at);
    var unlimitedProfit = up > 1e-6, unlimitedLoss = up < -1e-6;
    // where each max is reached: the stretches of price that hold it ("at or below 700 or at or above 730", "between 705 and 725")
    function where(target) {
      var segs = [], cur = null, tol = Math.max(0.5, Math.abs(target) * 1e-4);
      pts.forEach(function (S, i) { var on = Math.abs(vals[i] - target) <= tol; if (on && !cur) cur = { a: S, b: S }; else if (on) cur.b = S; if (!on && cur) { segs.push(cur); cur = null; } });
      if (cur) segs.push(cur);
      return segs.map(function (s) {
        if (s.a <= 0.01 && s.b >= hi) return "at any price";
        if (s.a <= 0.01) return "at or below " + lv(s.b);
        if (s.b >= hi) return "at or above " + lv(s.a);
        return s.b - s.a < S0 * 0.0005 ? "at " + lv(s.a) : "between " + lv(s.a) + " and " + lv(s.b);
      }).join(" or ");
    }
    return {
      maxProfitWhere: unlimitedProfit ? "if price keeps rising" : where(maxP), maxLossWhere: unlimitedLoss ? "the higher price goes" : where(maxL),
      expiry: exp, breakevens: be.filter(function (x, i, a) { return a.indexOf(x) === i; }),
      maxProfit: unlimitedProfit ? null : r2(maxP), maxLoss: unlimitedLoss ? null : r2(maxL),
      maxProfitAt: unlimitedProfit ? null : pts[vals.indexOf(maxP)], maxLossAt: unlimitedLoss ? null : pts[vals.indexOf(maxL)]
    };
  }
  /** The IV used for odds and the expected move: the average of the option legs' IVs. */
  function avgIv(state) { var o = legsOf(state).filter(function (l) { return l.type !== "S" && num(l.iv) > 0; }); return o.length ? o.reduce(function (s, l) { return s + num(l.iv); }, 0) / o.length : null; }
  /** Chance the trade is worth more than it cost at the first expiry (price lognormal on the legs' IV). */
  function chanceOfProfit(state) {
    var x = atExpiry(state), iv = avgIv(state), S0 = num(state.spot);
    if (!x || !iv || !(S0 > 0)) return null;
    var T = yearsLeft(x.expiry, state.now || Date.now()); if (!(T > 0)) return null;
    var r = state.rate == null ? 0.04 : state.rate, sd = iv * Math.sqrt(T), mu = Math.log(S0) + (r - iv * iv / 2) * T;
    var cdf = function (S) { return S <= 0 ? 0 : ncdf((Math.log(S) - mu) / sd); };
    var at = closeMs(x.expiry), cuts = [0].concat(x.breakevens).concat([Infinity]), p = 0;
    for (var i = 0; i < cuts.length - 1; i++) {
      var a = cuts[i], b = cuts[i + 1], mid = b === Infinity ? a * 1.2 + 1 : (a + b) / 2;
      if (pnl(state, mid, at) > 0) p += (b === Infinity ? 1 : cdf(b)) - cdf(a);
    }
    return Math.round(p * 1000) / 10;
  }
  function expectedMove(state) {
    var exp = firstExpiry(state), iv = avgIv(state), S0 = num(state.spot);
    if (!exp || !iv || !(S0 > 0)) return null;
    var T = yearsLeft(exp, state.now || Date.now());
    return T > 0 ? r2(S0 * iv * Math.sqrt(T)) : null;
  }

  /* ------------------------------------------------------------------ the table and the chart */
  function niceStep(span, rows) {
    var raw = span / rows, p = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10)), n = raw / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
  }
  /** Columns from now to the first expiry: whole days, or hours for a same-day or next-day trade. */
  function columns(state, maxCols) {
    var now = state.now || Date.now(), exp = firstExpiry(state); if (!exp) return [];
    var end = closeMs(exp), today = etDay(now), cols = [];
    if (end <= now) return [{ at: end, label: dayLabel(exp), day: exp, expiry: true }];
    if (end - now <= 2 * DAY) {
      // a same-day or next-day trade: one column an hour while the market is open, then the close
      var step = 3600000;
      for (var t = Math.ceil((now + 60000) / step) * step; t < end; t += step) {
        var mins = etMinutes(t), dd = etDay(t);
        if (mins >= 9 * 60 + 30 && mins <= 16 * 60 && tradingDay(dd)) cols.push({ at: t, label: (dd === today ? "" : WD[weekday(dd)] + " ") + hourLabel(t), day: dd });
      }
      var mx2 = (maxCols || 14) - 2;
      if (cols.length > mx2) { var keep = Math.ceil(cols.length / mx2); cols = cols.filter(function (c, i) { return i % keep === 0; }); }
      return [{ at: now, label: "Now", day: today, now: true }].concat(cols).concat([{ at: end, label: "Close " + dayLabel(exp), day: exp, expiry: true }]);
    }
    var days = [], d = today;
    while (d < exp) { if (tradingDay(d)) days.push(d); d = addDays(d, 1); }
    var mx = (maxCols || 14) - 1, every = Math.max(1, Math.ceil(days.length / mx));
    days.filter(function (x, i) { return i % every === 0; }).forEach(function (x, i) {
      cols.push(x === today ? { at: now, label: "Now", day: x, now: true } : { at: closeMs(x), label: WD[weekday(x)] + " " + dayLabel(x), day: x });
    });
    if (!cols.length || !cols[0].now) cols.unshift({ at: now, label: "Now", day: today, now: true });
    cols.push({ at: end, label: dayLabel(exp), day: exp, expiry: true });
    return cols;
  }
  var WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  function hourLabel(t) { var m = etMinutes(t), h = Math.floor(m / 60), mm = m % 60; return (h % 12 || 12) + (mm ? ":" + ("0" + mm).slice(-2) : "") + (h < 12 ? "a" : "p"); }
  /** Minutes after midnight in New York. */
  function etMinutes(t) { var day = etDay(t), off = isDst(day) ? 4 : 5, d = new Date(t - off * 3600000); return d.getUTCHours() * 60 + d.getUTCMinutes(); }
  /** The profit and loss table: price rows (high to low), time columns, $ and % of the money at risk. */
  function table(state, opts) {
    opts = opts || {};
    var S0 = num(state.spot), cols = columns(state, opts.cols || 14);
    if (!(S0 > 0) || !cols.length) return null;
    var em = expectedMove(state) || S0 * 0.03, span = opts.span || Math.max(em * 4, S0 * 0.04), rows = opts.rows || 25;
    var step = niceStep(span, rows - 1), mid = Math.round(S0 / step) * step, prices = [];
    for (var i = Math.floor(rows / 2); i >= -Math.floor(rows / 2); i--) prices.push(r2(mid + i * step));
    var x = atExpiry(state), risk = x && x.maxLoss != null ? Math.abs(x.maxLoss) : Math.abs(netCost(state)) || null;
    var cells = prices.map(function (S) { return cols.map(function (c) { return r2(pnl(state, S, c.at, opts.ivShift || 0)); }); });
    return { prices: prices, cols: cols, cells: cells, step: step, risk: risk, pct: cells.map(function (row) { return row.map(function (v) { return risk ? Math.round(v / risk * 1000) / 10 : null; }); }) };
  }
  /** Chart lines: profit at expiry and on a chosen date, over a price range. */
  function curve(state, opts) {
    opts = opts || {};
    var S0 = num(state.spot), exp = firstExpiry(state); if (!(S0 > 0) || !exp) return null;
    var em = expectedMove(state) || S0 * 0.03, span = opts.span || Math.max(em * 2.5, S0 * 0.03), lo = Math.max(0.01, S0 - span), hi = S0 + span, n = opts.n || 160;
    var at = opts.at || state.now || Date.now(), exp0 = closeMs(exp), pts = [];
    for (var i = 0; i <= n; i++) { var S = lo + (hi - lo) * i / n; pts.push({ S: r2(S), exp: r2(pnl(state, S, exp0)), on: r2(pnl(state, S, Math.min(at, exp0), opts.ivShift || 0)) }); }
    return { lo: lo, hi: hi, pts: pts };
  }

  /* ------------------------------------------------------------------ strategies */
  var STRATEGIES = [
    ["long_call", "Long call", "Bullish"], ["long_put", "Long put", "Bearish"], ["short_put", "Cash-secured put", "Bullish"], ["covered_call", "Covered call", "Neutral to bullish"],
    ["bull_call", "Bull call spread", "Bullish"], ["bear_put", "Bear put spread", "Bearish"], ["bull_put", "Bull put credit spread", "Bullish"], ["bear_call", "Bear call credit spread", "Bearish"],
    ["long_straddle", "Long straddle", "Big move"], ["long_strangle", "Long strangle", "Big move"], ["short_straddle", "Short straddle", "Quiet"], ["short_strangle", "Short strangle", "Quiet"],
    ["iron_condor", "Iron condor", "Quiet"], ["iron_fly", "Iron butterfly", "Quiet"], ["call_fly", "Call butterfly", "Pin"], ["put_fly", "Put butterfly", "Pin"],
    ["protective_put", "Protective put", "Hedge"], ["custom", "Custom (up to 4 legs)", "Any"]
  ];
  function strikeStep(S) { return S >= 2000 ? 5 : S >= 200 ? 1 : S >= 50 ? 0.5 : 0.5; }
  /** The legs for a strategy around price S on an expiry, priced at the given IV (or the live chain later). */
  function build(key, S, expiry, iv, width) {
    var st = strikeStep(S), atm = Math.round(S / st) * st, w = width || Math.max(st, Math.round(S * 0.01 / st) * st), v = iv || 0.25;
    var L = function (side, type, k) { return { side: side, type: type, strike: r2(k), expiry: expiry, qty: 1, iv: v }; };
    var map = {
      long_call: [L(1, "C", atm)], long_put: [L(1, "P", atm)], short_put: [L(-1, "P", atm - w)], covered_call: [{ side: 1, type: "S", qty: 100, price: r2(S) }, L(-1, "C", atm + w)],
      bull_call: [L(1, "C", atm), L(-1, "C", atm + w)], bear_put: [L(1, "P", atm), L(-1, "P", atm - w)], bull_put: [L(-1, "P", atm - w), L(1, "P", atm - 2 * w)], bear_call: [L(-1, "C", atm + w), L(1, "C", atm + 2 * w)],
      long_straddle: [L(1, "C", atm), L(1, "P", atm)], short_straddle: [L(-1, "C", atm), L(-1, "P", atm)], long_strangle: [L(1, "C", atm + w), L(1, "P", atm - w)], short_strangle: [L(-1, "C", atm + w), L(-1, "P", atm - w)],
      iron_condor: [L(1, "P", atm - 2 * w), L(-1, "P", atm - w), L(-1, "C", atm + w), L(1, "C", atm + 2 * w)], iron_fly: [L(1, "P", atm - w), L(-1, "P", atm), L(-1, "C", atm), L(1, "C", atm + w)],
      call_fly: [L(1, "C", atm - w), Object.assign(L(-1, "C", atm), { qty: 2 }), L(1, "C", atm + w)], put_fly: [L(1, "P", atm - w), Object.assign(L(-1, "P", atm), { qty: 2 }), L(1, "P", atm + w)],
      protective_put: [{ side: 1, type: "S", qty: 100, price: r2(S) }, L(1, "P", atm - w)], custom: [L(1, "C", atm)]
    };
    return (map[key] || map.long_call).map(function (l) { return Object.assign({}, l); });
  }
  /** Fill each option leg's price from Black-Scholes when it has none (labeled an estimate by the screen). */
  function priceMissing(state) {
    var r = state.rate == null ? 0.04 : state.rate, now = state.now || Date.now(), S = num(state.spot);
    (state.legs || []).forEach(function (l) {
      if (l.type === "S") { if (num(l.price) == null && S > 0) l.price = r2(S); return; }
      if (num(l.price) == null && S > 0 && num(l.strike) > 0 && l.expiry) { l.price = r2(bs(S, num(l.strike), yearsLeft(l.expiry, now), num(l.iv) || 0.25, l.type === "C", r).price); l.estimated = true; }
    });
    return state;
  }
  function describe(legs) {
    return (legs || []).map(function (l) {
      if (l.type === "S") return (l.side > 0 ? "Long " : "Short ") + l.qty + " shares" + (num(l.price) != null ? " at $" + Number(l.price).toFixed(2) : "");
      return (l.side > 0 ? "Long " : "Short ") + (l.qty > 1 ? l.qty + "× " : "") + lv(l.strike) + (l.type === "C" ? "C " : "P ") + dayLabel(l.expiry) + (num(l.price) != null ? " at $" + Number(l.price).toFixed(2) : "");
    }).join(", ");
  }
  function lv(v) { v = num(v); return v == null ? "" : (Math.round(v * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 }); }
  function money(v) { v = num(v); if (v == null) return "no limit"; var a = Math.abs(v); return (v < 0 ? "-$" : "$") + a.toLocaleString("en-US", { maximumFractionDigits: a >= 100 ? 0 : 2 }); }

  /* ------------------------------------------------------------------ the chat */
  var STOP = /^(ATM|OTM|ITM|IV|DTE|ET|PM|AM|PL|PNL|USD|BUY|SELL|LONG|SHORT|CALL|CALLS|PUT|PUTS|AT|FOR|IF|WHAT|THE|AND|MY|IS|TO|OF|ON|IN|IT|ME|ADD|SET|MAX|POP|EM|ETF|CSP|OK|HOW|WHY|NOW|EOD|OPEX)$/;
  var WORDS = { long: 1, buy: 1, bought: 1, buying: 1, own: 1, short: -1, sell: -1, sold: -1, selling: -1, write: -1, wrote: -1 };
  var NAMES = [
    [/iron\s*condor/, "iron_condor"], [/iron\s*fly|iron\s*butterfly/, "iron_fly"], [/call\s*(butter)?fly/, "call_fly"], [/put\s*(butter)?fly/, "put_fly"],
    [/bull\s*call|call\s*debit|call\s*vertical/, "bull_call"], [/bear\s*put|put\s*debit|put\s*vertical/, "bear_put"], [/bull\s*put|put\s*credit/, "bull_put"], [/bear\s*call|call\s*credit/, "bear_call"],
    [/short\s*straddle|sell(ing)?\s*(a\s*)?straddle/, "short_straddle"], [/short\s*strangle|sell(ing)?\s*(a\s*)?strangle/, "short_strangle"], [/straddle/, "long_straddle"], [/strangle/, "long_strangle"],
    [/covered\s*call/, "covered_call"], [/cash[\s-]*secured|csp\b/, "short_put"], [/protective\s*put|married\s*put/, "protective_put"],
    [/butterfly|\bfly\b/, "call_fly"]
  ];
  /** "11/28", "nov 28", "friday", "today", "0dte", "tomorrow", "1dte", "next friday", "dec monthly" -> "YYYY-MM-DD". */
  function parseDate(t, today) {
    var m, y = Number(today.slice(0, 4));
    if (/\b0\s*dte\b|\btoday\b/.test(t)) return today;
    if (/\b1\s*dte\b|\btomorrow\b/.test(t)) return nextWeekday(today);
    var re = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b(?!\s*\/)/g, hit = null;
    while (!hit && (m = re.exec(t))) { if (Number(m[1]) >= 1 && Number(m[1]) <= 12 && Number(m[2]) >= 1 && Number(m[2]) <= 31 && !/\/\s*$/.test(t.slice(0, m.index))) hit = m; }
    if ((m = hit)) { var yy = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : y; var d = yy + "-" + ("0" + m[1]).slice(-2) + "-" + ("0" + m[2]).slice(-2); if (!m[3] && d < today) d = (y + 1) + d.slice(4); return d; }
    var mi = -1; MON.forEach(function (x, i) { if (new RegExp("\\b" + x.toLowerCase() + "[a-z]*\\.?\\s+(\\d{1,2})\\b").test(t)) mi = i; });
    if (mi >= 0) { m = new RegExp("\\b" + MON[mi].toLowerCase() + "[a-z]*\\.?\\s+(\\d{1,2})\\b").exec(t); var d2 = y + "-" + ("0" + (mi + 1)).slice(-2) + "-" + ("0" + m[1]).slice(-2); if (d2 < today) d2 = (y + 1) + d2.slice(4); return d2; }
    if ((m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+monthly\b/.exec(t)) || /\bmonthly\b/.test(t)) {
      var cm = m ? MON.map(function (x) { return x.toLowerCase(); }).indexOf(m[1]) : Number(today.slice(5, 7)) - 1, cy = y, f = thirdFriday(cy, cm);
      if (f < today) { cm += 1; if (cm > 11) { cm = 0; cy += 1; } f = thirdFriday(cy, cm); }
      return f;
    }
    var days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
    for (var i = 1; i <= 5; i++) {
      if (new RegExp("\\b" + days[i] + "\\b|\\b" + days[i].slice(0, 3) + "\\b").test(t)) {
        var d3 = today; while (weekday(d3) !== i) d3 = addDays(d3, 1);
        if (/\bnext\s+(week|\w+day)\b/.test(t)) d3 = addDays(d3, 7);
        return d3;
      }
    }
    if (/\bnext\s+week\b/.test(t)) { var d4 = addDays(today, 1); while (weekday(d4) !== 5) d4 = addDays(d4, 1); return addDays(d4, 7); }
    if (/\bthis\s+week\b|\bweekly\b/.test(t)) { var d5 = today; while (weekday(d5) !== 5) d5 = addDays(d5, 1); return d5; }
    return null;
  }
  /** Read one message. Returns { kind: "build" | "edit" | "answer" | "unknown", state?, text }. state is a new copy. */
  function chat(message, state, opts) {
    opts = opts || {};
    var raw = String(message || "").trim(), t = raw.toLowerCase().replace(/[,]/g, " ");
    var st = JSON.parse(JSON.stringify(state || { legs: [] })); st.legs = st.legs || [];
    var now = st.now || Date.now(), today = etDay(now), m;
    if (!raw) return { kind: "unknown", text: "Type a trade, like \"long SPY 720 call Friday at 3.20\", or ask \"what's my breakeven?\"" };
    if (/^(clear|reset|start over|new trade)\b/.test(t)) { st.legs = []; return { kind: "edit", state: st, text: "Cleared. Type a trade to start again." } }
    var tk = (m = /\$([a-z]{1,5})\b/.exec(t)) ? m[1].toUpperCase() : (m = /\b(spx|spy|qqq|iwm|ndx|dia|xsp|rut|tsla|meta|amd|nvda|mu|aapl|amzn|msft|googl|goog|nflx|pltr|coin|smci|avgo|hood|mstr)\b/.exec(t)) ? m[1].toUpperCase() : null;
    if (!tk) { var caps = raw.match(/\b[A-Z]{2,5}\b/g) || []; caps = caps.filter(function (w) { return !STOP.test(w); }); if (caps.length) tk = caps[0]; }
    var date = parseDate(t, today);

    // questions about the trade on screen
    var have = legsOf(st).length > 0;
    var whatIf = /\b(?:what\s+if|if)\b.*?\b(?:at|hits?|is|goes\s+to|gets\s+to|closes?(?:\s+at)?|reaches|to)\s*\$?(\d+(?:\.\d+)?)/.exec(t);
    if (whatIf) whatIf = [whatIf[0], "", whatIf[1]];
    if (have && whatIf) {
      var px = Number(whatIf[2]), when = date ? Math.min(closeMs(date), closeMs(firstExpiry(st))) : closeMs(firstExpiry(st));
      var v = pnl(st, px, when, 0);
      return { kind: "answer", text: "If " + (st.ticker || "it") + " is at " + lv(px) + " " + (date ? "at the close on " + dayLabel(date > firstExpiry(st) ? firstExpiry(st) : date) : "at expiry (" + dayLabel(firstExpiry(st)) + ")") + ", the trade is " + (v >= 0 ? "up " : "down ") + money(Math.abs(v)).replace("-", "") + " (theoretical, at today's IV)." };
    }
    if (have && (m = /\biv\s+(up|down|rises?|drops?|falls?|crush(?:es)?|[+-]?\d+)\s*(?:by\s*)?(\d+(?:\.\d+)?)?/.exec(t))) {
      var amt = num(m[2]) != null ? num(m[2]) : num(m[1]) != null ? Math.abs(num(m[1])) : 5, sign = /down|drop|fall|crush|-/.test(m[1]) ? -1 : 1;
      var now0 = pnl(st, num(st.spot), now, 0), moved = pnl(st, num(st.spot), now, sign * amt / 100);
      return { kind: "answer", text: "If IV moves " + (sign > 0 ? "up " : "down ") + amt + " points right now, the trade goes from " + money(now0) + " to " + money(moved) + " at today's price." };
    }
    if (have && /break\s*-?even/.test(t)) { var x = atExpiry(st); return { kind: "answer", text: x && x.breakevens.length ? "Breakeven at expiry (" + dayLabel(x.expiry) + "): " + x.breakevens.map(lv).join(" and ") + "." : "There is no breakeven in range at expiry." }; }
    if (have && /max(imum)?\s*(profit|gain)|most\s+i\s+can\s+(make|win)/.test(t)) { var x2 = atExpiry(st); return { kind: "answer", text: x2 ? (x2.maxProfit == null ? "Max profit has no limit if price keeps rising." : "Max profit at expiry is " + money(x2.maxProfit) + ", " + x2.maxProfitWhere + ".") : "Add a trade first." }; }
    if (have && /max(imum)?\s*(loss|risk)|most\s+i\s+can\s+lose|risk\b/.test(t)) { var x3 = atExpiry(st); return { kind: "answer", text: x3 ? (x3.maxLoss == null ? "Max loss has no limit: a short call loses more the higher price goes." : "Max loss at expiry is " + money(Math.abs(x3.maxLoss)) + ", " + x3.maxLossWhere + ".") : "Add a trade first." }; }
    if (have && /(chance|probability|odds|pop)\b/.test(t)) { var c = chanceOfProfit(st); return { kind: "answer", text: c == null ? "The chance of profit needs an IV and time left." : "About " + c + "% chance the trade is worth more than it cost at " + dayLabel(firstExpiry(st)) + "'s close, from the legs' IV. A model estimate, not a promise." }; }
    if (have && /\b(greeks?|delta|theta|gamma|vega)\b/.test(t)) { var g = greeks(st, now); return { kind: "answer", text: "Position greeks now: delta " + g.delta + " (shares of exposure), gamma " + g.gamma + ", theta " + money(g.theta) + " a day, vega " + money(g.vega) + " per IV point." }; }
    if (have && /expected\s+move|how\s+far/.test(t)) { var e = expectedMove(st); return { kind: "answer", text: e == null ? "No expected move without IV and time left." : "Options price about ±" + lv(e) + " by " + dayLabel(firstExpiry(st)) + " (one standard move)." }; }
    if (have && (m = /\b(?:make\s+it|change\s+(?:it\s+)?to|set\s+(?:it\s+)?to)\s+(\d+)\s*(?:x|contracts?|lots?)?\s*$/.exec(t))) {
      var opt0 = st.legs.filter(function (l) { return l.type !== "S"; }), base = Math.min.apply(null, opt0.map(function (l) { return l.qty; }).concat([1e9])), f = Number(m[1]) / (base || 1);
      st.legs.forEach(function (l) { l.qty = Math.max(1, Math.round(l.qty * f)); });
      return { kind: "edit", state: st, text: "Sized the trade to " + m[1] + (Number(m[1]) === 1 ? " contract." : " contracts.") };
    }
    if (have && (m = /\bremove\s+leg\s*(\d)\b/.exec(t))) { st.legs.splice(Number(m[1]) - 1, 1); return { kind: "edit", state: st, text: "Removed leg " + m[1] + "." }; }

    // a question ("is this better than the 715 call?", "how does an iron condor work?") is never read as a new trade
    if (/\?\s*$/.test(t) && !/^\s*(buy|sell|long|short|add|build|make|set up|open)\b/.test(t) || /^\s*(is|are|should|would|could|can|why|how|which|does|do|did|will|explain|compare|tell me)\b/.test(t)) {
      return { kind: "unknown", question: true, text: have ? "I can answer breakeven, max profit, max loss, chance of profit, greeks, \"what if " + (st.ticker || "it") + " is at a price on a date\" or \"IV down 5\" here. For anything else, ask Alfred from the top bar." : "Type a trade first, like \"long SPY 720 call Friday at 3.20\"." };
    }
    // the numbers left once the date, the price and the size are taken out are the strikes
    var price = (m = /(?:@|\bat\b|\bfor\b|\bpaid\b|\bcredit\b|\bdebit\b|\bcost\b)\s*(?:a\s+)?\$?(\d+(?:\.\d+)?)/.exec(t)) ? Number(m[1]) : null;
    var qty = (m = /\b(\d+)\s*(?:x\b|contracts?\b|lots?\b)/.exec(t)) || (m = /\b(?:buy|sell|long|short|bought|sold|write)\s+(\d{1,3})\b(?!\s*(?:c|p|calls?|puts?)\b)(?!\s*[\/.]\d)/.exec(t)) ? Number(m[1]) : 1;
    var tc = t.replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b(?!\s*\/)/g, function (s, i) { var p = s.split("/").map(Number); return /\/\s*$/.test(t.slice(0, i)) || p[0] < 1 || p[0] > 12 || p[1] < 1 || p[1] > 31 ? s : " "; })
      .replace(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b/g, " ")
      .replace(/(?:@|\bat\b|\bfor\b|\bpaid\b|\bcredit\b|\bdebit\b|\bcost\b)\s*(?:a\s+)?\$?\d+(?:\.\d+)?/g, " ")
      .replace(/\b\d+\s*(?:x\b|contracts?\b|lots?\b)/g, " ").replace(/\b[01]\s*dte\b/g, " ")
      .replace(/\b(buy|sell|long|short|bought|sold|write)\s+\d{1,3}\b(?!\s*(?:c|p|calls?|puts?)\b)/g, "$1 ");
    var slash = (m = /(\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)+)/.exec(tc)) ? m[1].split("/").map(function (s) { return Number(s.trim()); }) : null;
    var nums = (tc.match(/\b\d+(?:\.\d+)?(?=\s*(?:\/|$|\s|c\b|p\b|calls?\b|puts?\b))/g) || []).map(Number).filter(function (n) { return n > 0 && n < 100000; });
    var named = null; NAMES.forEach(function (n) { if (!named && n[0].test(t)) named = n[1]; });
    var S = num(st.spot) || num(opts.spot);
    if (named) {
      if (tk) st.ticker = tk;
      var exp = date || st.legs.length && st.legs[0].expiry || nextWeekday(today);
      var legs = build(named, S || (slash ? slash[0] : 100), exp, opts.iv || 0.25);
      if (slash) {
        var ks = slash.slice().sort(function (a, b) { return a - b; }), opt = legs.filter(function (l) { return l.type !== "S"; });
        var order = opt.map(function (l, i) { return i; }).sort(function (a, b) { return opt[a].strike - opt[b].strike; });
        var uniq = opt.map(function (l) { return l.strike; }).filter(function (x, i, a) { return a.indexOf(x) === i; }).sort(function (a, b) { return a - b; });
        if (ks.length === opt.length) order.forEach(function (li, i) { opt[li].strike = ks[i]; });
        else if (ks.length === uniq.length) opt.forEach(function (l) { l.strike = ks[uniq.indexOf(l.strike)]; }); // flies, iron fly: 3 strikes for 4 legs
      } else if (nums.length) {
        var opt2 = legs.filter(function (l) { return l.type !== "S"; }), uq = opt2.map(function (l) { return l.strike; }).filter(function (x, i, a) { return a.indexOf(x) === i; }).sort(function (a, b) { return a - b; });
        var ns = nums.slice().sort(function (a, b) { return a - b; });
        if (ns.length === uq.length) opt2.forEach(function (l) { l.strike = ns[uq.indexOf(l.strike)]; });
        else if (ns.length === 1) { var mid = uq[Math.floor(uq.length / 2)], d = /strangle|condor|bull_put|bear_call|short_put|covered|protective/.test(named) ? 0 : ns[0] - mid; if (d) opt2.forEach(function (l) { l.strike = r2(l.strike + d); }); else if (uq.length === 1) opt2.forEach(function (l) { l.strike = ns[0]; }); }
      }
      legs.forEach(function (l) { if (l.type !== "S") l.qty = l.qty * qty; else l.qty = 100 * qty; });
      st.legs = legs;
      if (price != null && legs.length) { st.netPrice = price; st.legs.forEach(function (l) { delete l.price; }); }
      return { kind: "build", state: st, needsPrices: true, text: "Built a " + STRATEGIES.filter(function (s) { return s[0] === named; })[0][1].toLowerCase() + (st.ticker ? " on " + st.ticker : "") + ": " + describe(legs) + "." };
    }
    // single legs: "long SPY 720 call friday at 3.20", "sell 2 qqq 640p 11/28 for 1.10", "add a 730c"
    var leg = (m = /\b(\d+(?:\.\d+)?)\s*(c|p|call|put)s?\b/.exec(tc)) || (m = /\b(call|put)s?\s+(?:at\s+)?(?:the\s+)?(\d+(?:\.\d+)?)\b/.exec(tc));
    if (leg) {
      var strike = /^\d/.test(leg[1]) ? Number(leg[1]) : Number(leg[2]), typ = /^\d/.test(leg[1]) ? leg[2] : leg[1];
      var side = 1, at = Infinity; Object.keys(WORDS).forEach(function (w) { var i = t.search(new RegExp("\\b" + w + "\\b")); if (i >= 0 && i < at) { at = i; side = WORDS[w]; } });
      var add = /\badd\b|\balso\b|\bplus\b/.test(t) && st.legs.length < 4;
      if (tk && tk !== st.ticker && !add) { st.ticker = tk; }
      var nl = { side: side, type: /^c/.test(typ) ? "C" : "P", strike: strike, expiry: date || (st.legs.length && st.legs[0].expiry) || nextWeekday(today), qty: qty, iv: opts.iv || 0.25 };
      if (price != null) nl.price = price;
      st.legs = add ? st.legs.concat([nl]) : [nl];
      return { kind: "build", state: st, needsPrices: price == null, text: (add ? "Added " : "Set up ") + describe([nl]) + (st.ticker ? " on " + st.ticker : "") + "." };
    }
    // "long SPY call Friday": no strike given, so the one nearest the price (the screen picks it from the chain)
    if ((m = /\b(calls?|puts?)\b/.exec(tc)) && !/\b(break\s*-?even|max|chance|odds|greeks?|what|why|how)\b/.test(t)) {
      var side2 = 1, at2 = Infinity; Object.keys(WORDS).forEach(function (w) { var i = t.search(new RegExp("\\b" + w + "\\b")); if (i >= 0 && i < at2) { at2 = i; side2 = WORDS[w]; } });
      var add2 = /\badd\b|\balso\b|\bplus\b/.test(t) && st.legs.length < 4;
      if (tk && !add2) st.ticker = tk;
      var S2 = tk && tk !== (state && state.ticker) ? null : S, st2 = S2 > 0 ? strikeStep(S2) : 1;
      var al = { side: side2, type: /^c/.test(m[1]) ? "C" : "P", strike: S2 > 0 ? r2(Math.round(S2 / st2) * st2) : null, atm: true, expiry: date || (st.legs.length && st.legs[0].expiry) || nextWeekday(today), qty: qty, iv: opts.iv || 0.25 };
      if (price != null) al.price = price;
      st.legs = add2 ? st.legs.concat([al]) : [al];
      return { kind: "build", state: st, needsPrices: price == null, text: (add2 ? "Added " : "Set up ") + describe([al]).replace(/^(Long|Short) (\d+× )?/, "$1 $2at-the-money ") + (st.ticker ? " on " + st.ticker : "") + "." };
    }
    if (tk && !have) { st.ticker = tk; return { kind: "edit", state: st, text: "Ticker set to " + tk + ". Now pick a strategy or type a leg, like \"long 720 call Friday\"." }; }
    return { kind: "unknown", text: have ? "Ask about this trade: breakeven, max profit, max loss, chance of profit, greeks, \"what if " + (st.ticker || "it") + " is at " + lv((S || 100) * 1.01) + " Friday\", or \"IV down 5\"." : "Type a trade, like \"long SPY 720 call Friday at 3.20\" or \"iron condor QQQ 620/625/655/660 next Friday\"." };
  }
  /** Spread a whole-trade price ("iron condor ... for 1.20 credit") over the legs in proportion to their model values. */
  function spreadNetPrice(state) {
    var p = num(state.netPrice); if (p == null) return state;
    var r = state.rate == null ? 0.04 : state.rate, now = state.now || Date.now(), S = num(state.spot), opt = (state.legs || []).filter(function (l) { return l.type !== "S"; });
    var vals = opt.map(function (l) { return bs(S, num(l.strike), yearsLeft(l.expiry, now), num(l.iv) || 0.25, l.type === "C", r).price; });
    var net = opt.reduce(function (s, l, i) { return s + l.side * l.qty * vals[i]; }, 0), q = opt.length ? opt[0].qty : 1;
    if (!net) return state;
    var k = (net > 0 ? 1 : -1) * p * q / net;
    opt.forEach(function (l, i) { l.price = r2(Math.abs(vals[i] * k)); });
    delete state.netPrice;
    return state;
  }

  return {
    bs: bs, impliedVol: impliedVol, legValue: legValue, pnl: pnl, netCost: netCost, greeks: greeks, atExpiry: atExpiry, chanceOfProfit: chanceOfProfit,
    expectedMove: expectedMove, table: table, curve: curve, columns: columns, build: build, priceMissing: priceMissing, spreadNetPrice: spreadNetPrice,
    describe: describe, chat: chat, parseDate: parseDate, STRATEGIES: STRATEGIES, firstExpiry: firstExpiry, yearsLeft: yearsLeft, closeMs: closeMs, etDay: etDay,
    nextWeekday: nextWeekday, dayLabel: dayLabel, money: money, lv: lv, avgIv: avgIv, strikeStep: strikeStep
  };
});
