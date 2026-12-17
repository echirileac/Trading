// NATGAS live forecast builder.
// Runs in GitHub Actions about every 5 minutes. No dependencies (Node 20+).
// 1. Fetches prices: CNBC live quote + self-maintained daily history for futures, Twelve Data for other markets.
//    (Yahoo Finance blocks GitHub's servers with HTTP 429; it is only tried when USE_YAHOO=1.)
// 2. Fetches headlines from trusted outlets (Google News RSS filtered by source + EIA RSS) every refresh (NEWS_EVERY_MIN, 5).
//    `--watch N` runs the 1-minute news watcher instead (see "News watcher" near the end): important news to Telegram.
// 3. Scores news sentiment and technical signals, then builds 1/3/5-trading-day forecasts.
// 4. Reads the 15-minute, 1-hour and daily charts together (scripts/mtf.mjs): trend, momentum, classic patterns.
// 5. Writes site/data/*.json for the static page.

import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pbkdf2Sync, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import * as MTF from './mtf.mjs';
import * as LEARN from './learn.mjs';
import * as LEAN from './lean.mjs';
import * as WX from './weather.mjs';
import * as FADE from './newsfade.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'site', 'data', 'latest.json');
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';
// news refresh: every build (5 min) once a Google AI key judges the headlines; without one, every 15 min as before so
// the faster pace does not use up the free Groq allowance that the analyst notes need
const NEWS_EVERY_MIN = process.env.GEMINI_API_KEY ? Number(process.env.NEWS_EVERY_MIN || 15) : Math.max(15, Number(process.env.NEWS_EVERY_MIN || 15));
const OFFLINE = process.env.OFFLINE_FIXTURES; // folder with fixtures for local testing
const FAILED = []; // every failed source, for diagnostics
const USE_YAHOO = process.env.USE_YAHOO === '1'; // off: Yahoo answers HTTP 429 to GitHub Actions on every run

// ---------- password lock ----------
// With the SITE_PASSWORD secret set, every data file is published encrypted (gzip, then AES-256-GCM with a key made from the
// password by PBKDF2-SHA256), so the page shows nothing until the password is typed. SITE_PASSWORD_OLD is only needed while
// changing or removing the password: this build reads back the data published under the old one and republishes it.
const LOCK_KDF = { alg: 'PBKDF2-SHA256', salt: 'market-watch-lock-v1', iter: 600000 };
const lockKey = (pw) => (pw ? pbkdf2Sync(pw, LOCK_KDF.salt, LOCK_KDF.iter, 32, 'sha256') : null);
const LOCK_KEY = lockKey(process.env.SITE_PASSWORD || '');
const READ_KEYS = [LOCK_KEY, lockKey(process.env.SITE_PASSWORD_OLD || '')].filter(Boolean);
function seal(obj) {
  const txt = JSON.stringify(obj);
  if (!LOCK_KEY) return txt;
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', LOCK_KEY, iv);
  const ct = Buffer.concat([c.update(gzipSync(txt)), c.final(), c.getAuthTag()]); // tag last, as the browser expects
  // `at` (build time only) stays readable so the workflow can check that the live site serves this build
  return JSON.stringify({ enc: 1, ...(obj?.generatedAt ? { at: obj.generatedAt } : {}), kdf: LOCK_KDF, iv: iv.toString('base64'), ct: ct.toString('base64') });
}
// Plain files pass through; a locked file is opened with the current or the old password, or comes back null.
function unseal(j) {
  if (!j || j.enc !== 1) return j;
  const iv = Buffer.from(j.iv, 'base64'), buf = Buffer.from(j.ct, 'base64');
  for (const k of READ_KEYS) {
    try {
      const d = createDecipheriv('aes-256-gcm', k, iv);
      d.setAuthTag(buf.subarray(-16));
      return JSON.parse(gunzipSync(Buffer.concat([d.update(buf.subarray(0, -16)), d.final()])).toString('utf8'));
    } catch { /* next key */ }
  }
  if (!unseal.warned) {
    unseal.warned = true;
    console.log(`::error title=Password lock::the live site's data is locked with a password this build does not have (SITE_PASSWORD ${LOCK_KEY ? 'is set but different' : 'is empty'}${READ_KEYS.length > (LOCK_KEY ? 1 : 0) ? ', SITE_PASSWORD_OLD did not match either' : ''}). When changing or removing the password, put the previous one in the SITE_PASSWORD_OLD secret.`);
  }
  return null;
}

// ---------- helpers ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url, { type = 'text', timeout = 15000, retries = 1 } = {}) {
  if (OFFLINE) return offline(url, type);
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), timeout);
      const res = await fetch(url, { headers: type === 'json' ? { 'User-Agent': UA, Accept: 'application/json,text/plain,*/*', 'Accept-Language': 'en-US,en;q=0.9' } : { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/rss+xml,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9', 'Upgrade-Insecure-Requests': '1', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'none' }, signal: ctl.signal });
      clearTimeout(t);
      if (!res.ok) { let msg = ''; try { const t = await res.text(); msg = (JSON.parse(t).message || '').slice(0, 160); } catch { /* not json */ } throw new Error(`HTTP ${res.status}${msg ? ' - ' + msg : ''}`); }
      return type === 'json' ? await res.json() : await res.text();
    } catch (e) {
      lastErr = e;
      await sleep(800);
    }
  }
  throw new Error(`${new URL(url).host}: ${lastErr?.message || lastErr}`);
}
async function offline(url, type) {
  const map = JSON.parse(await readFile(join(OFFLINE, 'map.json'), 'utf8'));
  const key = Object.keys(map).find((k) => url.includes(k));
  if (!key) throw new Error(`no fixture for ${url}`);
  const txt = await readFile(join(OFFLINE, map[key]), 'utf8');
  return type === 'json' ? JSON.parse(txt) : txt;
}
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const stdev = (a) => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, a.length - 1)); };
const sma = (a, n) => (a.length >= n ? mean(a.slice(-n)) : null);
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const round = (x, d = 3) => (x == null || !isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
function normCdf(x) { // Abramowitz-Stegun
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp(-x * x / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}
function nyParts(date) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  const o = Object.fromEntries(f.formatToParts(date).map((p) => [p.type, p.value]));
  return { wd: o.weekday, y: +o.year, m: +o.month, d: +o.day, h: +o.hour % 24, min: +o.minute };
}
function marketStatus(now) {
  // CME Henry Hub (NG) Globex: Sun 18:00 – Fri 17:00 ET, daily break 17:00–18:00 ET.
  const p = nyParts(now);
  const hm = p.h * 60 + p.min;
  if (p.wd === 'Sat') return 'closed';
  if (p.wd === 'Sun') return hm >= 18 * 60 ? 'open' : 'closed';
  if (p.wd === 'Fri' && hm >= 17 * 60) return 'closed';
  if (hm >= 17 * 60 && hm < 18 * 60) return 'break';
  return 'open';
}
// ---------- exchange holidays ----------
// 'us': NYSE / Nasdaq full closures, which CME also uses for energy settlements (NATGAS): on these days there is
//       no settlement and trading counts towards the next day.
// 'ice': ICE Brent: only New Year's Day, Good Friday and Christmas Day stop it.
// 'none': currencies, spot metals and crypto.
function easterSunday(y) { // anonymous Gregorian algorithm
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return Date.UTC(y, month - 1, day);
}
const HOL_CACHE = new Map();
function exchangeHolidays(y, kind) {
  const key = `${kind}:${y}`;
  if (HOL_CACHE.has(key)) return HOL_CACHE.get(key);
  const iso = (t) => new Date(t).toISOString().slice(0, 10);
  const nth = (mon, wd, n) => { const first = new Date(Date.UTC(y, mon, 1)).getUTCDay(); return Date.UTC(y, mon, 1 + ((wd - first + 7) % 7) + 7 * (n - 1)); };
  const lastMon = (mon) => { const last = new Date(Date.UTC(y, mon + 1, 0)); return Date.UTC(y, mon, last.getUTCDate() - ((last.getUTCDay() + 6) % 7)); };
  // a fixed-date holiday on Saturday is observed on Friday, on Sunday on Monday (New Year's Day on a Saturday is not moved into December)
  const observed = (mon, day, moveBack = true) => { const t = Date.UTC(y, mon, day), w = new Date(t).getUTCDay(); return w === 6 ? (moveBack ? t - 864e5 : null) : w === 0 ? t + 864e5 : t; };
  const goodFriday = easterSunday(y) - 2 * 864e5;
  let days = [];
  if (kind === 'us') days = [observed(0, 1, false), nth(0, 1, 3), nth(1, 1, 3), goodFriday, lastMon(4), observed(5, 19), observed(6, 4), nth(8, 1, 1), nth(10, 4, 4), observed(11, 25)];
  else if (kind === 'ice') days = [observed(0, 1, false), goodFriday, observed(11, 25)];
  const set = new Set(days.filter((t) => t != null).map(iso));
  HOL_CACHE.set(key, set);
  return set;
}
// which holiday calendar a market follows
function holKind(m) {
  const c = m?.category;
  if (m?.id === 'NATGAS' || /natural gas|nat-?gas/i.test(`${m?.name || ''}`)) return 'us';
  if (c === 'energy') return 'ice';
  if (c === 'equity' || c === 'etf' || c === 'index') return 'us';
  return 'none';
}
const isSession = (t, kind, everyDay) => { const d = new Date(t); const w = d.getUTCDay(); if (!everyDay && (w === 0 || w === 6)) return false; return kind === 'none' || !kind || !exchangeHolidays(d.getUTCFullYear(), kind).has(d.toISOString().slice(0, 10)); };
function nextSessions(now, h, everyDay, kind) {
  // h-th next daily close after today (weekends and exchange holidays skipped unless the market trades every day, e.g. crypto)
  let d = new Date(new Date(now).toISOString().slice(0, 10) + 'T00:00:00Z');
  for (let k = 0; k < h;) { d = new Date(d.getTime() + 864e5); if (isSession(d, kind, everyDay)) k++; }
  return d;
}
const US_CASH = ['equity', 'etf', 'index']; // close 16:00 New York; currencies, metals and oil roll at 17:00
function targetClose(now, h, calendar, category, kind) {
  // Same rule for every market: the h-th daily close that is at least ~6 hours away.
  // Before this, non-futures markets counted from the UTC date, so late in the US evening the "1-day" forecast pointed two closes ahead.
  if (calendar === 'ng') return targetSettle(new Date(now), h, 8 * 60 + 30, kind);
  if (calendar === 'daily') { // crypto: daily bars close at 24:00 UTC
    const d = new Date(now); let t = Date.parse(d.toISOString().slice(0, 10) + 'T00:00:00Z');
    if (d.getUTCHours() >= 18) t += 864e5;
    return new Date(t + (h - 1) * 864e5);
  }
  return targetSettle(new Date(now), h, US_CASH.includes(category) ? 10 * 60 : 11 * 60, kind);
}
function targetSettle(now, h, cutoffMin = 8 * 60 + 30, kind = 'none') {
  // NG settles at 14:30 ET. Horizon h = the h-th settlement at least ~6 hours from now (weekends and the market's exchange holidays skipped).
  // cutoffMin = the close minus 6 hours, in New York minutes of the day (08:30 for NG).
  const p = nyParts(now);
  let d = new Date(Date.UTC(p.y, p.m - 1, p.d));
  const isWeekend = (x) => !isSession(x, kind);
  const nowMin = p.h * 60 + p.min;
  if (isWeekend(d) || nowMin > cutoffMin) { do { d = new Date(d.getTime() + 864e5); } while (isWeekend(d)); }
  for (let k = 1; k < h; k++) { do { d = new Date(d.getTime() + 864e5); } while (isWeekend(d)); }
  return d;
}

// ---------- prices ----------
function parseYahoo(j) {
  const r = j?.chart?.result?.[0];
  if (!r) throw new Error('yahoo: empty result');
  const q = r.indicators?.quote?.[0] || {};
  const rows = (r.timestamp || []).map((t, i) => ({ t: t * 1000, o: q.open?.[i], h: q.high?.[i], l: q.low?.[i], c: q.close?.[i] }))
    .filter((x) => x.c != null && isFinite(x.c));
  return { meta: r.meta || {}, rows };
}
// Yahoo rate-limits cookie-less requests from cloud IPs (HTTP 429). Get a session cookie + crumb first, like a browser.
let YSESSION = null;
async function yahooSession() {
  if (YSESSION) return YSESSION;
  const r1 = await fetch('https://fc.yahoo.com/', { headers: { 'User-Agent': UA }, redirect: 'manual' }).catch(() => null);
  const cookies = (r1?.headers?.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
  let crumb = '';
  for (const h of ['query2', 'query1']) {
    try {
      const r2 = await fetch(`https://${h}.finance.yahoo.com/v1/test/getcrumb`, { headers: { 'User-Agent': UA, Cookie: cookies } });
      if (r2.ok) { crumb = (await r2.text()).trim(); if (crumb && !crumb.includes('<')) break; }
    } catch { /* try next */ }
  }
  YSESSION = { cookies, crumb };
  return YSESSION;
}
async function yahoo(range, interval, sym = 'NG=F') {
  if (OFFLINE) return parseYahoo(await get(`https://query2.finance.yahoo.com/v8/finance/chart/${sym}?range=${range}&interval=${interval}`, { type: 'json' }));
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  let err;
  for (let attempt = 0; attempt < 2; attempt++) {
    const ses = attempt === 0 ? { cookies: '', crumb: '' } : await yahooSession();
    for (const h of hosts) {
      try {
        const url = `https://${h}/v8/finance/chart/${encodeURIComponent(sym)}?range=${range}&interval=${interval}&includePrePost=false${ses.crumb ? '&crumb=' + encodeURIComponent(ses.crumb) : ''}`;
        const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', ...(ses.cookies ? { Cookie: ses.cookies } : {}) }, signal: AbortSignal.timeout(15000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}${attempt ? ' (with cookie)' : ''}`);
        return parseYahoo(await res.json());
      } catch (e) { err = new Error(`${h}: ${e.message}`); }
    }
  }
  throw err;
}
async function cnbcLast(sym = '@NG.1') {
  const j = await get(`https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=${encodeURIComponent(sym)}&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json`, { type: 'json' });
  const q = j?.FormattedQuoteResult?.FormattedQuote?.[0];
  const num = (v) => { const x = parseFloat(String(v ?? '').replace(/[^0-9.\-]/g, '')); return isFinite(x) && x > 0 ? x : null; };
  const last = num(q?.last);
  if (last == null) throw new Error('cnbc: no price');
  return { last, prev: num(q?.previous_day_closing), open: num(q?.open), high: num(q?.high), low: num(q?.low) };
}
function sessionDate(now) {
  // NY date the current/next NG session settles on (after 17:00 ET or at weekends it's the next weekday)
  const p = nyParts(now);
  let d = new Date(Date.UTC(p.y, p.m - 1, p.d));
  const wk = (x) => x.getUTCDay() === 0 || x.getUTCDay() === 6;
  if (p.h >= 17 || wk(d)) { do { d = new Date(d.getTime() + 864e5); } while (wk(d)); }
  return d.toISOString().slice(0, 10);
}
async function seedDaily(file = 'seed-daily.json') {
  const j = JSON.parse(await readFile(join(ROOT, 'data', file), 'utf8'));
  return j.rows.map(([D, o, h, l, c]) => ({ t: Date.parse(D + 'T22:00:00Z'), o, h, l, c }));
}

// One session's daily bar from the price samples taken during it (in time order). before = the last sample of the
// previous session, if there is one. Each sample also carries the quote's session high and low, but the quote keeps
// showing the finished session for a while after the next one has begun, so those two are used only
// (a) when one of them has just moved past its previous value: that price was traded between the two samples, and
// (b) once the quote's range has been seen to shrink: from then on it describes this session.
function sessionBar(S, before) {
  const sane = (v, c) => v > c * 0.8 && v < c * 1.25;
  S = flatOpenTrim(preOpenTrim(S, before));
  let h = S[0].c, l = S[0].c, was = before && before.h > 0 && before.l > 0 ? before : null, fresh = false; // was = the last sample that carried a range
  for (const s of S) {
    h = Math.max(h, s.c); l = Math.min(l, s.c);
    if (!(s.h > 0 && s.l > 0)) continue;
    if (was) {
      if (s.h < was.h || s.l > was.l) fresh = true;
      else { if (s.h > was.h && sane(s.h, s.c)) h = Math.max(h, s.h); if (s.l < was.l && sane(s.l, s.c)) l = Math.min(l, s.l); }
    }
    was = s;
  }
  const z = S.at(-1);
  if (fresh && z.h > 0 && z.l > 0 && sane(z.h, z.c) && sane(z.l, z.c)) { h = Math.max(h, z.h); l = Math.min(l, z.l); }
  return { o: S[0].c, h, l, c: z.c };
}
// Before the exchange opens, the quote shows the previous settlement as "last" with no session range (seen 12 Nov 2026:
// NATGAS 3.215 at 18:01 New York, Brent 92.76 from 00:11 to 01:06 UTC), and before that it can still carry the finished
// session's range. Once a later sample shows a range that has started over, everything up to the last range-less
// sample came before the first trade and is left out of the bar. Without a range-less sample nothing is dropped, so a
// quote that is merely slow to reset its range (real trades, old range) keeps all its samples.
// Only the first PRE_OPEN_MAX_MIN minutes of a session can be pre-open (Brent: ICE opens about 2 hours after 18:00 New
// York). Samples from before 11 Nov 2026 carry no range at all, so in the session where ranges started (11 Nov) the
// first range came in mid-session; without this limit the whole morning was dropped (PR #35, repaired the same night).
const PRE_OPEN_MAX_MIN = 180;
function preOpenTrim(S, before) {
  const ranged = (s) => s.h > 0 && s.l > 0;
  let was = before && ranged(before) ? before : null, lastBare = -1;
  for (let i = 0; i < S.length; i++) {
    const s = S[i];
    if (!ranged(s)) { lastBare = i; continue; }
    if (!was || s.h < was.h || s.l > was.l) { // first fresh range
      const pre = lastBare >= 0 && lastBare < i && S[lastBare].t - S[0].t <= PRE_OPEN_MAX_MIN * 60e3;
      return pre ? S.slice(lastBare + 1) : S;
    }
    was = s;
  }
  return S;
}
// Samples saved before 11 Nov 2026 have no range, so preOpenTrim() cannot see a pre-open stretch in them. There it shows
// as a price frozen for a long time at the start of the session (Brent 11 Nov: 92.02 from 23:02 to 23:58 UTC, then the
// 91.49 settlement until 01:08, first trade 01:13 at 92.10). Leading range-less samples that sit in such a frozen run
// (same price for at least FLAT_OPEN_MIN minutes) within the first PRE_OPEN_MAX_MIN minutes are left out too.
const FLAT_OPEN_MIN = 20;
function flatOpenTrim(S) {
  const end = S[0].t + PRE_OPEN_MAX_MIN * 60e3, ranged = (s) => s.h > 0 && s.l > 0;
  let i = 0, cut = 0;
  while (i < S.length && S[i].t <= end && !ranged(S[i])) {
    let j = i; while (j + 1 < S.length && S[j + 1].c === S[i].c && !ranged(S[j + 1])) j++;
    if (S[j].t - S[i].t < FLAT_OPEN_MIN * 60e3) break; // a price that moves: trading has started
    cut = j + 1; i = j + 1;
  }
  return cut > 0 && cut < S.length ? S.slice(cut) : S;
}
// When the session that settles on a given date starts trading: 18:00 New York the evening before.
const sessionOpen = (date) => nyToUtc(new Date(Date.parse(date + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10), 18, 0);

async function loadPrices(prev, now, cfg = { yahoo: 'NG=F', cnbc: '@NG.1', seed: 'seed-daily.json' }) {
  const status = [];
  let daily = null, intraday = null, meta = {}, last = null, prevClose = null, source = null, q = null;
  if (USE_YAHOO && cfg.yahoo) {
    try {
      const d = await yahoo('1y', '1d', cfg.yahoo);
      daily = d.rows; meta = d.meta; source = `Yahoo Finance (${cfg.yahoo})`;
      status.push({ name: 'Yahoo Finance daily', ok: true });
    } catch (e) { status.push({ name: 'Yahoo Finance daily', ok: false, error: e.message }); }
  }
  if (daily) {
    try { const i = await yahoo('5d', '5m', cfg.yahoo); intraday = i.rows; meta = { ...meta, ...i.meta }; status.push({ name: 'Yahoo Finance intraday', ok: true }); }
    catch (e) { status.push({ name: 'Yahoo Finance intraday', ok: false, error: e.message }); }
  }
  if (meta.regularMarketPrice) { last = meta.regularMarketPrice; prevClose = meta.chartPreviousClose ?? meta.previousClose ?? null; }
  if (intraday?.length) last = intraday.at(-1).c;
  if (last == null) {
    try { q = await cnbcLast(cfg.cnbc); last = q.last; prevClose = q.prev; status.push({ name: `CNBC live quote (${cfg.cnbc})`, ok: true }); }
    catch (e) { status.push({ name: `CNBC live quote (${cfg.cnbc})`, ok: false, error: e.message }); }
  }
  let stale = false;
  if (last == null && prev?.price?.last != null) { last = prev.price.last; prevClose = prev.price.prevClose; stale = true; }

  // Our own price samples (one per run while the market is open). Each also keeps the quote's session high and low
  // so far (when the quote has them): the page turns new extremes into candle wicks.
  let samples = null;
  if (!intraday?.length) {
    const pts = (prev?.price?.intraday || []).filter(([t]) => now - t < INTRADAY_KEEP_MS);
    if (last != null && !stale && marketStatus(new Date(now)) === 'open') pts.push([now, last, q?.high ?? null, q?.low ?? null]);
    samples = pts.map(([t, c, h, l]) => ({ t, c, h, l }));
  }
  if (!daily) {
    // Self-maintained history: bootstrap file + bars kept from earlier runs + the sessions the site has watched itself.
    const byDate = new Map();
    try { for (const r of await seedDaily(cfg.seed)) byDate.set(new Date(r.t).toISOString().slice(0, 10), r); } catch { /* no seed */ }
    for (const r of prev?.price?.daily || []) byDate.set(r.date, { t: Date.parse(r.date + 'T22:00:00Z'), o: r.o, h: r.h, l: r.l, c: r.c });
    // Every session we hold samples for gets its bar from those samples. (Until Nov 2026 a new session's bar was started
    // from the quote's open, high and low, which at that moment still belonged to the session that had just ended, so
    // each day inherited the previous day's range. Rebuilding from the samples also repairs those bars.)
    const sessions = new Map();
    for (const s of samples || []) { if (!(s.c > 0)) continue; const D = sessionDate(new Date(s.t)); if (!sessions.has(D)) sessions.set(D, []); sessions.get(D).push(s); }
    let before = null;
    for (const [D, S] of sessions) {
      const b = sessionBar(S, before), had = byDate.get(D), t = Date.parse(D + 'T22:00:00Z');
      before = S.at(-1);
      // Only the end of the oldest session is still inside the sample window: the bar stored earlier covers all of it.
      const whole = !had || S[0].t - sessionOpen(D) <= 30 * 60e3;
      byDate.set(D, whole ? { t, ...b } : { t, o: had.o ?? b.o, h: Math.max(had.h ?? b.h, b.h), l: Math.min(had.l ?? b.l, b.l), c: b.c });
    }
    // Between sessions (daily break, weekend) the next session has no samples yet: it starts as a flat bar at the last price.
    if (last != null && !stale) { const sd = sessionDate(new Date(now)); if (!sessions.has(sd)) byDate.set(sd, { t: Date.parse(sd + 'T22:00:00Z'), o: last, h: last, l: last, c: last }); }
    daily = [...byDate.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([, r]) => r).slice(-260);
    source = 'CNBC live quote + self-maintained daily history';
    if (prevClose == null) {
      const sd = sessionDate(new Date(now));
      const before = daily.filter((r) => new Date(r.t).toISOString().slice(0, 10) < sd);
      prevClose = before.at(-1)?.c ?? null;
    }
  }
  if (!intraday?.length) intraday = samples || []; // the session chart is drawn from our own samples when Yahoo intraday isn't available
  if (!daily?.length || last == null) { FAILED.push(...status.filter((x) => !x.ok)); throw new Error('No price data from any source'); }
  if (prevClose == null && daily.length > 1) prevClose = daily.at(-2).c;
  const lastTime = intraday?.length ? intraday.at(-1).t : (meta.regularMarketTime ? meta.regularMarketTime * 1000 : now);
  return { daily, intraday: intraday || [], last, prevClose, lastTime, source: source || prev?.price?.source, stale, status };
}

// ---------- news ----------
const TRUSTED = [
  'reuters', 'bloomberg', 'natural gas intelligence', 'ngi', 'fxempire', 'fx empire', 'barchart', 'nasdaq', 'energy intelligence',
  's&p global', 'spglobal', 'eia', 'energy information administration', 'investing.com', 'marketwatch', 'wall street journal', 'wsj',
  'cnbc', 'financial times', 'argus', 'rbn energy', 'trading economics', 'tradingeconomics', 'oilprice', 'associated press', 'ap news',
  // Reuters energy wires reposted in full (they carry the overnight gas wraps hours before US outlets do)
  'business recorder', 'brecorder', 'pipeline and gas journal', 'pgjonline',
  'rigzone', 'icis', 'platts', 'kpler', 'american gas association', 'aga', 'world oil', 'hart energy', 'forbes', 'yahoo finance', 'morningstar',
  // stock coverage: these write most of the day-to-day news on mid-cap companies
  "barron's", 'barrons', 'motley fool', 'fool.com', 'benzinga', 'zacks', 'seeking alpha', 'seekingalpha', 'tipranks', 'thestreet',
  "investor's business daily", 'investors.com', 'business insider', 'quartz', 'axios'
];
const QUERIES = [
  'natural gas futures when:3d',
  '"Henry Hub" natural gas when:3d',
  'natural gas storage EIA when:7d',
  'LNG feedgas when:5d',
  'natural gas prices weather forecast when:3d'
];
const RELEVANT = /(natural gas|nat-?gas|henry hub|\blng\b|feedgas|natgas|nymex|\bttf\b|european gas|storage (build|injection|draw|withdrawal)|\bgas (futures|market|storage|output|production|demand|exports?|supply|rig))/i;

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', mdash: '-', ndash: '-', hellip: '...', eacute: 'e', ntilde: 'n', deg: ' deg' };
function decodeEntities(s) {
  return String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&([a-z]+);/gi, (m, n) => NAMED[n.toLowerCase()] ?? m)
    .replace(/\s+/g, ' ').trim();
}
function parseRss(xml) {
  const items = [];
  for (const m of xml.matchAll(/<item\b[\s\S]*?<\/item>/g)) {
    const it = m[0];
    const tag = (n) => { const r = it.match(new RegExp(`<${n}\\b[^>]*>([\\s\\S]*?)<\\/${n}>`)); return r ? decodeEntities(r[1]) : ''; };
    const srcUrl = (it.match(/<source[^>]*url="([^"]+)"/) || [])[1] || '';
    items.push({ title: tag('title'), link: tag('link'), pubDate: tag('pubDate'), source: tag('source'), sourceUrl: srcUrl, description: tag('description'), content: tag('content:encoded') });
  }
  return items;
}
function isTrusted(name, url) {
  const s = `${name} ${url}`.toLowerCase();
  return TRUSTED.some((t) => (t.length <= 4 ? new RegExp(`\\b${t}\\b`).test(s) : s.includes(t)));
}

// Sentiment lexicon for natural gas PRICE direction. Weight per phrase.
const LEX = [
  // weather / demand
  [/\b(colder|cold snap|cold blast|cold weather|cold front|cooler|chill|freez\w*|frigid|arctic|polar vortex|winter storm|snowstorm|below[- ]normal temp\w*)\b/i, +1.0],
  [/\b(warmer|warm(th)?|mild(er)?|above[- ]normal temp\w*|heat wave|el ni[nñ]o|balmy)\b/i, -1.0],
  [/\b(heating demand (rise|jump|climb|surge)s?|demand (rise|jump|surge|climb)s?|record demand)\b/i, +0.8],
  [/\b(weak demand|light demand|low demand|demand (falls|drops|slumps|eases))\b/i, -0.8],
  // storage
  [/\b((smaller|lighter)[- ]than[- ]expected|below[- ]average( storage)? (build|injection)|(bigger|larger)[- ]than[- ]expected( storage)? (draw|withdrawal)|storage deficit)\b/i, +1.2],
  [/\b((larger|bigger|heavier)[- ]than[- ]expected( storage)? (build|injection|rise)|above[- ](average|normal)( storage)? (build|injection)|storage surplus|surplus widens|bearish storage)\b/i, -1.2],
  [/\b(withdrawal|draws? from storage)\b/i, +0.4],
  [/\b(stout|hefty|sizable|sizeable|large|big|heavy|bloated) (storage )?(build|injection)s?\b/i, -0.9],
  [/\b(above[- ](average|normal)|ample|bloated) (inventor\w*|stocks|storage)\b/i, -1.0],
  [/\b(storage|inventor\w*|stocks) (levels? )?(decline|declines|fall|falls|drop|drops|shrink\w*)\b/i, +1.2],
  [/\b(high note|finish(es|ed)? (higher|up)|weekly gain|best week)\b/i, +0.6],
  [/\b(low note|finish(es|ed)? (lower|down)|weekly loss|worst week)\b/i, -0.6],
  // supply
  [/\b(output (drops?|dips?|falls?|declines?|slips?)|production (drops?|dips?|falls?|declines?|slips?)|lower output|lower production|curtail\w*|freeze[- ]offs?|9-month low in output|shut[- ]?ins?)\b/i, +1.0],
  [/\b(record (output|production)|output (rises?|climbs?|jumps?|hits record)|production (rises?|climbs?|jumps?|hits record)|oversuppl\w*|glut|ample suppl\w*|supply cushion)\b/i, -1.0],
  // LNG
  [/\b(record (lng|feedgas|exports?)|feedgas (record|rises?|climbs?|jumps?|surges?)|lng (exports?|flows?) (rise|climb|jump|surge|hit record)\w*|golden pass|ramp(s|ing)? up)\b/i, +0.8],
  [/\b(lng|exports?|feedgas)\b[^.]{0,30}\brecords?\b/i, +0.8],
  [/\b((lng|freeport|terminal|train)\b[^.]{0,40}\b(outage|trip|shut|offline|halt|cut)s?|feedgas (falls?|drops?|dips?|slips?))\b/i, -0.9],
  // geopolitics / global
  [/\b(ceasefire|peace (talks|deal|hopes)|de-?escalat\w*|reopen\w* (the )?strait)\b/i, -0.6],
  [/\b(strait of hormuz (closure|closed)|supply disruption|attack on|escalat\w*|sanction\w*)\b/i, +0.6],
  // price action (weaker evidence)
  [/\b(rall(y|ies|ied)|surg(e|es|ed)|jump(s|ed)?|soar(s|ed)?|climb(s|ed)?|rebound(s|ed)?|bounce(s|d)?|reclaim(s|ed)?|gain(s|ed)?|higher|rises?|rose|spikes?)\b/i, +0.45],
  [/\b(fall(s)?|fell|drop(s|ped)?|slide(s)?|slid|slump(s|ed)?|tumble(s|d)?|plunge(s|d)?|sink(s)?|sank|retreat(s|ed)?|lower|decline(s|d)?|weak(er)?|nosediv\w*|pressure(d)?)\b/i, -0.45]
];
function scoreHeadline(title, lex = LEX) {
  let s = 0; const hits = [];
  for (const [re, w] of lex) { const m = title.match(re); if (m) { s += w; hits.push(m[0].toLowerCase()); } }
  return { score: clamp(s, -2.5, 2.5), hits };
}

const PRICE_UP = LEX[LEX.length - 2], PRICE_DOWN = LEX[LEX.length - 1];
const GENERIC = [
  [/\b(upgrade[sd]?|beats? (estimates|expectations|forecasts)|tops? estimates|record high|all[- ]time high|strong demand|buybacks?|raises? (guidance|outlook|forecast)|bullish|breaks? out|breakout|inflows?)\b/i, +1.0],
  [/\b(downgrade[sd]?|miss(es|ed)? (estimates|expectations|forecasts)|cuts? (guidance|outlook|forecast)|bearish|sell-?off|recession (fears?|risk)|weak demand|profit warning|outflows?|investigation|lawsuit|recall|bankruptcy)\b/i, -1.0],
  [/\b(support (holds|level)|oversold|bargain hunting|short covering)\b/i, +0.4],
  [/\b(resistance|overbought|profit[- ]taking)\b/i, -0.4]
];
const RATES_RISK = [ // rate cuts help risk assets and gold
  [/\b(rate cuts?|dovish|stimulus|easing|soft landing)\b/i, +0.6],
  [/\b(rate hikes?|hawkish|tightening|higher for longer|sticky inflation)\b/i, -0.6]
];
const CAT_LEX = {
  energy: [
    [/\b(opec\+? (cuts?|curbs?)|output cuts?|supply (disruption|outage|risk)s?|inventor(y|ies) (draw|drop|fall)s?|crude draws?|sanctions?|attack on|escalat\w*|hurricane)\b/i, +1.0],
    [/\b(opec\+? (hikes?|raises?|boosts?)|output (hike|increase)s?|inventor(y|ies) (build|rise)s?|crude builds?|glut|oversuppl\w*|ceasefire|peace (talks|deal|hopes)|demand (worries|concerns))\b/i, -1.0]
  ],
  metal: [
    [/\b(safe[- ]haven|geopolitical (tension|risk)s?|dollar (weakens|slips|falls|drops)|weaker dollar|central bank (buying|purchases)|haven demand)\b/i, +1.0],
    [/\b(dollar (strengthens|rises|gains|jumps)|stronger dollar|risk[- ]on|yields? (rise|climb|jump)|etf outflows?)\b/i, -1.0],
    ...RATES_RISK
  ],
  crypto: [
    [/\b(etf (inflows?|approval)|institutional (buying|adoption)|halving|treasury (buys|purchases))\b/i, +1.0],
    [/\b(hack(ed)?|exploit|etf outflows?|crackdown|ban(s|ned)?|liquidations?)\b/i, -1.0],
    ...RATES_RISK
  ],
  equity: [...RATES_RISK],
  index: [...RATES_RISK],
  fx: []
};
function lexFor(category) { return [...(CAT_LEX[category] || []), ...GENERIC, PRICE_UP, PRICE_DOWN]; }

// Publisher feeds with direct article links (no Google redirect to resolve)
const DIRECT_FEEDS = [
  { name: 'EIA Today in Energy', url: 'https://www.eia.gov/rss/todayinenergy.xml', source: 'EIA' },
  { name: 'Nasdaq commodities (Barchart, RTTNews)', url: 'https://www.nasdaq.com/feed/rssoutbound?category=Commodities', source: 'Nasdaq' },
  { name: 'Rigzone', url: 'https://www.rigzone.com/news/rss/rigzone_latest.aspx', source: 'Rigzone' },
  { name: 'OilPrice.com', url: 'https://oilprice.com/rss/main', source: 'OilPrice.com' },
  { name: 'Natural Gas Intelligence', url: 'https://naturalgasintel.com/feed/', source: 'Natural Gas Intelligence' }
];
const READER_VERSION = 3;
const MAX_NEW_ARTICLES = 30;   // per refresh; earlier results are cached by link
const READ_CONCURRENCY = 5;

// Google News RSS links point to news.google.com; resolve them to the publisher's URL.
async function resolveGoogleNews(link) {
  const m = String(link).match(/news\.google\.com\/(?:rss\/)?articles\/([^?#]+)/);
  if (!m) return link;
  const id = m[1];
  const page = await get(`https://news.google.com/rss/articles/${id}?oc=5&hl=en-US&gl=US&ceid=US:en`, { timeout: 10000, retries: 0 });
  const sig = (page.match(/data-n-a-sg="([^"]+)"/) || [])[1];
  const ts = (page.match(/data-n-a-ts="([^"]+)"/) || [])[1];
  if (!sig || !ts) {
    const direct = (page.match(/data-n-au="([^"]+)"/) || [])[1];
    if (direct) return direct;
    throw new Error('google redirect: no signature');
  }
  const inner = JSON.stringify(['garturlreq', [['X', 'X', ['X', 'X'], null, null, 1, 1, 'US:en', null, 1, null, null, null, null, null, 0, 1], 'X', 'X', 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0], id, Number(ts), sig]);
  const body = 'f.req=' + encodeURIComponent(JSON.stringify([[['Fbv4je', inner, null, 'generic']]]));
  const res = await fetch('https://news.google.com/_/DotsSplashUi/data/batchexecute', {
    method: 'POST', body, signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', 'User-Agent': UA, Referer: 'https://news.google.com/' }
  });
  const txt = await res.text();
  for (const line of txt.split('\n')) {
    if (!line.startsWith('[[')) continue;
    try {
      const arr = JSON.parse(line);
      const row = arr.find((r) => r[0] === 'wrb.fr' && typeof r[2] === 'string');
      const url = row && JSON.parse(row[2])[1];
      if (typeof url === 'string' && /^https?:\/\//.test(url)) return url;
    } catch { /* try next line */ }
  }
  throw new Error(`google redirect: HTTP ${res.status}, no url`);
}

// Pull the article body out of a publisher page: JSON-LD articleBody first, else <article>/<p> text.
function extractArticle(html) {
  let best = '';
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const walk = (o) => {
        if (!o || typeof o !== 'object') return;
        if (Array.isArray(o)) return o.forEach(walk);
        if (typeof o.articleBody === 'string' && o.articleBody.length > best.length) best = o.articleBody;
        Object.values(o).forEach((v) => typeof v === 'object' && walk(v));
      };
      walk(JSON.parse(m[1].trim()));
    } catch { /* bad json */ }
  }
  best = decodeEntities(best);
  const clean = html.replace(/<(script|style|noscript|svg|nav|footer|header|aside|form)\b[\s\S]*?<\/\1>/gi, ' ');
  const scopes = [...clean.matchAll(/<article\b[\s\S]*?<\/article>/gi)].map((m) => m[0]);
  const paras = (src) => [...src.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => decodeEntities(m[1]))
    .filter((t) => t.length > 60 && !/(cookie|subscribe|sign up|newsletter|all rights reserved|enable javascript|log ?in to|create an account|advertis)/i.test(t));
  let fromHtml = paras(scopes.sort((a, b) => b.length - a.length)[0] || '').join('\n');
  if (fromHtml.length < 400) fromHtml = paras(clean).join('\n');
  const text = best.length > fromHtml.length * 0.8 ? best : fromHtml;
  const paywall = /(subscribe to (continue|read)|to continue reading|unlock this article|subscriber[- ]only|premium content|keep reading)/i.test(html);
  return { text: text.slice(0, 30000), paywall };
}

const GAS_SENTENCE = /(natural gas|nat-?gas|henry hub|\blng\b|feedgas|storage|inventor|injection|withdrawal|heating|weather|temperature|forecast|production|output|futures|nymex|prices?|demand|supply|freeport|el ni)/i;
function scoreBody(text, prof = GAS_PROFILE) {
  const LEXP = prof.lex;
  const PRICE_ACTION = new Set([LEXP.length - 2, LEXP.length - 1]);
  const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z0-9"'])/).filter((x) => x.length > 30 && prof.sentence.test(x));
  let sum = 0, hitSentences = 0; const hits = new Map();
  for (const sen of sentences) {
    let sc = 0, fundamental = false; const found = [];
    LEXP.forEach(([re, w], i) => { const m = sen.match(re); if (m) { sc += PRICE_ACTION.has(i) ? w * 0.5 : w; if (!PRICE_ACTION.has(i)) fundamental = true; found.push(m[0].toLowerCase()); } });
    if (!found.length) continue;
    hitSentences++; sum += clamp(sc, -2, 2);
    if (fundamental) found.forEach((h) => hits.set(h, (hits.get(h) || 0) + 1));
  }
  // average over sentences that carry a signal, scaled up when many sentences agree
  const avg = sum / Math.max(3, hitSentences);
  const coverage = Math.min(1, hitSentences / 6);
  const score = clamp(avg * 1.6 * (0.5 + 0.5 * coverage), -2.5, 2.5);
  const top = [...hits.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([h]) => h);
  return { score, sentences: sentences.length, hitSentences, top };
}

const titleKey = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 90);
async function readArticle(item, feedText, prof) {
  return { v: READER_VERSION, ...(await readArticleInner(item, feedText, prof)) };
}
async function readArticleInner(item, feedText, prof) {
  let url = item.link, text = '', paywall = false, reason = '', via = 'page';
  try { url = await resolveGoogleNews(item.link); } catch (e) { reason = e.message; }
  if (!reason) {
    try { ({ text, paywall } = extractArticle(await get(url, { timeout: 12000, retries: 0 }))); }
    catch (e) { reason = e.message; }
  }
  const pageWords = text ? text.split(/\s+/).length : 0;
  const fw = feedText ? feedText.split(/\s+/).length : 0;
  if (fw > Math.max(pageWords, 60)) { text = feedText; via = 'publisher feed'; paywall = false; }
  const words = text ? text.split(/\s+/).length : 0;
  if (words < 60) {
    // Paywalled publishers (e.g. NGI) only expose a lead summary in their feed: use it rather than nothing.
    if (fw >= 20) {
      const body = scoreBody(feedText, prof);
      return { status: 'summary', via: 'publisher feed summary', url, words: fw, reason: reason || 'paywall', bodyScore: round(body.score, 2), keyPhrases: body.top };
    }
    return { status: 'headline', url, reason: reason || (paywall ? 'paywall' : 'no article text found'), words };
  }
  const body = scoreBody(text, prof);
  return { status: words < 250 || (paywall && via === 'page') ? 'partial' : 'full', via, url, words, bodyScore: round(body.score, 2), sentences: body.sentences, signalSentences: body.hitSentences, keyPhrases: body.top };
}

async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

const GAS_PROFILE = { id: 'NATGAS', queries: QUERIES, relevant: RELEVANT, lex: LEX, sentence: GAS_SENTENCE, directFeeds: DIRECT_FEEDS, maxStories: 50 };
const GENERAL_FEEDS = DIRECT_FEEDS.filter((f) => !/naturalgasintel/.test(f.url));
function escapeRe(x) { return x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function profileFor(m) {
  const kw = (m.keywords && m.keywords.length ? m.keywords : [m.name.split(/[\s(),.\-\/]+/).filter((w) => w.length > 3 && !/^(inc|corp|class|common|stock|spot|the|limited|group|holdings?|plc|index|performance|ordinary|shares?)$/i.test(w)).slice(0, 3).join(' '), ...m.symbol.split(/[\/:]/).filter((w) => w.length > 2)]).filter(Boolean);
  const relevant = new RegExp(kw.map((k) => `\\b${escapeRe(k)}`).join('|'), 'i');
  const q = m.newsQuery || kw[0];
  const stock = m.category === 'equity' || m.category === 'etf';
  // Stocks also search by ticker ("TTWO stock"), since many headlines use it; extraQueries in watchlist.json add
  // searches for things that move a stock without naming it (a product launch, a subsidiary).
  const queries = [`"${q}" when:3d`, `${q.replace(/ price$/i, '')} price outlook when:3d`,
    ...(stock && m.symbol && !m.symbol.includes('/') ? [`${m.symbol} stock when:3d`] : []),
    ...(m.extraQueries || []).map((x) => (/\bwhen:\d+d\b/.test(x) ? x : `${x} when:3d`))];
  return {
    id: m.id,
    queries: [...new Set(queries)],
    relevant, lex: lexFor(m.category),
    sentence: new RegExp(`${relevant.source}|price|market|demand|supply|rate|forecast|outlook|investor|trader`, 'i'),
    directFeeds: m.category === 'energy' || m.category === 'metal' ? GENERAL_FEEDS : [],
    maxStories: 25, maxReads: 10
  };
}
// One story's score. Keywords: the headline sets the angle and the article body carries most of the weight once read.
// AI-scored stories (see aiScoreNews): the AI's reading of the headline counts 75%, the keyword score of the body 25%;
// a story the AI judged not to be about this market scores 0 and is left out of the news signal.
function storyScore(it) {
  const body = it.read && it.read.status !== 'headline' && it.read.bodyScore != null;
  if (it.ai && it.ai.v === NEWS_AI_VERSION) {
    if (it.ai.rel === false) return 0;
    return round(body ? clamp(0.75 * it.ai.s + 0.25 * it.read.bodyScore, -2.5, 2.5) : it.ai.s, 2);
  }
  const wBody = it.read && it.read.status === 'summary' ? 0.5 : 0.7;
  return round(body ? clamp((1 - wBody) * it.headlineScore + wBody * it.read.bodyScore, -2.5, 2.5) : it.headlineScore, 2);
}
// Raw feed items -> trusted, relevant, de-duplicated stories from the last 7 days, newest first (each with _key).
function cleanItems(all, prof, now) {
  const seen = new Set();
  const items = [];
  for (const it of all) {
    let title = decodeEntities(it.title); const source = it.source;
    const dash = title.lastIndexOf(' - ');
    if (dash > 20 && source && title.slice(dash + 3).trim().toLowerCase() === source.toLowerCase()) title = title.slice(0, dash);
    if (!prof.relevant.test(title)) continue;
    if (!isTrusted(source, it.sourceUrl)) continue;
    const t = Date.parse(it.pubDate);
    if (!isFinite(t) || now - t > 7 * 864e5 || t - now > 36e5) continue;
    const key = title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 90);
    if (seen.has(key)) continue;
    seen.add(key);
    const sc = scoreHeadline(title, prof.lex);
    items.push({ title, source, link: it.link, publishedAt: new Date(t).toISOString(), headlineScore: round(sc.score, 2), hits: sc.hits, _key: key });
  }
  items.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  return items;
}
const FEEDTEXT = new Map();
async function loadNews(prev, now, prof = GAS_PROFILE) {
  const status = [];
  const prevAt = prev?.news?.fetchedAt ? Date.parse(prev.news.fetchedAt) : 0;
  const minuteSlot = new Date(now).getUTCMinutes() % NEWS_EVERY_MIN < 5;
  const prevHasReads = (prev?.news?.items || []).some((x) => x.read && x.read.v === READER_VERSION);
  const due = !prev?.news?.items?.length || !prevHasReads || now - prevAt > (NEWS_EVERY_MIN - 1) * 60e3 || (minuteSlot && now - prevAt > 9 * 60e3);
  if (!due) return { ...prev.news, reused: true, status: [{ name: `News (reused, refreshes every ~${NEWS_EVERY_MIN} min)`, ok: true }] };

  const all = [];
  for (const q of prof.queries) {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;
    try { all.push(...parseRss(await get(url))); status.push({ name: `Google News: ${q}`, ok: true }); }
    catch (e) { status.push({ name: `Google News: ${q}`, ok: false, error: e.message }); }
  }
  for (const f of prof.directFeeds) {
    try {
      const got = parseRss(await get(f.url, { timeout: 12000, retries: 0 })).map((x) => ({ ...x, source: x.source || f.source, sourceUrl: f.url, direct: true }));
      for (const x of got) { const txt = decodeEntities(x.content || x.description || ''); if (txt.split(/\s+/).length >= 20) FEEDTEXT.set(titleKey(decodeEntities(x.title)), txt); }
      all.push(...got); status.push({ name: `${f.name} feed`, ok: true });
    } catch (e) { status.push({ name: `${f.name} feed`, ok: false, error: e.message }); }
  }

  const items = cleanItems(all, prof, now);
  const top = items.slice(0, prof.maxStories || 50);

  // Read full articles: reuse earlier reads, read new ones (newest first)
  const cache = new Map((prev?.news?.items || []).filter((x) => x.read && x.read.v === READER_VERSION).map((x) => [x.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 90), x.read]));
  const toRead = [];
  for (const it of top) {
    const c = cache.get(it._key);
    if (c && (c.status !== 'headline' || now - Date.parse(it.publishedAt) > 6 * 36e5)) it.read = c;
    else if (toRead.length < (prof.maxReads ?? MAX_NEW_ARTICLES)) toRead.push(it);
  }
  if (OFFLINE) toRead.forEach((it) => { it.read = { status: 'headline', reason: 'offline test' }; });
  else await pool(toRead, READ_CONCURRENCY, async (it) => { it.read = await readArticle(it, FEEDTEXT.get(titleKey(it.title)), prof); });
  for (const it of top) {
    delete it._key;
    if (!it.read) it.read = { status: 'headline', reason: 'not read yet (queued for next refresh)' };
    it.score = storyScore(it);
  }
  const full = top.filter((x) => x.read.status === 'full').length, part = top.filter((x) => x.read.status === 'partial').length, summ = top.filter((x) => x.read.status === 'summary').length;
  status.push({ name: `Article reader: ${full} full, ${part} partial, ${summ} paywalled (summary only) of ${top.length} stories`, ok: full + part > 0 || !top.length, error: full + part ? '' : 'no article bodies could be read' });
  const failReasons = {};
  for (const x of top) if (x.read.status === 'headline' && x.read.reason) failReasons[x.read.reason.slice(0, 60)] = (failReasons[x.read.reason.slice(0, 60)] || 0) + 1;
  if (Object.keys(failReasons).length) console.log(`::notice title=Articles not read (${prof.id})::${Object.entries(failReasons).map(([k, v]) => `${v}x ${k}`).join(' | ')}`);
  if (!top.length && prev?.news?.items?.length) return { ...prev.news, reused: true, status: [...status, { name: 'No fresh trusted headlines; kept previous', ok: false }] };
  return { fetchedAt: new Date(now).toISOString(), items: top, reused: false, status };
}

// ---------- signals + forecast ----------
// RSI after every close (null until there are n changes). Wilder's smoothing: the same formula as the chart's RSI panel
// and the analyst note.
function rsiSeries(closes, n = 14) {
  const out = new Array(closes.length).fill(null);
  if (closes.length <= n) return out;
  let g = 0, l = 0;
  const val = () => (l === 0 ? 100 : 100 - 100 / (1 + g / l));
  for (let i = 1; i <= n; i++) { const d = closes[i] - closes[i - 1]; if (d > 0) g += d; else l -= d; }
  g /= n; l /= n; out[n] = val();
  for (let i = n + 1; i < closes.length; i++) { const d = closes[i] - closes[i - 1]; g = (g * (n - 1) + Math.max(d, 0)) / n; l = (l * (n - 1) + Math.max(-d, 0)) / n; out[i] = val(); }
  return out;
}
function rsi(closes, n = 14) { return closes.length <= n ? null : rsiSeries(closes, n).at(-1); }
// RSI counts only outside its neutral zone (30-70). Tested on 25+ years of daily gas, Brent and WTI prices (1 Dec 2026,
// project doc claude/rsi-study.md): inside the zone the next days showed no direction in any of them, so a mid-range RSI
// gives 0 on purpose. Beyond it the signal grows to full strength 15 points further out (15 / 85).
const RSI_LO = 30, RSI_HI = 70, RSI_RAMP = 15;
const rsiSignal = (r) => (r == null ? 0 : r < RSI_LO ? clamp((RSI_LO - r) / RSI_RAMP, 0, 1) : r > RSI_HI ? -clamp((r - RSI_HI) / RSI_RAMP, 0, 1) : 0);
// How often RSI left the neutral zone over the last `days` closes (the page shows it next to today's reading)
function rsiZoneDays(series, days = 250) {
  const rs = rsiSeries(series, 14).slice(-days).filter((x) => x != null);
  return { n: rs.length, above: rs.filter((x) => x > RSI_HI).length, below: rs.filter((x) => x < RSI_LO).length };
}
// Lowest daily volatility the model will assume, per asset class. One floor for everything (1.2%) made
// the ranges of calm markets (currencies, indices) about twice too wide.
const SIGMA_FLOOR = { fx: 0.0025, index: 0.005, etf: 0.005, metal: 0.005, equity: 0.008, energy: 0.012, crypto: 0.012 };

const WEIGHT = { news: 0.45, trend: 0.2, momentum: 0.15, rsi: 0.2 };
// The timeframe reading (15 min / 1 hour / 1 day, see scripts/mtf.mjs) is part of the forecast: it takes MTF_WEIGHT of the
// lean and the other signals share what is left in their usual proportions. Default 15% (asked for 13 Nov 2026). It has not
// earned more yet: on the daily history of NATGAS and Brent (Nov 2026) its daily part pointed the right way 47-56% of the
// time, no better than the other price signals. The repo variable MTF_WEIGHT overrides it (0 = shown but not counted, max 0.5).
const MTF_WEIGHT_DEFAULT = 0.15;
const MTF_WEIGHT = (() => { const v = String(process.env.MTF_WEIGHT ?? '').trim(); const n = Number(v); return v === '' || !isFinite(n) ? MTF_WEIGHT_DEFAULT : clamp(n, 0, 0.5); })();
const W = { ...Object.fromEntries(Object.entries(WEIGHT).map(([k, v]) => [k, round(v * (1 - MTF_WEIGHT), 4)])), mtf: MTF_WEIGHT };
// Natural gas only: the weather outlook signal (scripts/weather.mjs) takes WEATHER_WEIGHT of the lean once it has a forecast
// from about a day ago to compare with; the other signals share what is left in their usual proportions. Default 20%
// (asked for 8 Dec 2026). The repo variable WEATHER_WEIGHT overrides it (0 = shown but not counted, max 0.5).
const WEATHER_WEIGHT = (() => { const v = String(process.env.WEATHER_WEIGHT ?? '').trim(); const n = Number(v); return v === '' || !isFinite(n) ? 0.2 : clamp(n, 0, 0.5); })();
const DRIFT_K = 0.25; // drift per day = score x DRIFT_K x daily volatility. Backtest fit (Nov 2026, 5 markets, ~980 forecasts): 0.20 +/- 0.17, so 0.25 stays
// Width of the wide (90%) range in volatility units. A normal curve says 1.645, but over the last year only 87-89% of closes
// landed inside that; 1.75 gives 90.5% / 90.1% / 89.5% at 1 / 3 / 5 days. The 68% range (z = 1) covered 69-70% and is unchanged.
const Z90 = 1.75;
// Volatility and the three price signals from a series of daily closes (last element = the price being forecast from).
function techCore(series, category) {
  const rets = [];
  for (let i = 1; i < series.length; i++) rets.push(clamp(Math.log(series[i] / series[i - 1]), -0.12, 0.12)); // caps contract-roll jumps
  const sigma20 = stdev(rets.slice(-20));
  const sigma60 = stdev(rets.slice(-60));
  const sigma = clamp(Math.sqrt(0.6 * sigma20 ** 2 + 0.4 * sigma60 ** 2), SIGMA_FLOOR[category] ?? 0.012, 0.09);
  const last = series.at(-1);
  const s20 = sma(series, 20), s50 = sma(series, 50), s200 = sma(series, 200);
  const r = rsi(series, 14);
  const ret5 = series.length > 5 ? Math.log(last / series.at(-6)) : 0;
  const trendSig = s20 ? Math.tanh((last / s20 - 1) / (sigma * Math.sqrt(5))) : 0;
  const momSig = Math.tanh(ret5 / (sigma * Math.sqrt(5)));
  const rsiSig = rsiSignal(r);
  return { sigma, s20, s50, s200, r, ret5, trendSig, momSig, rsiSig };
}

// Plain-words line under the RSI signal: where today's reading sits against the neutral zone, and how often it left it.
function rsiDetail(r, zone) {
  if (r == null) return 'Not enough history';
  // one decimal next to a zone edge: 69.6 must not read as "RSI 70 is inside the zone"
  const R = [RSI_LO, RSI_HI].includes(Math.round(r)) ? r.toFixed(1) : Math.round(r), full = (x) => (x ? ' at full strength' : '');
  const now = r > RSI_HI ? `RSI ${R} is overbought (above ${RSI_HI}), so it leans down${full(r >= RSI_HI + RSI_RAMP) || `; full strength at ${RSI_HI + RSI_RAMP}`}.`
    : r < RSI_LO ? `RSI ${R} is oversold (below ${RSI_LO}), so it leans up${full(r <= RSI_LO - RSI_RAMP) || `; full strength at ${RSI_LO - RSI_RAMP}`}.`
    : `RSI ${R} is inside the ${RSI_LO}-${RSI_HI} neutral zone, so it adds nothing today: in a 25-year test of gas and oil prices, RSI showed no direction there.`;
  if (!zone || zone.n < 20) return now;
  const out = zone.above + zone.below;
  return `${now} Beyond ${RSI_LO} or ${RSI_HI} it counted on ${out ? `${out} of the last ${zone.n} sessions (${zone.above} above ${RSI_HI}, ${zone.below} below ${RSI_LO})` : `none of the last ${zone.n} sessions`}.`;
}

function buildForecast(px, news, now, opts = { calendar: 'ng' }) {
  const closes = px.daily.map((r) => r.c);
  const series = [...closes];
  // replace/append today's live price
  const lastDay = new Date(px.daily.at(-1).t).toISOString().slice(0, 10);
  const today = opts.calendar === 'ng' ? (() => { const p = nyParts(new Date(now)); return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`; })() : (opts.today || new Date(now).toISOString().slice(0, 10));
  if (lastDay >= today) series[series.length - 1] = px.last; else series.push(px.last);
  const last = px.last;
  const { sigma, s20, s50, s200, r, ret5, trendSig, momSig, rsiSig } = techCore(series, opts.category);
  const zone = r == null ? null : rsiZoneDays(series);

  // News sentiment: recency-weighted (half-life ~ 18h), trusted headlines from the last 72h
  const recentAll = (news.items || []).filter((n) => now - Date.parse(n.publishedAt) < 72 * 36e5);
  const recent = recentAll.filter((n) => !(n.ai && n.ai.rel === false)); // stories the AI judged not to be about this market
  const nAi = recent.filter((n) => n.ai).length, offTopic = recentAll.length - recent.length;
  // stories the price has since moved clearly against count less (see newsfade.mjs)
  FADE.annotate(news.items, px, last, sigma);
  const faded = recent.filter((n) => n.fade != null).length;
  let wsum = 0, ssum = 0;
  for (const n of recent) { const age = (now - Date.parse(n.publishedAt)) / 36e5; const w = Math.pow(0.5, age / 18) * (n.fade ?? 1); wsum += w; ssum += w * n.score; }
  const newsRaw = wsum > 0 ? ssum / wsum : 0;
  const newsSig = Math.tanh(newsRaw * 0.9);

  // the timeframe reading takes its share only once at least one timeframe has enough bars; until then the other
  // signals keep their full weights (a reading of 0 would only water the lean down)
  let Wf = opts.mtf?.ready ? W : { ...WEIGHT, mtf: 0 };
  if (opts.weather) { const ww = opts.weather.ready ? WEATHER_WEIGHT : 0; Wf = { ...Object.fromEntries(Object.entries(Wf).map(([k, v]) => [k, round(v * (1 - ww), 4)])), weather: ww }; }
  const signals = [
    { id: 'news', name: 'News sentiment', weight: Wf.news, value: newsSig, detail: `${recent.length} trusted stories in the last 72h (${recent.filter((n) => n.read && ['full', 'partial'].includes(n.read.status)).length} read in full or in part, ${recent.filter((n) => n.read && n.read.status === 'summary').length} paywalled summaries${nAi ? `, ${nAi} scored by AI` : ''}${offTopic ? `; ${offTopic} set aside as not about this market` : ''}${faded ? `; ${faded} count less because the price has since moved against them` : ''}), recency-weighted score ${newsRaw.toFixed(2)}` },
    { id: 'trend', name: 'Trend vs 20-day average', weight: Wf.trend, value: trendSig, detail: s20 ? `Price ${(100 * (last / s20 - 1)).toFixed(1)}% vs 20-day average $${s20.toFixed(3)}` : 'Not enough history' },
    { id: 'momentum', name: '5-day momentum', weight: Wf.momentum, value: momSig, detail: `${(100 * (Math.exp(ret5) - 1)).toFixed(1)}% over 5 sessions` },
    { id: 'rsi', name: 'Overbought / oversold (RSI 14)', weight: Wf.rsi, value: rsiSig, detail: rsiDetail(r, zone), ...(r == null ? {} : { gauge: { v: round(r, 1), lo: RSI_LO, hi: RSI_HI, ramp: RSI_RAMP, zone } }) },
    ...(opts.mtf ? [{ id: 'mtf', name: 'Timeframes together (15 min, 1 hour, 1 day)', weight: Wf.mtf, value: opts.mtf.value, detail: opts.mtf.detail }] : []),
    ...(opts.weather ? [{ id: 'weather', name: 'Weather outlook (US heating demand)', weight: Wf.weather, value: opts.weather.value, detail: opts.weather.detail }] : [])
  ].map((s) => ({ ...s, value: round(s.value, 3), contribution: round(s.value * s.weight, 3) }));
  const scoreStd = clamp(signals.reduce((t, s) => t + s.value * s.weight, 0), -1, 1);
  const driftPerDay = scoreStd * DRIFT_K * sigma;
  const sigVals = Object.fromEntries(signals.map((s) => [s.id, s.value]));
  // With the learned lean in use (scripts/lean.mjs), each signal shows the weight it has earned at 1 day (it can be 0, or
  // negative when the signal kept pointing the wrong way) and the score, the headline and the colours follow it.
  const L1 = opts.lean?.[1];
  if (L1) for (const s of signals) { s.weightStd = s.weight; s.weight = round((L1[s.id] ?? 0) / DRIFT_K, 4); s.contribution = round(s.value * s.weight, 3); }
  const score = L1 ? clamp(signals.reduce((t, s) => t + s.value * s.weight, 0), -1, 1) : scoreStd;
  const rd = (x) => round(x, last >= 20 ? 3 : 5); // currencies and low-priced markets need more than 3 decimals

  const horizons = {};
  for (const h of [1, 3, 5]) {
    const sd = sigma * Math.sqrt(h), lb = opts.lean?.[h]; // self-tuned lean when it has earned it (see scripts/lean.mjs)
    const mu = lb ? sd * LEAN.predict(lb, sigVals, h) : driftPerDay * h;
    const zz = opts.z?.[h] || LEARN.Z_STD, z68 = zz.z68, z90 = zz.z90; // self-tuned widths when they have earned it (see scripts/learn.mjs)
    const target = targetClose(now, h, opts.calendar, opts.category, opts.hol);
    horizons[h] = {
      days: h,
      targetDate: target.toISOString().slice(0, 10),
      center: rd(last * Math.exp(mu)),
      changePct: round(100 * (Math.exp(mu) - 1), 2),
      lo68: rd(last * Math.exp(mu - z68 * sd)), hi68: rd(last * Math.exp(mu + z68 * sd)),
      lo90: rd(last * Math.exp(mu - z90 * sd)), hi90: rd(last * Math.exp(mu + z90 * sd)),
      pUp: round(normCdf(mu / sd), 3),
      sd: round(sd, 6), z68, z90, tuned: !!opts.z?.[h], leanTuned: !!lb,
      ...(lb ? { centerStd: rd(last * Math.exp(driftPerDay * h)) } : {}) // where the standard lean would have put the centre
    };
  }
  const bias = score > 0.15 ? 'Bullish lean' : score < -0.15 ? 'Bearish lean' : 'Neutral';

  // Key levels
  const prevBar = px.daily.length > 1 ? (lastDay === today ? px.daily.at(-2) : px.daily.at(-1)) : null;
  const levels = [];
  const add = (label, price, kind) => { if (price != null && isFinite(price)) levels.push({ label, price: rd(price), kind }); };
  add('20-day average', s20, last >= s20 ? 'support' : 'resistance');
  add('50-day average', s50, s50 && last >= s50 ? 'support' : 'resistance');
  add('200-day average', s200, s200 && last >= s200 ? 'support' : 'resistance');
  const win = px.daily.slice(-20);
  add('20-day high', Math.max(...win.map((x) => x.h ?? x.c)), 'resistance');
  add('20-day low', Math.min(...win.map((x) => x.l ?? x.c)), 'support');
  if (prevBar?.h && prevBar?.l) {
    const P = (prevBar.h + prevBar.l + prevBar.c) / 3;
    add('Daily pivot', P, last >= P ? 'support' : 'resistance');
    add('Pivot R1', 2 * P - prevBar.l, 'resistance');
    add('Pivot S1', 2 * P - prevBar.h, 'support');
  }
  levels.sort((a, b) => b.price - a.price);

  return { sigmaDaily: round(sigma, 4), score: round(score, 3), ...(L1 ? { scoreStd: round(scoreStd, 3), leanTuned: true } : {}), bias, signals, horizons, levels, rsi: round(r, 1) };
}

// ---------- scheduled events ----------
// What is known ahead of time and can move a market: weekly EIA reports, Fed decisions, CPI and jobs reports, a stock's
// next earnings date. They are shown on the forecast and given to the analyst. Ranges are NOT widened for them: over the
// last year the EIA report days were no more volatile at the close than other days (Thursday 0.96x for natural gas,
// Wednesday 1.13x for Brent).
//
// Release days move from time to time (US holidays, government closures, a rescheduled Fed meeting), so the dates are
// read from the publishers' own schedule pages a few times a day (loadCalendars) and kept in data/calendar.json:
//   EIA natural gas storage report  ir.eia.gov/ngs/schedule.html                 (Thursday 10:30 New York + exceptions)
//   EIA weekly petroleum report     eia.gov/petroleum/supply/weekly/schedule.php (Wednesday 10:30 New York + exceptions)
//   Fed decision days               federalreserve.gov/monetarypolicy/fomccalendars.htm
//   CPI and jobs report days        bls.gov/schedule/news_release/cpi.htm, empsit.htm
// If a page cannot be read, the last copy that was read is used; if there has never been one, the lists below and the
// usual holiday rules are used, and a moved date is marked as expected (not confirmed).
const FOMC_DAYS = ['2026-12-09', '2027-01-27', '2027-03-17', '2027-04-28', '2027-06-09', '2027-07-28', '2027-09-15', '2027-10-27', '2027-11-17', '2028-01-26']; // fallback: decision days (14:00 New York), federalreserve.gov, 26 Nov 2026; 2027 is tentative
const CPI_DAYS = ['2026-12-10', '2027-01-13', '2027-02-11', '2027-03-10', '2027-04-13', '2027-05-12', '2027-06-10', '2027-07-14', '2027-08-11', '2027-09-14', '2027-10-14', '2027-11-10', '2027-12-10']; // fallback, bls.gov
const JOBS_DAYS = ['2026-12-04', '2027-01-08', '2027-02-05', '2027-03-05', '2027-04-02', '2027-05-07', '2027-06-04', '2027-07-02', '2027-08-06', '2027-09-03', '2027-10-08', '2027-11-05', '2027-12-03']; // fallback, bls.gov
const CAL_SOURCES = {
  eiaGas: { name: 'Release schedule: EIA gas storage report', url: 'https://ir.eia.gov/ngs/schedule.html', parse: (h) => parseEiaSchedule(h, false) },
  eiaOil: { name: 'Release schedule: EIA weekly oil report', url: 'https://www.eia.gov/petroleum/supply/weekly/schedule.php', parse: (h) => parseEiaSchedule(h, true) },
  fomc: { name: 'Fed meeting calendar', url: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm', parse: parseFomc },
  cpi: { name: 'Release schedule: US CPI (BLS)', url: 'https://www.bls.gov/schedule/news_release/cpi.htm', parse: parseBls },
  jobs: { name: 'Release schedule: US jobs report (BLS)', url: 'https://www.bls.gov/schedule/news_release/empsit.htm', parse: parseBls },
};
const CAL_EVERY_H = 2, CAL_RETRY_MIN = 60; // a page is read every 2 hours; after a failure it is tried again in an hour
let CAL = {};                                // the schedules in use for this build (set by loadCalendars)

const MONTH_RE = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const monthNo = (s) => ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(String(s).slice(0, 3).toLowerCase()) + 1;
const DATE_ONLY = new RegExp(`^${MONTH_RE}\\.? (\\d{1,2}), (\\d{4})\\b`, 'i');
const TIME_ONLY = /^(\d{1,2}):(\d{2}) ?([ap])\.? ?m\.?$/i;
const WEEKDAY_ONLY = /^(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day$/i;
function pageTokens(html) { // the page's visible text pieces, in order (one per table cell / heading / line)
  return String(html).replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
    .split(/<[^>]+>/).map((t) => decodeEntities(t)).filter((t) => t && t !== '*');
}
function tokDate(t) { const m = String(t).match(DATE_ONLY); return m ? `${m[3]}-${pad2(monthNo(m[1]))}-${pad2(+m[2])}` : null; }
function tokTime(t) { const m = String(t).trim().match(TIME_ONLY); if (!m) return null; let h = +m[1] % 12; if (/p/i.test(m[3])) h += 12; return `${pad2(h)}:${m[2]}`; }
// EIA holiday tables: [week ending (oil only)] | release date [(Updated)] | weekday | time | holiday
function parseEiaSchedule(html, withWeek) {
  const tk = pageTokens(html), rows = [];
  for (let i = 0; i < tk.length; i++) {
    const d1 = tokDate(tk[i]);
    if (!d1) continue;
    let j = i + 1, week = null, date = d1;
    while (j < tk.length && /^[-–(]*\s*\(?updated\)?\s*$|^[-–]$/i.test(tk[j])) j++;
    const d2 = tokDate(tk[j]);
    if (d2) { week = d1; date = d2; j++; while (j < tk.length && /^[-–(]*\s*\(?updated\)?\s*$|^[-–]$/i.test(tk[j])) j++; }
    if (withWeek && !week) continue;
    if (!WEEKDAY_ONLY.test(tk[j] || '')) continue;
    const time = tokTime(tk[j + 1]);
    if (!time) continue;
    const next = tk[j + 2] || '';
    const note = tokDate(next) || tokTime(next) ? '' : next.replace(/\s*[-–]?\s*\(updated\)\s*/i, '').slice(0, 60);
    rows.push({ ...(week ? { week } : {}), date, time, note });
    i = j + 1;
  }
  if (!rows.length) throw new Error('no release dates found on the page');
  return rows;
}
// BLS schedule tables: reference month | release date | release time
function parseBls(html) {
  const tk = pageTokens(html), rows = [];
  for (let i = 0; i + 2 < tk.length; i++) {
    const ref = tk[i].match(new RegExp(`^${MONTH_RE} (\\d{4})$`, 'i'));
    if (!ref) continue;
    const date = tokDate(tk[i + 1]), time = tokTime(tk[i + 2]);
    if (date && time) rows.push({ ref: `${ref[2]}-${pad2(monthNo(ref[1]))}`, date, time });
  }
  if (!rows.length) throw new Error('no release dates found on the page');
  return rows;
}
// Fed calendar: "2026 FOMC Meetings", then month cells ("January", "Apr/May") and day cells ("27-28", "8-9*")
function parseFomc(html) {
  const tk = pageTokens(html), rows = [];
  let year = 0;
  for (let i = 0; i < tk.length; i++) {
    const y = tk[i].match(/^(\d{4}) FOMC Meetings$/i);
    if (y) { year = +y[1]; continue; }
    if (!year) continue;
    const mo = tk[i].match(new RegExp(`^${MONTH_RE}(?:/${MONTH_RE})?$`, 'i'));
    const dd = (tk[i + 1] || '').match(/^(\d{1,2})\s*[-–]\s*(\d{1,2})\*?(?:\s|$)/);
    if (!mo || !dd || /unscheduled|notation|cancel/i.test(tk[i + 1] + ' ' + (tk[i + 2] || ''))) continue;
    const m2 = monthNo(mo[2] || mo[1]);
    rows.push({ date: `${year}-${pad2(m2)}-${pad2(+dd[2])}`, time: '14:00' });
  }
  const per = rows.reduce((o, r) => ((o[r.date.slice(0, 4)] = (o[r.date.slice(0, 4)] || 0) + 1), o), {});
  const good = rows.filter((r) => per[r.date.slice(0, 4)] >= 6 && per[r.date.slice(0, 4)] <= 10); // 8 meetings a year
  if (!good.length) throw new Error('no meeting dates found on the page');
  return [...new Map(good.map((r) => [r.date, r])).values()];
}
// Reads the schedule pages (each every CAL_EVERY_H hours) and keeps the last good copy in data/calendar.json.
async function loadCalendars(base, now) {
  let prev = null;
  if (PREV_LOCAL) { try { prev = await readLocal('calendar.json'); } catch { /* not there yet */ } }
  if (!prev) try {
    if (base && !OFFLINE) prev = unseal(await get(`${base}data/calendar.json?t=${now}`, { type: 'json', retries: 0 }));
    else prev = unseal(JSON.parse(await readFile(join(DATA_DIR, 'calendar.json'), 'utf8')));
  } catch { /* first run */ }
  const cal = { v: 1 };
  await Promise.all(Object.entries(CAL_SOURCES).map(async ([k, s]) => {
    const p = prev?.v === 1 ? prev[k] : null;
    const fresh = p?.okAt && now - Date.parse(p.okAt) < CAL_EVERY_H * 36e5 && (!p.tried || p.tried === p.okAt);
    const waiting = p?.tried && p.tried !== p.okAt && now - Date.parse(p.tried) < CAL_RETRY_MIN * 60e3;
    if (fresh || waiting) { cal[k] = p; return; }
    const tried = new Date(now).toISOString();
    try {
      const rows = s.parse(await get(s.url, { timeout: 12000, retries: 0 }));
      cal[k] = { rows, okAt: tried, tried };
    } catch (e) {
      cal[k] = { rows: p?.rows || [], okAt: p?.okAt || null, tried, error: String(e.message || e).slice(0, 160) };
      console.log(`::warning title=${s.name}::not read (${cal[k].error})${p?.rows?.length ? `; using the copy from ${p.okAt}` : '; using the built-in dates and holiday rules'}`);
    }
  }));
  CAL = cal;
  await save('calendar.json', cal);
  return cal;
}
function calSource(k) { // a line for the page's Data sources list
  const c = CAL[k], s = CAL_SOURCES[k];
  if (!c) return null;
  const ok = !!(c.rows?.length && c.okAt);
  return { name: s.name, ok, url: s.url, error: ok ? (c.error ? `last read ${c.okAt.slice(0, 16).replace('T', ' ')} UTC (newest read failed: ${c.error})` : undefined) : (c.error || 'not read yet') + ': using the usual day and holiday rules' };
}
let CAL_WARNED = false;
function calendarsRunningOut(now) { // remind in the log a month before a built-in list ends (only matters while a page cannot be read)
  if (CAL_WARNED) return; CAL_WARNED = true;
  for (const [k, name, list] of [['fomc', 'Fed decision days (FOMC_DAYS)', FOMC_DAYS], ['cpi', 'CPI dates (CPI_DAYS)', CPI_DAYS], ['jobs', 'jobs report dates (JOBS_DAYS)', JOBS_DAYS]]) {
    const end = CAL[k]?.rows?.length ? CAL[k].rows.map((r) => r.date).sort().at(-1) : list.at(-1);
    if (Date.parse(end) - now < 30 * 864e5) console.log(`::warning title=Calendar::${name} end on ${end}: the schedule page has no later dates yet${CAL[k]?.rows?.length ? '' : ' and could not be read; add the next dates in scripts/update.mjs'}`);
  }
}
const pad2 = (n) => String(n).padStart(2, '0');
function nyToUtc(date, h, min) { // a New York wall-clock time as a UTC instant (handles daylight saving)
  const [y, m, d] = date.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, h + 5, min);
  return nyParts(new Date(guess)).h === h ? guess : guess - 36e5;
}
const nyAt = (date, hhmm) => new Date(nyToUtc(date, +hhmm.slice(0, 2), +hhmm.slice(3, 5))).toISOString();
const addDays = (date, n) => ymd(Date.parse(date + 'T12:00:00Z') + n * 864e5);
const dayLabel = (date) => new Date(date + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const HOL_US = new Map();
function usHolidays(y) { // US federal holidays (observed days: Saturday -> Friday, Sunday -> Monday) as date -> name
  if (HOL_US.has(y)) return HOL_US.get(y);
  const nth = (mon, wd, n) => { const first = new Date(Date.UTC(y, mon, 1)).getUTCDay(); return 1 + ((wd - first + 7) % 7) + 7 * (n - 1); };
  const lastMon = (mon) => { const last = new Date(Date.UTC(y, mon + 1, 0)); return last.getUTCDate() - ((last.getUTCDay() + 6) % 7); };
  const out = new Map();
  const fixed = (yy, mo, d, name) => { const t = Date.UTC(yy, mo, d), wd = new Date(t).getUTCDay(); const o = ymd(t + (wd === 6 ? -864e5 : wd === 0 ? 864e5 : 0)); if (o.startsWith(String(y))) out.set(o, name); };
  fixed(y, 0, 1, "New Year's Day"); fixed(y + 1, 0, 1, "New Year's Day"); fixed(y, 5, 19, 'Juneteenth'); fixed(y, 6, 4, 'Independence Day'); fixed(y, 10, 11, 'Veterans Day'); fixed(y, 11, 25, 'Christmas Day');
  for (const [mo, d, name] of [[0, nth(0, 1, 3), 'Martin Luther King Jr. Day'], [1, nth(1, 1, 3), "Presidents' Day"], [4, lastMon(4), 'Memorial Day'], [8, nth(8, 1, 1), 'Labor Day'], [9, nth(9, 1, 2), 'Columbus Day'], [10, nth(10, 4, 4), 'Thanksgiving Day']])
    out.set(`${y}-${pad2(mo + 1)}-${pad2(d)}`, name);
  HOL_US.set(y, out);
  return out;
}
const holidayOn = (date) => usHolidays(+date.slice(0, 4)).get(date) || null;
// One weekly EIA report: its usual day each week, replaced by the published exception when there is one, else by the
// usual holiday rule (marked expected). Each event carries `slot` (its usual date) so a later change can be told apart.
function weeklyEia(kind, from, to) {
  const gas = kind === 'gas', usualWd = gas ? 4 : 3, usualTime = '10:30';
  const c = CAL[gas ? 'eiaGas' : 'eiaOil'], alts = c?.rows || [];
  const known = alts.reduce((y, r) => Math.max(y, +r.date.slice(0, 4)), 0); // years the page already covers
  const usual = [];
  for (let d = addDays(from, -7); d <= addDays(to, 7); d = addDays(d, 1)) if (new Date(d + 'T12:00:00Z').getUTCDay() === usualWd) usual.push(d);
  // pair each published exception with the usual day it replaces: the oil table names the data week (release = week end + 5 days);
  // the gas table does not, so the nearest free usual day is taken, closest pairs first
  const pairs = [];
  for (const a of alts) for (const u of usual) {
    if (!gas && a.week) { if (addDays(a.week, 5) === u) pairs.push([0, a, u]); continue; }
    const dist = Math.abs(Date.parse(a.date) - Date.parse(u)) / 864e5;
    if (dist <= 6) pairs.push([dist, a, u]);
  }
  pairs.sort((x, y) => x[0] - y[0]);
  const byUsual = new Map(), used = new Set();
  for (const [, a, u] of pairs) if (!byUsual.has(u) && !used.has(a)) { byUsual.set(u, a); used.add(a); }
  const id = gas ? 'eia-gas' : 'eia-oil', name = gas ? 'EIA natural gas storage report' : 'EIA weekly oil inventories', out = [];
  for (const u of usual) {
    const base = { id, name, slot: `${id}:${u}`, usual: { date: u, at: nyAt(u, usualTime) } };
    const a = byUsual.get(u);
    if (a) { out.push({ ...base, date: a.date, at: nyAt(a.date, a.time), moved: true, why: a.note || null, note: `Moved from ${dayLabel(u)}${a.note ? ` (${a.note})` : ''}` }); continue; }
    if (+u.slice(0, 4) <= known) { out.push({ ...base, date: u, at: nyAt(u, usualTime), note: '' }); continue; }
    // the page does not cover this year yet (or was never read): EIA's usual holiday moves
    //   gas: holiday on Thursday -> Wednesday 12:00; on Tuesday or Wednesday -> Friday 10:30
    //   oil: holiday on Monday, Tuesday or Wednesday -> Thursday 12:00
    const wk = [-3, -2, -1, 0, 1].map((k) => addDays(u, k - (gas ? 0 : -1))); // Monday..Friday of that week
    const hit = (i) => holidayOn(wk[i]);
    let date = u, time = usualTime, why = null;
    if (gas && hit(3)) { date = wk[2]; time = '12:00'; why = hit(3); }
    else if (gas && (hit(1) || hit(2))) { date = wk[4]; why = hit(1) || hit(2); }
    else if (!gas && (hit(0) || hit(1) || hit(2))) { date = wk[3]; time = '12:00'; why = hit(0) || hit(1) || hit(2); }
    out.push(why ? { ...base, date, at: nyAt(date, time), moved: true, expected: true, why, note: `Expected to move from ${dayLabel(u)} (${why}); EIA has not confirmed it yet` } : { ...base, date: u, at: nyAt(u, usualTime), note: '' });
  }
  return out.filter((e) => e.date >= from && e.date <= to);
}
// Fed, CPI and jobs dates: from the schedule page when it has been read, else from the built-in list
function listed(k, list, time) {
  const rows = CAL[k]?.rows?.length ? CAL[k].rows : list.map((date) => ({ date, time }));
  return rows.map((r) => ({ ...r, ref: r.ref || (k === 'fomc' ? r.date.slice(0, 7) : ymd(Date.UTC(+r.date.slice(0, 4), +r.date.slice(5, 7) - 2, 1)).slice(0, 7)) }));
}
function marketKind(m) {
  const text = `${m.id} ${m.name} ${(m.keywords || []).join(' ')}`;
  const gas = m.id === 'NATGAS' || /natural gas|nat-?gas/i.test(text);
  return { gas, oil: !gas && m.category === 'energy' && /brent|crude|wti|\boil\b/i.test(text) };
}
const calKeys = (m) => { const { gas, oil } = marketKind(m); return gas ? ['eiaGas'] : [...(oil ? ['eiaOil'] : []), 'fomc', 'cpi', 'jobs']; };
function marketEvents(m, now, earnings) {
  calendarsRunningOut(now);
  const { gas, oil } = marketKind(m);
  const p = nyParts(new Date(now)), today = `${p.y}-${pad2(p.m)}-${pad2(p.d)}`, end = addDays(today, 9), out = [];
  if (gas) out.push(...weeklyEia('gas', addDays(today, -1), end));
  if (oil) out.push(...weeklyEia('oil', addDays(today, -1), end));
  if (!gas) {
    for (const [k, id, name, list, time] of [['fomc', 'fomc', 'Fed interest-rate decision', FOMC_DAYS, '14:00'], ['cpi', 'cpi', 'US inflation report (CPI)', CPI_DAYS, '08:30'], ['jobs', 'jobs', 'US jobs report (payrolls)', JOBS_DAYS, '08:30']])
      for (const r of listed(k, list, time)) if (r.date >= addDays(today, -1) && r.date <= end) out.push({ id, name, date: r.date, at: nyAt(r.date, r.time), slot: `${id}:${r.ref}`, note: '' });
  }
  if (earnings?.date && earnings.date >= today && earnings.date <= end) out.push({ id: 'earnings', name: 'Earnings report (expected date)', date: earnings.date, at: nyAt(earnings.date, '09:30'), allDay: true, slot: 'earnings', note: 'Ranges do not include the earnings move' });
  return out.filter((e) => e.allDay ? e.date >= today : Date.parse(e.at) > now - 36e5).sort((a, b) => (a.at < b.at ? -1 : 1));
}
// Next earnings date for US stocks, asked once a day from Nasdaq's public page data (free, no key; best effort).
async function earningsDate(m, prev, now) {
  if (m.category !== 'equity' || !/^(NASDAQ|NYSE)/i.test(m.exchange || '')) return null;
  const today = ymd(now), had = prev?.meta?.earnings;
  if (had && had.checked === today && (had.ok || now - Date.parse(had.at || 0) < 6 * 36e5)) return had; // one lookup a day; a failed one is retried after 6 hours
  const keep = had?.date && had.date >= today ? had.date : null; // keep a date we already know if today's lookup fails
  try {
    const j = await get(`https://api.nasdaq.com/api/analyst/${encodeURIComponent(m.symbol)}/earnings-date`, { type: 'json', timeout: 8000, retries: 0 });
    const txt = JSON.stringify(j?.data || {});
    const a = txt.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* (\d{1,2}), (\d{4})/), b = txt.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
    const t = a ? Date.parse(`${a[1]} ${a[2]}, ${a[3]} 12:00 UTC`) : b ? Date.UTC(+b[3], +b[1] - 1, +b[2], 12) : NaN;
    if (isFinite(t) && t - now > -2 * 864e5 && t - now < 200 * 864e5) return { date: ymd(t), checked: today, at: new Date(now).toISOString(), ok: true };
    // Right after a report Nasdaq answers normally but has no next date yet ("...hasn't provided us with the upcoming earnings report date")
    if (/hasn.t provided|Earnings announcement\* for [^:"]+: ?"/i.test(txt)) return { date: keep, checked: today, at: new Date(now).toISOString(), ok: true, pending: true };
    return { date: keep, checked: today, at: new Date(now).toISOString(), ok: false, error: 'no date in the answer' };
  } catch (e) { return { date: keep, checked: today, at: new Date(now).toISOString(), ok: false, error: e.message }; }
}
async function attachEvents(m, out, prev, now) {
  const earn = await earningsDate(m, prev, now);
  if (earn) { out.meta.earnings = earn; out.sources.push({ name: earn.pending && !earn.date ? 'Next earnings date (Nasdaq): not announced yet' : 'Next earnings date (Nasdaq)', ok: !!earn.ok, error: earn.error }); }
  for (const k of calKeys(m)) { const src = calSource(k); if (src) out.sources.push(src); }
  out.events = marketEvents(m, now, earn);
  for (const h of Object.values(out.forecast.horizons)) h.events = out.events.filter((e) => e.date <= h.targetDate).map((e) => e.id);
}

// ---------- track record ----------
// Published log: once per session, at the close, the 1/3/5-day forecasts are written down; each is scored against
// the close 1/3/5 sessions later. Backtest: the price signals replayed on the stored daily history (news cannot be replayed).
let BASE = null;           // live site URL, set in main()
let TRACK_UNSAFE = false;  // the log could not be read back from the live site: do not publish over it
const ymd = (t) => new Date(t).toISOString().slice(0, 10);
function justClosed(now, calendar, category, kind) {
  // Session date that closed within the last 3 hours, else null (no session on weekends and exchange holidays).
  const d = new Date(now);
  if (calendar === 'daily') return d.getUTCHours() < 3 ? ymd(d.getTime() - 864e5) : null;
  const p = nyParts(d);
  if (p.wd === 'Sat' || p.wd === 'Sun') return null;
  if (!isSession(Date.UTC(p.y, p.m - 1, p.d), kind)) return null;
  const close = calendar === 'ng' ? 17 * 60 : (US_CASH.includes(category) ? 16 * 60 : 17 * 60) + 15; // +15 min so the closing quote has arrived
  const hm = p.h * 60 + p.min;
  return hm >= close && hm <= close + 180 ? `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}` : null;
}
function trackStats(done) {
  const out = {};
  for (const h of [1, 3, 5]) {
    const a = done.filter((x) => x.h === h);
    const dir = a.filter((x) => x.actual !== x.p0 && x.c !== x.p0);
    out[h] = {
      n: a.length, dirN: dir.length, dirHit: dir.filter((x) => (x.actual > x.p0) === (x.c > x.p0)).length,
      in68: a.filter((x) => x.actual >= x.lo68 && x.actual <= x.hi68).length,
      in90: a.filter((x) => x.actual >= x.lo90 && x.actual <= x.hi90).length,
      mae: a.length ? round(100 * mean(a.map((x) => Math.abs(x.actual - x.c) / x.p0)), 2) : null,
      maeNaive: a.length ? round(100 * mean(a.map((x) => Math.abs(x.actual - x.p0) / x.p0)), 2) : null,
      signals: (() => { // per signal: [times it pointed the right way, times it pointed anywhere]
        const s = {};
        for (const x of a) {
          if (!x.sig || x.actual === x.p0) continue;
          for (const [id, v] of Object.entries(x.sig)) { if (!(Math.abs(v) > 0.02)) continue; const e = (s[id] ||= [0, 0]); e[1]++; if ((v > 0) === (x.actual > x.p0)) e[0]++; }
        }
        return s;
      })()
    };
  }
  return out;
}
function backtest(px, opts) {
  // Completed sessions only (the last bar is still moving). Each forecast uses only the closes up to its own day.
  const bars = px.daily.slice(0, -1).filter((b) => b.c > 0);
  const closes = bars.map((b) => b.c), done = [];
  const START = 60;
  // the timeframe reading can be replayed for its daily part only: no intraday history reaches back a year
  let tf = null; try { tf = MTF.study(bars.map(cleanBar), '1d').S; } catch { /* scored without it */ }
  for (let t = START; t < closes.length - 1; t++) {
    const k = techCore(closes.slice(0, t + 1), opts.category), mtf = tf?.[t] ?? 0;
    const score = clamp(W.trend * k.trendSig + W.momentum * k.momSig + W.rsi * k.rsiSig + W.mtf * mtf, -1, 1);
    const p0 = closes[t];
    for (const h of [1, 3, 5]) {
      if (t + h >= closes.length) continue;
      const mu = score * DRIFT_K * k.sigma * h, sd = k.sigma * Math.sqrt(h);
      done.push({ h, t, p0, sd, c: p0 * Math.exp(mu), lo68: p0 * Math.exp(mu - sd), hi68: p0 * Math.exp(mu + sd), lo90: p0 * Math.exp(mu - Z90 * sd), hi90: p0 * Math.exp(mu + Z90 * sd), actual: closes[t + h], sig: { trend: k.trendSig, momentum: k.momSig, rsi: k.rsiSig, mtf } });
    }
  }
  const sessions = Math.max(0, closes.length - 1 - START);
  // the last 40 forecasts per horizon for the page's timeline: [date made, p0, centre, lo68, hi68, lo90, hi90, actual]
  const r6 = (v) => round(v, 6);
  const pts = Object.fromEntries([1, 3, 5].map((h) => [h, done.filter((x) => x.h === h).slice(-40).map((x) => [ymd(bars[x.t].t), r6(x.p0), r6(x.c), r6(x.lo68), r6(x.hi68), r6(x.lo90), r6(x.hi90), r6(x.actual)])]));
  const res = { sessions, from: sessions ? ymd(bars[START].t) : null, to: sessions ? ymd(bars.at(-1).t) : null, ...trackStats(done), pts };
  return { res, done, dates: bars.map((b) => ymd(b.t)) };
}

// ---------- self-tuning ranges (scripts/learn.mjs) ----------
// Learns the width of the 68% and 90% ranges per market and horizon from the replayed year and the live log, in shadow,
// and publishes the learned widths only after they score better on forecasts they had not seen (replay, then live).
// Repo variables: LEARN_RANGES=off turns it off (standard widths, nothing learned); LEARN_LIVE_MIN (default 15) live
// scored forecasts per horizon before a take-over.
const LEARN_MODE = String(process.env.LEARN_RANGES || 'on').trim().toLowerCase();
const LEARN_LIVE_MIN = (() => { const n = Number(process.env.LEARN_LIVE_MIN); return isFinite(n) && n >= 5 ? Math.round(n) : LEARN.LIVE_MIN; })();
function learnRanges(m, bt, log, prev, now) {
  if (LEARN_MODE === 'off' || !bt?.done?.length) return null;
  const kOf = new Map(bt.dates.map((d, i) => [d, i])), last = bt.dates.length;
  const z = {}, zl = {}, out = { liveMin: LEARN_LIVE_MIN, halfLife: LEARN.HALF_LIFE, limits: LEARN.LIMITS, h: {} };
  for (const h of [1, 3, 5]) {
    const replay = bt.done.filter((x) => x.h === h && x.actual > 0 && x.c > 0 && x.sd > 0)
      .map((x) => ({ d0: bt.dates[x.t], k: x.t, kt: x.t + h, y: Math.log(x.actual / x.c), sd: x.sd }));
    const live = (log?.done || []).filter((f) => f.h === h && f.actual > 0 && f.c > 0 && kOf.has(f.d0) && kOf.has(f.actualDate))
      .map((f) => {
        const sd = f.sd > 0 ? f.sd : f.hi68 > f.c ? Math.log(f.hi68 / f.c) / (f.zp?.[0] || 1) : null; // older entries: standard widths
        return { d0: f.d0, k: kOf.get(f.d0), kt: kOf.get(f.actualDate), y: Math.log(f.actual / f.c), sd, zl: f.zl ? { z68: f.zl[0], z90: f.zl[1] } : null };
      }).filter((e) => e.sd > 0);
    // one forecast per session: the live one replaces the replayed one for the same day
    const byDay = new Map(replay.map((e) => [e.d0, e])); live.forEach((e) => byDay.set(e.d0, e));
    const all = [...byDay.values()].sort((a, b) => a.k - b.k);
    // replay evidence: walk-forward over the replayed year only (no news, so it is the cleanest test of width)
    const wf = LEARN.compare(LEARN.walkForward(replay).slice(-250));
    // live evidence: the widths it had learned when each logged forecast was made (stored since this feature, else rebuilt
    // from what was known on that day)
    const liveRows = live.map((e) => ({ ...e, zl: e.zl || LEARN.learnZ(all.filter((p) => p.kt <= e.k).map((p) => ({ u: Math.abs(p.y) / p.sd, k: p.k })), e.k) }));
    const lv = LEARN.compare(liveRows);
    const cur = LEARN.learnZ(all.map((p) => ({ u: Math.abs(p.y) / p.sd, k: p.k })), last);
    const was = prev?.learn?.h?.[h]?.decision;
    const dec = LEARN.decide(wf, lv, was, LEARN_LIVE_MIN);
    if (dec.use && !dec.since) dec.since = ymd(now);
    zl[h] = { z68: cur.z68, z90: cur.z90 };
    if (dec.use) z[h] = zl[h];
    out.h[h] = { z68: cur.z68, z90: cur.z90, n: cur.n, decision: dec, replay: wf, live: lv };
    console.log(`learn::${m.id} ${h}d widths x${cur.z68} / ${cur.z90} (standard 1 / ${LEARN.Z_STD.z90}); replay ${wf.n} gain ${wf.gain == null ? '-' : (100 * wf.gain).toFixed(1) + '%'}; live ${lv.n}/${LEARN_LIVE_MIN} gain ${lv.gain == null ? '-' : (100 * lv.gain).toFixed(1) + '%'}; ${dec.use ? 'IN USE' : 'shadow'} (${dec.why})`);
    if (was && !!was.use !== !!dec.use) console.log(`::notice title=Self-tuning ranges ${m.id} ${h}d::${dec.use ? 'learned widths now in use' : 'back to standard widths'} (${dec.why})`);
  }
  return { z, zl, out };
}
// ---------- self-tuning lean (scripts/lean.mjs) ----------
// Learns per market and horizon how much each signal should move the forecast centre, from the replayed year (price signals)
// and the live log (every signal, news included), in shadow, and publishes the learned lean only after its centre lands
// closer to the close on forecasts it had not seen (replay, then live). Repo variables: LEARN_LEAN=off turns it off;
// LEARN_LIVE_MIN (shared with the ranges) live scored forecasts per horizon before a take-over.
const LEAN_MODE = String(process.env.LEARN_LEAN || 'on').trim().toLowerCase();
// the standard coefficients of today's forecast: the same weights buildForecast uses (timeframes and weather only once ready)
function leanB0(sig, h) {
  const Wf = sig.mtf?.ready ? W : { ...WEIGHT, mtf: 0 }, ww = sig.weather ? (sig.weather.ready ? WEATHER_WEIGHT : 0) : null, b = {};
  for (const [id, w] of Object.entries(Wf)) b[id] = round(w * (1 - (ww || 0)) * DRIFT_K * Math.sqrt(h), 5);
  if (ww != null) b.weather = round(ww * DRIFT_K * Math.sqrt(h), 5);
  return b;
}
function learnLean(m, bt, log, prev, now, sig = {}) {
  if (LEAN_MODE === 'off' || !bt?.done?.length) return null;
  const kOf = new Map(bt.dates.map((d, i) => [d, i])), last = bt.dates.length;
  const use = {}, out = { v: 2, liveMin: LEARN_LIVE_MIN, halfLife: LEAN.HALF_LIFE, priorN: LEAN.PRIOR_N, h: {} };
  for (const h of [1, 3, 5]) {
    const b0 = leanB0(sig, h);
    const replay = bt.done.filter((x) => x.h === h && x.actual > 0 && x.c > 0 && x.sd > 0)
      .map((x) => ({ d0: bt.dates[x.t], k: x.t, kt: x.t + h, y: Math.log(x.actual / x.p0) / x.sd, ys: Math.log(x.c / x.p0) / x.sd, x: x.sig }));
    const live = (log?.done || []).filter((f) => f.h === h && f.actual > 0 && f.c > 0 && f.p0 > 0 && f.sig && kOf.has(f.d0) && kOf.has(f.actualDate))
      .map((f) => {
        const sd = f.sd > 0 ? f.sd : f.hi68 > f.c ? Math.log(f.hi68 / f.c) / (f.zp?.[0] || 1) : null;
        return sd > 0 ? { d0: f.d0, k: kOf.get(f.d0), kt: kOf.get(f.actualDate), y: Math.log(f.actual / f.p0) / sd, ys: Math.log((f.cStd || f.c) / f.p0) / sd, x: f.sig, live: true } : null;
      }).filter(Boolean);
    // one forecast per session: the live one (with news, weather and every signal as published) replaces the replayed one
    const byDay = new Map(replay.map((e) => [e.d0, e])); live.forEach((e) => byDay.set(e.d0, e));
    const all = [...byDay.values()].sort((a, b) => a.k - b.k);
    // replay evidence: walk-forward over the replayed year only; live evidence: walk-forward over the whole pool, scored on
    // the live forecasts (each predicted from what was known that day)
    const wf = LEAN.compare(LEAN.walkForward(replay, b0, h).slice(-250));
    const lv = LEAN.compare(LEAN.walkForward(all, b0, h).filter((e) => e.live));
    const cur = LEAN.fit(all, last, b0, LEAN.holdFor(all));
    const was = prev?.lean?.v === 2 ? prev.lean.h?.[h]?.decision : undefined; // v2 (sign kept, news/weather held): earn it again
    const dec = LEAN.decide(wf, lv, was, LEARN_LIVE_MIN);
    if (dec.use && !dec.since) dec.since = ymd(now);
    if (dec.use) use[h] = cur.b;
    out.h[h] = { b: cur.b, b0, n: cur.n, decision: dec, replay: wf, live: lv };
    const pc = (c) => (c.gain == null ? '-' : (100 * c.gain).toFixed(1) + '%');
    console.log(`lean::${m.id} ${h}d ${Object.entries(cur.b).map(([k, v]) => `${k} ${b0[k] ? (v / b0[k]).toFixed(2) + "x" : v.toFixed(3)}`).join(', ')}; replay ${wf.n} gain ${pc(wf)} dir ${wf.std.dir?.toFixed(1) ?? '-'} -> ${wf.learn.dir?.toFixed(1) ?? '-'}%; live ${lv.n}/${LEARN_LIVE_MIN} gain ${pc(lv)} dir ${lv.std.dir?.toFixed(1) ?? '-'} -> ${lv.learn.dir?.toFixed(1) ?? '-'}%; ${dec.use ? 'IN USE' : 'shadow'} (${dec.why})`);
    if (was && !!was.use !== !!dec.use) console.log(`::notice title=Self-tuning lean ${m.id} ${h}d::${dec.use ? 'learned lean now in use' : 'back to the standard lean'} (${dec.why})`);
  }
  return { b: use, out };
}
async function loadTrack(id, prev, now) {
  const empty = () => ({ id, since: null, open: [], done: [] });
  const valid = (j) => (j && Array.isArray(j.open) && Array.isArray(j.done) ? j : null);
  if (PREV_LOCAL) { try { const j = valid(await readLocal(`h/${id}.json`)); if (j) return j; } catch { /* not there yet */ } }
  if (BASE && !OFFLINE) {
    for (let i = 0; i < 3; i++) {
      try {
        const res = await fetch(`${BASE}data/h/${id}.json?t=${now}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
        // "not found" is only believed while the site itself says no log exists yet
        if (res.status === 404 && !prev?.track?.since) return empty();
        if (res.ok) { const j = valid(unseal(await res.json())); if (j) return j; }
      } catch { /* retry */ }
      await sleep(1500);
    }
    return null;
  }
  try { return valid(unseal(JSON.parse(await readFile(join(DATA_DIR, `h/${id}.json`), 'utf8')))) || empty(); } catch { return empty(); }
}
// Called as soon as a market's previous state is loaded: re-saves it unchanged, so a market that fails to build on this run
// keeps its page data and its forecast log in the next deploy instead of losing them. A successful build overwrites both.
async function carryForward(id, prev, now) {
  if (prev) await save(`m/${id}.json`, prev);
  const log = await loadTrack(id, prev, now);
  if (log) await save(`h/${id}.json`, log);
  else {
    // Never publish an empty log over a real one: this run is not deployed and the next refresh tries again.
    TRACK_UNSAFE = true;
    console.log(`::error title=${id} forecast log::could not be read back from the live site; skipping this deploy so nothing is lost`);
  }
  return log;
}
async function trackRecord(m, px, fc, out, prev, log, now, opts) {
  const bt = (opts.bt || backtest(px, opts)).res;
  if (!log) {
    out.track = prev?.track ? { ...prev.track, backtest: bt } : { since: null, live: trackStats([]), backtest: bt, open: [], recent: [] };
    return;
  }
  const bars = px.daily.filter((b) => b.c > 0).map((b) => ({ date: ymd(b.t), c: b.c }));
  // 1) score forecasts whose target session has closed (a later bar exists, so the close is final)
  const still = [];
  for (const f of log.open) {
    const i = bars.findIndex((b) => b.date >= f.target);
    if (i >= 0 && i < bars.length - 1) log.done.push({ ...f, actual: round(bars[i].c, 6), actualDate: bars[i].date });
    else if (now - Date.parse(f.made) < 30 * 864e5) still.push(f); // drop forecasts that can no longer be scored
  }
  log.open = still;
  // 2) log today's forecasts once, just after the close of a session that actually traded
  const d0 = justClosed(now, opts.calendar, opts.category, opts.hol);
  const logged = (d) => log.open.some((f) => f.d0 === d) || log.done.some((f) => f.d0 === d);
  if (d0 && !px.stale && px.last > 0 && bars.some((b) => b.date === d0) && !logged(d0)) {
    for (const h of [1, 3, 5]) {
      const z = fc.horizons[h];
      log.open.push({ h, d0, made: new Date(now).toISOString(), target: ymd(nextSessions(Date.parse(d0 + 'T12:00:00Z'), h, opts.calendar === 'daily', opts.hol)),
        p0: round(px.last, 6), c: z.center, lo68: z.lo68, hi68: z.hi68, lo90: z.lo90, hi90: z.hi90, pUp: z.pUp, score: fc.score, ...(z.leanTuned ? { cStd: z.centerStd } : {}),
        sd: z.sd, zp: [z.z68 ?? 1, z.z90 ?? Z90], ...(opts.learn?.zl?.[h] ? { zl: [opts.learn.zl[h].z68, opts.learn.zl[h].z90] } : {}), // widths published and learned
        sig: Object.fromEntries(fc.signals.map((s) => [s.id, s.value])) }); // kept so each signal, news included, can be scored later
    }
    if (!log.since) log.since = d0;
  }
  log.done = log.done.slice(-900); // about 300 sessions x 3 horizons
  log.updatedAt = new Date(now).toISOString();
  await save(`h/${m.id}.json`, log);
  out.track = { since: log.since, live: trackStats(log.done), backtest: bt, open: log.open,
    recent: [1, 3, 5].flatMap((h) => log.done.filter((x) => x.h === h).slice(-8)) };
}

// ---------- main ----------
function siteUrl() {
  if (process.env.SITE_URL) return process.env.SITE_URL.replace(/\/?$/, '/');
  const repo = process.env.GITHUB_REPOSITORY; // owner/name
  if (!repo) return null;
  const [owner, name] = repo.split('/');
  return name.toLowerCase() === `${owner.toLowerCase()}.github.io` ? `https://${owner}.github.io/` : `https://${owner}.github.io/${name}/`;
}

const DATA_DIR = join(ROOT, 'site', 'data');
// PREV_LOCAL=1: the workflow restored the previous build's files into site/data from the `site-data` branch, which every
// build pushes to. That copy is always the newest; GitHub Pages can serve a build 15-40 minutes late (13-14 Dec 2026), and
// building on such an old copy drops the price samples and log entries of the builds in between. So read it first.
const PREV_LOCAL = process.env.PREV_LOCAL === '1';
const readLocal = async (rel) => unseal(JSON.parse(await readFile(join(DATA_DIR, rel), 'utf8')));
const INTRADAY_KEEP_MS = 7 * 864e5; // price samples kept for the chart's day and week views
const INTRADAY_FULL_MS = 864e5;      // samples arrive every few minutes: all kept for the last day, then one per 5 minutes
// Older than a day, keep only the latest sample in each 5-minute slot: it carries the session high/low so far,
// so the chart's wicks are unchanged and the market files stay small.
function thinIntraday(rows, now) {
  const out = [];
  for (const r of rows) {
    const p = out.at(-1);
    if (p && now - r.t > INTRADAY_FULL_MS && Math.floor(p.t / 3e5) === Math.floor(r.t / 3e5)) out[out.length - 1] = r;
    else out.push(r);
  }
  return out;
}
const pctOf = (w) => `${Math.round(w * 1000) / 10}%`;
const METHOD = 'Ranges = live price x exp(drift x days +/- z x daily volatility x sqrt(days)); volatility blends 20- and 60-session realised volatility; drift = weighted signal score x 0.25 x daily volatility. 68% band z=1, 90% band z=1.75 (wider than the textbook 1.645, which covered only 87-89% of closes in the backtest). Self-tuning ranges: per market and horizon, the 68th and 90th percentiles of past misses (in volatility units, newer forecasts weighted more with a ' + LEARN.HALF_LIFE + '-session half-life, pulled toward z=1 and 1.75 while evidence is thin, limited to z ' + LEARN.LIMITS.z68.join('-') + ' and ' + LEARN.LIMITS.z90.join('-') + ') give learned widths. They run in shadow and replace the standard widths only after scoring better on forecasts they had not seen, first in a walk-forward replay of the past year, then on at least ' + LEARN_LIVE_MIN + ' live forecasts (interval score: width plus a penalty for each close outside); they step back if the evidence turns. Self-tuning lean: per market and horizon, how much each signal moves the centre is learned from the scored forecasts (move that followed, in volatility units, against each signal\'s logged reading; recency-weighted ridge regression pulled toward the standard weights, which count as ' + LEAN.PRIOR_N + ' forecasts of evidence; a weight keeps its direction and can fade to 0 or grow to twice its standard size). News and weather cannot be replayed, so they keep their standard weight until ' + LEAN.LIVE_SIG_MIN + ' live forecasts have scored. The learned lean runs in shadow and takes over only when its centre missed the close by less than the standard centre on forecasts it had not seen, in the replayed year and then on at least ' + LEARN_LIVE_MIN + ' live forecasts, without calling direction worse. Signals: news sentiment from trusted outlets (' + pctOf(W.news) + '), trend vs 20-day average (' + pctOf(W.trend) + '), 5-day momentum (' + pctOf(W.momentum) + '), RSI mean reversion (' + pctOf(W.rsi) + ')' + (W.mtf ? ', the 15-minute, 1-hour and daily charts read together (' + pctOf(W.mtf) + ')' : '') + '. Each horizon targets the daily close that many sessions ahead (the first one is the next close at least 6 hours away). Volatility has a floor per asset class (0.25% a day for currencies up to 1.2% for energy and crypto). The higher/lower split is a model lean, not a calibrated probability: by construction it stays between 40% and 60% at 1 day and between 29% and 71% at 5 days.' + (W.mtf ? ' The timeframe share applies once the charts have enough bars; until then the other signals keep their full weights.' : ' The 15-minute, 1-hour and daily charts are also read together (trend, momentum, classic patterns); that reading is shown and scored like the other signals but does not move the forecast yet.') + ' Natural gas only: a weather outlook signal (' + pctOf(WEATHER_WEIGHT) + ' of the lean, the others scaled down to make room) compares the 2-week outlook of the ECMWF and GFS ensembles (free through Open-Meteo, blended 60/40) for 14 US cities, weighted by winter gas use, with the outlook read about a day earlier; more heating degree days (colder) leans up, fewer leans down. It counts once a day-old forecast exists to compare with.';

async function loadPrev(base, rel, now) {
  if (PREV_LOCAL) { try { const j = await readLocal(rel); if (j?.price) return j; } catch { /* not there yet */ } }
  if (base && !OFFLINE) { try { const j = unseal(await get(`${base}data/${rel}?t=${now}`, { type: 'json', retries: 0 })); if (j?.price) return j; } catch { /* none */ } }
  try { const j = unseal(JSON.parse(await readFile(join(DATA_DIR, rel), 'utf8'))); if (j?.price) return j; } catch { /* none */ }
  return null;
}
async function save(rel, obj) { const f = join(DATA_DIR, rel); await mkdir(dirname(f), { recursive: true }); await writeFile(f, seal(obj)); }

function cleanBar(r) {
  const c = r.c; if (!(c > 0)) return r;
  const ok = (v) => v != null && isFinite(v) && v > c * 0.5 && v < c * 2 ? v : null; // drop zeros and wild ticks
  const o = ok(r.o) ?? c;
  return { ...r, o, h: Math.max(ok(r.h) ?? c, o, c), l: Math.min(ok(r.l) ?? c, o, c) };
}
// ---------- timeframes: 15 minutes, 1 hour, 1 day (scripts/mtf.mjs) ----------
// 15-minute bars come from the site's own price samples; for Twelve Data markets the exchange's candles are used
// where the plan allows (px.c15), continued with the samples taken since they were fetched. The 1-hour bars are those
// 15-minute bars put together, the daily bars are the ones the forecast uses. Any error leaves the last reading in place.
const MTF_KEEP = 520; // 15-minute candles kept per market (about 20 US sessions)
// Stored with the market as [minutes since 1970, open, high, low, close]. at = when they were fetched, tryAt = the last
// attempt, fails = attempts in a row that failed, open = the market was trading at that fetch, deep / tried = the day
// of the last long run / long attempt.
const readC15 = (prev) => { const c = prev?.price?.c15; return c ? { at: Date.parse(c.at) || 0, tryAt: Date.parse(c.tryAt) || 0, fails: c.fails || 0, deep: c.deep, tried: c.tried, open: !!c.open, rows: (c.rows || []).map(([t, o, h, l, cl]) => ({ t: t * 60e3, o, h, l, c: cl })) } : null; };
const packC15 = (c, dd) => ({ at: new Date(c.at).toISOString(), tryAt: new Date(c.tryAt).toISOString(), fails: c.fails || undefined, deep: c.deep, tried: c.tried, open: c.open, rows: c.rows.slice(-MTF_KEEP).map((r) => [Math.round(r.t / 60e3), round(r.o, dd), round(r.h, dd), round(r.l, dd), round(r.c, dd)]) });
function mtfFor(m, px, prev, log, now, { formingDay = true } = {}) {
  try {
    const offset1h = US_CASH.includes(m.category) ? 30 * 60e3 : 0; // US shares trade from half past the hour
    const c15 = px.c15?.rows?.length ? px.c15 : null;
    const fromSamples = MTF.barsFromSamples(c15 ? px.intraday.filter((x) => x.t > c15.at) : px.intraday);
    const b15 = c15 ? MTF.mergeBars(c15.rows, fromSamples) : fromSamples;
    const daily = px.daily.map(cleanBar).filter((b) => b.c > 0);
    const a = MTF.analyse({ b15, daily, now, formingDay, offset1h });
    const rates = {};
    for (const k of MTF.TF_ORDER) rates[k] = { ahead: MTF.TFS[k].aheadText, ...MTF.hitRates(a.studies[k]) };
    // a long run of exchange candles (fetched once a day) gives the patterns a proper history to be scored on
    let deep = prev?.mtf?.deep || null;
    if (px.c15?.long?.length >= 200) {
      const L = px.c15.long, L1h = MTF.aggregate(L, MTF.TFS['1h'].ms, offset1h), done = formingDay ? daily.slice(0, -1) : daily;
      const s15 = MTF.study(L, '15m'), s1h = MTF.study(L1h, '1h'), sd = MTF.study(done, '1d');
      deep = { at: ymd(now), bars: L.length, from: ymd(L[0].t), rates: { '15m': { ahead: MTF.TFS['15m'].aheadText, ...MTF.hitRates(s15) }, '1h': { ahead: MTF.TFS['1h'].aheadText, ...MTF.hitRates(s1h) } }, align: MTF.alignBacktest(L, L1h, done, s15, s1h, sd) };
    }
    if (deep) for (const k of ['15m', '1h']) if (deep.rates?.[k]?.n > rates[k].n) rates[k] = deep.rates[k];
    // running count since launch, kept in the forecast log (the file that is never published over when it cannot be read back)
    let live = prev?.mtf?.live || null;
    if (log) { log.mtf = MTF.tally(log.mtf, a.studies, a.bars, new Date(now).toISOString()); live = { since: log.mtf.since, pat: log.mtf.pat }; }
    const word = { up: 'up', down: 'down', side: 'sideways' };
    const detail = a.ready.length ? `${a.verdict.title}: ${MTF.TF_ORDER.filter((k) => a.tfs[k].ready).map((k) => `${MTF.TFS[k].label} ${word[a.tfs[k].label]}`).join(', ')}` : 'Not enough price history yet';
    return {
      signal: { value: a.ready.length ? a.score : 0, ready: a.ready.length > 0, detail },
      out: { at: new Date(now).toISOString(), score: a.score, weight: a.ready.length ? W.mtf : 0, verdict: a.verdict, tfs: a.tfs, rates, live, deep, source: c15 ? 'exchange 15-minute candles (Twelve Data), continued with the site\'s own price samples' : 'the site\'s own price samples' }
    };
  } catch (e) {
    console.log(`::warning title=${m.id} timeframes::${String(e?.message || e).slice(0, 200)}`);
    return { signal: null, out: prev?.mtf || null };
  }
}

function packOutput(m, px, news, fc, now, market, extra = {}) {
  px.daily = px.daily.map(cleanBar);
  const dd = px.last >= 20 ? 3 : 6; // currencies and low-priced markets lose real information at 3 decimals
  const daily = px.daily.slice(-260).map((r) => ({ date: new Date(r.t).toISOString().slice(0, 10), o: round(r.o, dd), h: round(r.h, dd), l: round(r.l, dd), c: round(r.c, dd) }));
  const lastSession = px.intraday.length ? (() => { const lastT = px.intraday.at(-1).t; return thinIntraday(px.intraday, now).filter((x) => lastT - x.t < INTRADAY_KEEP_MS && x.c > 0).map((x) => (x.h > 0 && x.l > 0 ? [x.t, round(x.c, 6), round(Math.max(x.h, x.c), 6), round(Math.min(x.l, x.c), 6)] : [x.t, round(x.c, 6)])); })() : [];
  const dec = m.category === 'fx' ? (px.last >= 20 ? 3 : 5) : px.last >= 10 ? 2 : px.last >= 1 ? 3 : 5;
  return {
    generatedAt: new Date(now).toISOString(),
    meta: { id: m.id, name: m.name, symbol: m.symbol, category: m.category, exchange: m.exchange || '', provider: m.provider, decimals: dec, tv: m.tv || undefined, ...extra.meta },
    instrument: m.instrument || `${m.name} (${m.symbol})`,
    market,
    price: {
      last: round(px.last, 6), prevClose: round(px.prevClose, 6),
      change: px.prevClose ? round(px.last - px.prevClose, 6) : null,
      changePct: px.prevClose ? round(100 * (px.last / px.prevClose - 1), 2) : null,
      asOf: new Date(px.lastTime).toISOString(), source: px.source, stale: px.stale,
      daily, intraday: lastSession, ...extra.price
    },
    forecast: fc,
    news: { fetchedAt: news.fetchedAt, items: news.items, scorer: news.scorer },
    sources: [...px.status, ...news.status],
    method: METHOD
  };
}

// ---------- AI analyst (Claude API) ----------
const AI_KEY = process.env.ANTHROPIC_API_KEY || '';           // optional upgrade (paid)
const AI_MODEL = process.env.AI_MODEL || 'claude-sonnet-5-5';
const GROQ_KEY = process.env.GROQ_API_KEY || '';               // Groq: free key, backup
const GROQ_MODELS = (process.env.GROQ_MODELS || 'openai/gpt-oss-120b,openai/gpt-oss-20b,qwen/qwen3.8-27b').split(',').map((x) => x.trim()).filter(Boolean);
const AI_PROVIDERS = (process.env.AI_PROVIDERS || 'anthropic,groq').split(',').map((x) => x.trim().toLowerCase());
const aiConfigured = () => AI_PROVIDERS.some((p) => (p === 'anthropic' && AI_KEY) || (p === 'groq' && GROQ_KEY));
const exhausted = new Set(); // models that hit a daily/minute limit during this run

const GROQ_URL = process.env.GROQ_URL || 'https://api.groq.com/openai/v1/chat/completions'; // overridable for local tests
async function openAIChat(url, key, model, system, user, extraHeaders = {}, extraBody = {}) {
  const reasoning = /gpt-5|\/o\d|gpt-oss/i.test(model);
  const body = { model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] };
  if (/gpt-5|\/o\d/i.test(model)) body.max_completion_tokens = 4000; else { body.max_tokens = reasoning ? 4000 : 1800; body.temperature = 0.3; }
  if (/gpt-oss/i.test(model)) body.reasoning_effort = 'low';
  if (/qwen/i.test(model)) body.reasoning_effort = 'none'; // Qwen on Groq: answer without a thinking pass
  Object.assign(body, extraBody);
  const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(90000), headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json', ...extraHeaders }, body: JSON.stringify(body) });
  const raw = await res.text(); let j = null; try { j = JSON.parse(raw); } catch { /* not json */ }
  if (!res.ok) {
    // keep the useful part of a limit message ("on tokens per day ... Please try again in 12m3s") inside the length cap
    const err = Array.isArray(j) ? j[0]?.error : j?.error; // Google's OpenAI-style endpoint can wrap the error in a list
    const full = (err?.message || j?.message || raw).toString();
    const e = new Error(`HTTP ${res.status} ${full.replace(/ in organization `[^`]*`/, '').replace(/ service tier `[^`]*`/, '').replace(/\s*Need more tokens\?.*$/s, '').slice(0, 220)}`);
    e.status = res.status;
    const ra = Number(res.headers.get('retry-after'));
    e.waitMs = groqWaitMs(full) ?? (ra > 0 ? ra * 1000 : null);
    throw e;
  }
  const msg = j?.choices?.[0]?.message || {};
  const text = (typeof msg.content === 'string' ? msg.content : Array.isArray(msg.content) ? msg.content.map((c) => c.text || '').join('') : '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  const info = `[${res.status} ${res.headers.get('content-type') || '?'} ${res.url}]`;
  return { text, raw: text ? '' : `${info} ${raw.slice(0, 200)}`, usage: j?.usage ? { input: j.usage.prompt_tokens, output: j.usage.completion_tokens } : undefined };
}
// Tries the configured providers in order; a model that is rate-limited is skipped for the rest of the run.
// Groq's 429 text ends with "Please try again in 1h2m3.5s": the wait in ms, or null.
function groqWaitMs(msg) {
  const m = String(msg).match(/(?:try again|retry) in\s+((?:\d+h)?(?:\d+m)?(?:[\d.]+s)?)/i); // Groq: "try again in", Google: "retry in 23.5s"
  if (!m || !m[1]) return null;
  const [, h = 0, mi = 0, se = 0] = m[1].match(/(?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?/);
  const ms = ((+h * 60 + +mi) * 60 + +se) * 1000;
  return ms > 0 ? ms : null;
}
async function callLLM(system, user) {
  const errors = [], waits = []; let tried = 0;
  for (const p of AI_PROVIDERS) {
    const attempts = p === 'anthropic' && AI_KEY ? [AI_MODEL] : p === 'groq' && GROQ_KEY ? GROQ_MODELS : [];
    for (const model of attempts) {
      const key = `${p}/${model}`;
      if (exhausted.has(key)) continue;
      tried++;
      try {
        let r;
        if (p === 'anthropic') {
          const res = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST', signal: AbortSignal.timeout(60000),
            headers: { 'x-api-key': AI_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
            body: JSON.stringify({ model, max_tokens: 1500, system, messages: [{ role: 'user', content: user }] })
          });
          const j = await res.json();
          if (!res.ok) { const e = new Error(`HTTP ${res.status} ${j?.error?.message || ''}`); e.status = res.status; throw e; }
          r = { text: (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(''), usage: j.usage ? { input: j.usage.input_tokens, output: j.usage.output_tokens } : undefined };
        } else {
          r = await openAIChat(GROQ_URL, GROQ_KEY, model, system, user);
        }
        if (!r.text.includes('{')) throw new Error(`reply had no JSON: ${(r.text || r.raw || '').replace(/\s+/g, ' ').slice(0, 220)}`);
        return { ...r, provider: p, model };
      } catch (e) {
        if ([429, 403, 413].includes(e.status)) exhausted.add(key); // daily/minute limit or request too large: skip for this run
        if (e.status === 429) waits.push(e.waitMs ?? 15 * 60e3); // no time given: 15 min
        errors.push(`${key}: ${e.message}`);
      }
    }
  }
  const err = new Error(errors.length ? errors.join(' | ') : 'no AI provider configured');
  // every model tried was over its limit: wait until the first one frees up
  if (tried && waits.length === tried) err.waitMs = Math.min(...waits);
  throw err;
}
const AI_EVERY_MIN = Number(process.env.AI_EVERY_MIN) || 60;    // regular cadence while the market is open
const AI_MOVE_PCT = Number(process.env.AI_MOVE_PCT) || 1.5;     // earlier refresh after a move this big
let AI_WAIT_UNTIL = 0;  // the AI allowance is used up until then (from Groq's "try again in"); kept in each market's ai.waitUntil
let aiCallsLeft = Number(process.env.AI_MAX_PER_RUN) || 1;      // spreads notes across runs and markets

function techIndicators(daily, last) {
  const c = daily.map((r) => r.c); if (last != null) c[c.length - 1] = last;
  const smaA = (n) => (c.length >= n ? c.slice(-n).reduce((a, b) => a + b, 0) / n : null);
  const emaS = (arr, n) => { const k = 2 / (n + 1); const o = []; let e = null; arr.forEach((v, i) => { if (i === n - 1) e = arr.slice(0, n).reduce((a, b) => a + b, 0) / n; else if (i >= n) e = v * k + e * (1 - k); o.push(i >= n - 1 ? e : null); }); return o; };
  let g = 0, l = 0, rsiV = null;
  for (let i = 1; i < c.length; i++) { const d = c[i] - c[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0); if (i <= 14) { g += up; l += dn; if (i === 14) { g /= 14; l /= 14; } } else { g = (g * 13 + up) / 14; l = (l * 13 + dn) / 14; } if (i >= 14) rsiV = l === 0 ? 100 : 100 - 100 / (1 + g / l); }
  const e12 = emaS(c, 12), e26 = emaS(c, 26); const line = c.map((_, i) => (e12[i] == null || e26[i] == null ? null : e12[i] - e26[i]));
  const st = line.findIndex((v) => v != null); const sig = new Array(c.length).fill(null); if (st >= 0) emaS(line.slice(st), 9).forEach((v, j) => { sig[st + j] = v; });
  const hist = line.map((v, i) => (v == null || sig[i] == null ? null : v - sig[i]));
  let crossAgo = null; for (let i = hist.length - 1; i > 0; i--) { if (hist[i] != null && hist[i - 1] != null && Math.sign(hist[i]) !== Math.sign(hist[i - 1])) { crossAgo = hist.length - 1 - i; break; } }
  const w = c.slice(-20); const m20 = smaA(20); const sdv = m20 ? Math.sqrt(w.reduce((a, b) => a + (b - m20) ** 2, 0) / w.length) : null;
  const trs = daily.slice(-15).map((r, i, a) => (i ? Math.max(r.h - r.l, Math.abs(r.h - a[i - 1].c), Math.abs(r.l - a[i - 1].c)) : null)).filter((x) => x != null && isFinite(x));
  const ret = (n) => (c.length > n ? round(100 * (c[c.length - 1] / c[c.length - 1 - n] - 1), 2) : null);
  const hiLo = (n) => { const a = daily.slice(-n); return { high: round(Math.max(...a.map((r) => r.h ?? r.c))), low: round(Math.min(...a.map((r) => r.l ?? r.c))) }; };
  return {
    sma20: round(m20), sma50: round(smaA(50)), sma200: round(smaA(200)), rsi14: round(rsiV, 1),
    macd: { line: round(line.at(-1), 4), signal: round(sig.at(-1), 4), histogram: round(hist.at(-1), 4), lastCrossSessionsAgo: crossAgo, histogramTrend: hist.at(-1) != null && hist.at(-2) != null ? (hist.at(-1) > hist.at(-2) ? 'rising' : 'falling') : null },
    bollinger20: m20 ? { upper: round(m20 + 2 * sdv), lower: round(m20 - 2 * sdv), percentB: round((c.at(-1) - (m20 - 2 * sdv)) / (4 * sdv), 2) } : null,
    atr14: trs.length ? round(trs.reduce((a, b) => a + b, 0) / trs.length) : null,
    returnsPct: { d1: ret(1), d5: ret(5), d20: ret(20), d60: ret(60) },
    range20: hiLo(20), range52w: hiLo(252)
  };
}

const AI_SYSTEM = `You are a senior cross-asset market analyst writing a short, live note for a CFD trader's dashboard.
Weigh the chart (trend, momentum, levels) and the news flow together, and say where they agree or conflict.
Rules:
- Use only the data provided. Do not invent prices, events, quotes or sources. If information is thin, say so.
- News items may be headline-only (not fully read) - treat those as weaker evidence.
- The quant model forecast is one input, not the truth; you may disagree with it and explain why.
- Be concrete: cite levels and numbers from the data. Plain English, no hype.
- timeframes (when present) reads the 15-minute, 1-hour and daily charts with fixed textbook rules and lists classic patterns just found. Say in a chart bullet whether the timeframes agree or conflict. Patterns are weak evidence on their own.
- scheduledEvents lists known releases ahead (reports, central-bank decisions, earnings). If one falls inside an outlook window, name it in that outlook or in risks.
- This is market commentary, not personal advice: no position sizing, no "you should buy/sell".
Respond with ONLY a JSON object, no markdown, matching:
{"stance":"bullish|bearish|neutral","confidence":"low|medium|high","headline":"<=90 chars","summary":"2-3 sentences",
 "chart":["3-5 short bullets on trend, momentum, volatility, levels"],"news":["2-4 short bullets on what the news flow implies"],
 "levels":{"support":[numbers],"resistance":[numbers]},
 "outlook":{"1d":"one sentence","3d":"one sentence","5d":"one sentence"},
 "flip":["1-2 things that would change this view"],"risks":["1-2 key risks or events to watch"]}`;

async function aiFor(m, out, prevAi, now) {
  if (!aiConfigured()) { if (!aiFor.warned) { aiFor.warned = true; console.log(`::warning title=AI analyst::off - no key reached the script (GROQ_API_KEY ${GROQ_KEY ? 'set' : 'empty'}, ANTHROPIC_API_KEY ${AI_KEY ? 'set' : 'empty'}, providers ${AI_PROVIDERS.join(',')})`); } return { status: 'off' }; }
  // The limit is for the whole Groq account: one market that hit it pauses the notes of all of them.
  if (prevAi?.waitUntil) AI_WAIT_UNTIL = Math.max(AI_WAIT_UNTIL, Date.parse(prevAi.waitUntil) || 0);
  if (AI_WAIT_UNTIL > now) return prevAi ? { ...prevAi, waitUntil: new Date(AI_WAIT_UNTIL).toISOString() } : { status: 'pending', waitUntil: new Date(AI_WAIT_UNTIL).toISOString() };
  const prevOk = prevAi && prevAi.status === 'ok' && prevAi.at;
  const ageMin = prevOk ? (now - Date.parse(prevAi.at)) / 60e3 : Infinity;
  const moved = prevOk && prevAi.price ? Math.abs(out.price.last / prevAi.price - 1) * 100 : 0;
  const every = out.market === 'open' ? AI_EVERY_MIN : Math.max(AI_EVERY_MIN, 360);
  const due = !prevOk || ageMin >= every - 4 || (moved >= AI_MOVE_PCT && ageMin >= 20);
  if (!due) return prevAi;
  if (aiCallsLeft <= 0 || OFFLINE) return prevAi || { status: 'pending' };
  aiCallsLeft--;
  const f = out.forecast;
  const payload = {
    market: { name: m.name, symbol: m.symbol, category: m.category, exchange: m.exchange || '', instrument: out.instrument },
    asOf: out.price.asOf, marketStatus: out.market,
    price: { last: out.price.last, previousClose: out.price.prevClose, changePct: out.price.changePct },
    scheduledEvents: (out.events || []).slice(0, 5).map((e) => ({ name: e.name, date: e.date, hoursAway: Math.max(0, Math.round((Date.parse(e.at) - now) / 36e5)), note: e.note || undefined })),
    indicators: techIndicators(out.price.daily.map((r) => ({ h: r.h, l: r.l, c: r.c })), out.price.last),
    last30Closes: out.price.daily.slice(-30).map((r) => [r.date, r.c]),
    keyLevels: f.levels,
    timeframes: out.mtf?.verdict ? { verdict: out.mtf.verdict.title, ...Object.fromEntries(MTF.TF_ORDER.filter((k) => out.mtf.tfs[k]?.ready).map((k) => [k, { reading: out.mtf.tfs[k].label, detail: out.mtf.tfs[k].text, patterns: out.mtf.tfs[k].patterns.map((x) => `${x.name} (${x.ago} bar${x.ago === 1 ? '' : 's'} ago)`) }])) } : undefined,
    quantModel: { bias: f.bias, score: f.score, dailyVolatilityPct: round(f.sigmaDaily * 100, 2), signals: f.signals.map((x) => ({ name: x.name, value: x.value, detail: x.detail })), horizons: f.horizons },
    news: (out.news.items || []).filter((n) => !(n.ai && n.ai.rel === false)).slice(0, 15).map((n) => ({ title: n.title, source: n.source, hoursAgo: round((now - Date.parse(n.publishedAt)) / 36e5, 1), read: n.read?.status || 'headline', modelScore: n.score, scoredBy: n.ai ? 'ai' : 'keywords', priceSincePct: n.since ?? null, keyPhrases: n.read?.keyPhrases || [] }))
  };
  try {
    let userMsg = `Write the analyst note for this market data:\n${JSON.stringify(payload)}`;
    if (userMsg.length > 14000) { payload.news = payload.news.slice(0, 8); payload.last30Closes = payload.last30Closes.slice(-15); userMsg = `Write the analyst note for this market data:\n${JSON.stringify(payload)}`; } // free tiers cap ~8k tokens per request
    const llm = await callLLM(AI_SYSTEM, userMsg);
    const text = llm.text;
    const note = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    const clip = (x, n) => String(x ?? '').slice(0, n);
    const list = (a, k, n) => (Array.isArray(a) ? a.slice(0, k).map((x) => clip(x, n)) : []);
    const nums = (a) => (Array.isArray(a) ? a.map(Number).filter(isFinite).slice(0, 4) : []);
    console.log(`::notice title=AI analyst ${m.id}::note written by ${llm.provider}/${llm.model} (${llm.usage ? llm.usage.input + ' in / ' + llm.usage.output + ' out tokens' : 'usage n/a'})`);
    return {
      status: 'ok', at: new Date(now).toISOString(), provider: llm.provider, model: llm.model, price: out.price.last,
      stance: ['bullish', 'bearish', 'neutral'].includes(note.stance) ? note.stance : 'neutral',
      confidence: ['low', 'medium', 'high'].includes(note.confidence) ? note.confidence : 'low',
      headline: clip(note.headline, 140), summary: clip(note.summary, 700),
      chart: list(note.chart, 5, 240), news: list(note.news, 4, 240),
      levels: { support: nums(note.levels?.support), resistance: nums(note.levels?.resistance) },
      outlook: { '1d': clip(note.outlook?.['1d'], 240), '3d': clip(note.outlook?.['3d'], 240), '5d': clip(note.outlook?.['5d'], 240) },
      flip: list(note.flip, 2, 240), risks: list(note.risks, 2, 240),
      usage: llm.usage
    };
  } catch (e) {
    let wait = {};
    if (e.waitMs) {
      AI_WAIT_UNTIL = now + Math.min(Math.max(e.waitMs, 5 * 60e3), 12 * 36e5); // between 5 min and 12 h
      wait = { waitUntil: new Date(AI_WAIT_UNTIL).toISOString() };
      const at = new Date(AI_WAIT_UNTIL).toLocaleTimeString('en-GB', { timeZone: ALERT_TZ, hour: '2-digit', minute: '2-digit' });
      console.log(`::warning title=AI analyst paused::the free AI allowance is used up on every model; the next note is tried in ${Math.round((AI_WAIT_UNTIL - now) / 60e3)} min (about ${at}, ${ALERT_TZ}). Notes already written stay on the page.`);
    }
    console.log(`::warning title=AI analyst ${m.id}::${String(e.message).replace(/organization `[^`]*`/g, 'organization').slice(0, 300)}`);
    return prevOk ? { ...prevAi, ...wait, lastError: String(e.message).slice(0, 200), lastErrorAt: new Date(now).toISOString() } : { status: 'error', error: String(e.message).slice(0, 200), at: new Date(now).toISOString(), ...wait };
  }
}

// ---------- AI news scoring (stocks) and screening (all markets) ----------
// The keyword lists are built for natural gas and commodities; for a company they mostly catch generic words.
// Here an AI model reads each new headline once and says (a) whether the story is really about this market,
// (b) its likely effect on the price over 1-5 sessions (-2..+2) and (c) whether it is market-moving ("big", sent as
// a Telegram news alert). Results are cached per headline, so only new headlines are sent.
// Models are tried in order: Google's free Gemini API first (GEMINI_API_KEY, added Dec 2026 because the free Groq
// allowance ran out for hours a day), then Groq's free models. The 1-minute news watcher (below) screens new headlines
// as they appear and hands its results to the 5-minute build through the Actions cache, so a headline is judged once.
// A model that is at its limit is skipped for the rest of the run. Any failure keeps the keyword scores.
const NEWS_AI_VERSION = 2; // 2: adds "big" (market-moving news, sent as a news alert)
const GEMINI_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_URL = process.env.GEMINI_URL || 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'; // overridable for local tests
const GEMINI_NEWS_MODELS = (process.env.GEMINI_MODELS || 'gemini-3.5-flash-lite,gemini-3.1-flash-lite').split(',').map((x) => x.trim()).filter(Boolean);
// NEWS_AI_MODELS (repo variable) lists Groq models, or "gemini/<model>" / "groq/<model>" entries. Without a gemini
// entry the GEMINI_MODELS list goes first.
const NEWS_AI_MODELS = (() => {
  const list = (process.env.NEWS_AI_MODELS || 'openai/gpt-oss-20b,openai/gpt-oss-120b,qwen/qwen3.8-27b').split(',').map((x) => x.trim()).filter(Boolean)
    .map((x) => (/^(gemini|groq)\//.test(x) ? x : `groq/${x}`));
  return list.some((x) => x.startsWith('gemini/')) ? list : [...GEMINI_NEWS_MODELS.map((x) => `gemini/${x}`), ...list];
})();
const NEWS_AI_CATEGORIES = (process.env.NEWS_AI_CATEGORIES || 'equity,etf,energy').split(',').map((x) => x.trim()).filter(Boolean);
const NEWS_AI_BATCH = 20;          // headlines per request in the build (the watcher sends up to 40 across markets)
const NEWS_ALERTS_ON = (process.env.ALERT_TYPES || 'news').split(',').map((x) => x.trim()).includes('news');
const NEWS_AI_RETRY_MIN = 4;       // after a failed attempt, wait for the next news refresh
let newsAiCallsLeft = Number(process.env.NEWS_AI_MAX_PER_RUN) || 6;
const NEWS_AI_SYSTEM = `You score news headlines for a trader. Each headline is listed under the market it was found for; judge it for that market only.
For each numbered headline return:
- "about": true if the story is mainly about this market (the company, or the commodity) or directly affects its price; false if it only mentions it in passing, lists many markets, or is mainly about something else.
- "score": the likely effect on this market's price over the next 1 to 5 trading days, an integer from -2 to 2: -2 clearly negative, -1 mildly negative, 0 neutral, mixed, unclear or already priced in, 1 mildly positive, 2 clearly positive. A headline that only reports a past price move ("shares fall 5%") gets at most 1 point in that direction. Opinion pieces and "should you buy" articles get at most 1 point.
- "big": true only for news a trader in this market must see now because it can move the price sharply within a day: an unexpected supply or demand shock (outage, pipeline or LNG plant shutdown, hurricane, freeze, sanctions, war escalation, OPEC+ decision), an official report far from expectations (EIA storage, inventories), earnings or guidance far from expectations, a takeover, a major regulatory or court decision, a big contract won or lost, a sudden CEO exit, a sharp change in the weather outlook for gas. false for routine market wraps, reports of a price move, previews, opinion and "should you buy" pieces, analyst rating notes, and stories that repeat older news. Most headlines are false.
- "why": the reason in at most 12 plain words.
Judge only from the headline and source. Do not assume facts that are not in the headline.
Answer with only a JSON object: {"items":[{"i":1,"about":true,"score":0,"big":false,"why":"..."}]}`;
const marketLine = (m) => `${m.name} (${m.symbol}${m.exchange ? ', ' + m.exchange : ''}${m.category === 'etf' ? ', ETF' : m.category === 'equity' ? ' shares' : ''})${m.newsContext ? `. ${m.newsContext}` : ''}`;
function newsModel(entry) {
  const [p, ...rest] = entry.split('/');
  const model = rest.join('/');
  return p === 'gemini' ? { p, model, url: GEMINI_URL, key: GEMINI_KEY } : { p: 'groq', model, url: GROQ_URL, key: GROQ_KEY };
}
const newsAiReady = () => NEWS_AI_MODELS.some((e) => newsModel(e).key);
// One request per call, for headlines of one or more markets: groups = [{ m, items }]. Returns a Map item -> result
// (the cached record), plus the model used, token use and errors. `paused(key)` lets the watcher skip models it knows
// are at their limit; `onLimit(key, ms)` is told when a model hits a limit.
async function screenHeadlines(groups, now, { paused = () => false, onLimit = () => {} } = {}) {
  const list = [], lines = [];
  for (const g of groups) {
    if (!g.items.length) continue;
    lines.push(`${lines.length ? '\n' : ''}Market: ${marketLine(g.m)}\nHeadlines:`);
    for (const it of g.items) { list.push(it); lines.push(`${list.length}. [${it.source}, ${Math.max(0, Math.round((now - Date.parse(it.publishedAt)) / 36e5))}h ago] ${it.title}`); }
  }
  const out = { results: new Map(), model: null, usage: null, errors: [] };
  if (!list.length) return out;
  const user = lines.join('\n');
  for (const entry of NEWS_AI_MODELS) {
    const { p, model, url, key: apiKey } = newsModel(entry);
    const key = `${p}/${model}`;
    if (!apiKey || exhausted.has(key) || paused(key)) continue;
    const body = { temperature: 0, max_tokens: (/gpt-oss|qwen|gemini/i.test(model) ? 1200 : 100) + 60 * list.length, response_format: { type: 'json_object' } };
    if (p === 'gemini') body.reasoning_effort = 'low';
    try {
      let r;
      try { r = await openAIChat(url, apiKey, model, NEWS_AI_SYSTEM, user, {}, body); }
      catch (e) {
        // a model that refuses JSON mode or the reasoning setting gets one plain try
        if (e.status !== 400 || !/response_format|json|reasoning/i.test(e.message)) throw e;
        body.response_format = undefined; body.reasoning_effort = undefined; // undefined also drops openAIChat's own default
        r = await openAIChat(url, apiKey, model, NEWS_AI_SYSTEM, user, {}, body);
      }
      const j = JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1));
      for (const x of Array.isArray(j.items) ? j.items : []) {
        const it = list[Number(x.i) - 1];
        const sc = Math.round(Number(x.score));
        if (!it || out.results.has(it) || !isFinite(sc)) continue;
        out.results.set(it, { v: NEWS_AI_VERSION, s: clamp(sc, -2, 2), rel: x.about !== false && x.about !== 'false', big: x.big === true || x.big === 'true' || undefined, why: String(x.why ?? '').replace(/\s+/g, ' ').trim().slice(0, 100), m: model.replace(/^.*\//, '') });
      }
      if (!out.results.size) throw new Error(`no usable scores in the reply: ${r.text.replace(/\s+/g, ' ').slice(0, 160)}`);
      out.model = key; out.usage = r.usage;
      return out;
    } catch (e) {
      if ([429, 403, 413, 404].includes(e.status) || /does not exist|model_not_found|decommissioned|not found/i.test(e.message)) {
        exhausted.add(key);
        if (e.status === 429) onLimit(key, e.waitMs ?? (/per ?day|daily|PerDay/i.test(e.message) ? 60 * 60e3 : 2 * 60e3));
        else onLimit(key, 6 * 36e5); // unknown model or no access: try again in 6 hours
      }
      out.errors.push(`${key}: ${String(e.message).slice(0, 160)}`);
    }
  }
  if (!out.errors.length) out.errors.push(newsAiReady() ? 'every AI model is unavailable or at its limit for this run' : 'no GEMINI_API_KEY or GROQ_API_KEY');
  return out;
}

async function aiScoreNews(m, news, prevNews, now) {
  const items = news.items || [];
  const scoring = NEWS_AI_CATEGORIES.includes(m.category);
  if ((!scoring && !NEWS_ALERTS_ON) || !items.length) return;
  // where the AI does not score the news signal it only screens headlines for news alerts: kept as aiq, not ai
  const F = scoring ? 'ai' : 'aiq';
  // reuse earlier AI scores for the same headline: this market's previous build, then the news watcher's results
  const cache = new Map((prevNews?.items || []).filter((x) => x[F] && x[F].v === NEWS_AI_VERSION).map((x) => [titleKey(x.title), x[F]]));
  let fromWatch = 0;
  for (const it of items) {
    if (it[F] && it[F].v === NEWS_AI_VERSION) continue;
    const c = cache.get(titleKey(it.title)) || WATCH.screened?.[`${m.id}|${titleKey(it.title)}`];
    if (c && c.v === NEWS_AI_VERSION) { it[F] = { v: c.v, s: c.s, rel: c.rel, big: c.big, why: c.why, m: c.m }; if (!cache.has(titleKey(it.title))) fromWatch++; }
    else delete it[F];
  }
  if (fromWatch) console.log(`AI news ${m.id}: ${fromWatch} headline(s) already judged by the news watcher`);
  const prevScorer = (scoring ? news.scorer || prevNews?.scorer : news.screen || prevNews?.screen) || {};
  const result = { kind: 'ai', model: prevScorer.model, triedAt: prevScorer.triedAt, error: prevScorer.error };
  if (scoring) news.scorer = result; else news.screen = result;
  const setR = (r) => { if (scoring) news.scorer = r; else news.screen = r; };
  const todo = items.filter((it) => !it[F]).slice(0, NEWS_AI_BATCH); // newest first
  const retryOk = !news.reused || !prevScorer.error || !prevScorer.triedAt || now - Date.parse(prevScorer.triedAt) > NEWS_AI_RETRY_MIN * 60e3;
  if (todo.length && !newsAiReady()) setR({ kind: 'keywords', error: 'no GEMINI_API_KEY or GROQ_API_KEY' });
  else if (todo.length && retryOk && newsAiCallsLeft > 0) {
    newsAiCallsLeft--;
    const r = await screenHeadlines([{ m, items: todo }], now);
    for (const [it, rec] of r.results) it[F] = rec;
    if (r.results.size) {
      setR({ kind: 'ai', model: r.model.replace(/^(groq|gemini)\//, ''), triedAt: new Date(now).toISOString() });
      console.log(`::notice title=AI news ${m.id}::${r.results.size} of ${todo.length} new headlines ${scoring ? 'scored' : 'screened for news alerts'} by ${r.model} (${r.usage ? r.usage.input + ' in / ' + r.usage.output + ' out tokens' : 'usage n/a'})`);
    } else {
      setR({ kind: 'ai', model: prevScorer.model, triedAt: new Date(now).toISOString(), error: r.errors.join(' | ').slice(0, 300) });
      console.log(`::warning title=AI news ${m.id}::${scoring ? 'keyword scores kept for new headlines' : 'news alerts wait for the next refresh'} - ${r.errors.join(' | ').slice(0, 300)}`);
    }
  }
  const mName = (x) => (x ? (/gemini/.test(x) ? `${x} on Google` : `${x} on Groq`) : '');
  for (const it of items) it.score = storyScore(it);
  if (!scoring) {
    const nQ = items.filter((it) => it.aiq).length;
    news.status = [...(news.status || []).filter((s) => !/^AI news (scoring|screening)/.test(s.name)),
      { name: `AI news screening for alerts: ${nQ} of ${items.length} stories checked${news.screen.model ? ` (${mName(news.screen.model)})` : ''}`, ok: nQ === items.length || !news.screen.error, error: news.screen.error || '' }];
    return;
  }
  const nAi = items.filter((it) => it.ai).length, off = items.filter((it) => it.ai && it.ai.rel === false).length;
  news.status = [...(news.status || []).filter((s) => !/^AI news scoring/.test(s.name)),
    { name: `AI news scoring: ${nAi} of ${items.length} stories scored${off ? `, ${off} not about this market` : ''}${news.scorer.model ? ` (${mName(news.scorer.model)})` : ''}`, ok: nAi === items.length || !news.scorer.error, error: news.scorer.error || (nAi < items.length ? 'the rest keep keyword scores until the next refresh' : '') }];
}

// ---------- Alerts (shown on the page; sent to Telegram when a bot is set up) ----------
// Each build compares the new data with the previous build's and records what changed. A small memory kept in the
// market's own data file (alerts.state) makes every alert fire once. The first build that has no memory yet only
// records the current state, so deploying this never sends a burst of old news.
const ALERTS_VERSION = 1;
const TG_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TG_CHAT = process.env.TELEGRAM_CHAT_ID || '';
const TG_API = process.env.TELEGRAM_API || 'https://api.telegram.org'; // overridable for local tests
const ALERT_TYPES = (process.env.ALERT_TYPES || 'move,step,level,flip,analyst,event,news,weather').split(',').map((x) => x.trim()).filter(Boolean);
const ALERT_MARKETS = (process.env.ALERT_MARKETS || '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean); // empty = all
const ALERT_TZ = process.env.ALERT_TZ || 'Europe/Bucharest';
const ALERT_QUIET = (process.env.ALERT_QUIET_HOURS || '').match(/^(\d{1,2})-(\d{1,2})$/); // e.g. 23-7: sent silently
const ALERT_EVENT_LEAD_MIN = Number(process.env.ALERT_EVENT_LEAD_MIN) || 60;
// important news: a fresh headline the AI marks as market-moving ("big"). Only headlines published in the last
// ALERT_NEWS_MAX_AGE_H hours count, at most ALERT_NEWS_PER_RUN per market per refresh, and a headline that mostly
// repeats one already sent in the last 12 hours (another outlet on the same story) is skipped.
const ALERT_NEWS_MAX_AGE_H = Number(process.env.ALERT_NEWS_MAX_AGE_H) || 4;
const ALERT_NEWS_PER_RUN = 2;
// price steps: an alert each time the price has moved this many % from the price at the market's previous step alert
const ALERT_STEP_PCT = process.env.ALERT_STEP_PCT === undefined || process.env.ALERT_STEP_PCT === '' ? 0.5 : Number(process.env.ALERT_STEP_PCT) || 0; // 0 = off
const ALERT_STEP_MARKETS = (process.env.ALERT_STEP_MARKETS || '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean); // empty = all
// weather outlook alerts for natural gas (scripts/weather.mjs alertCheck): heating degree days the 2-week outlook must
// gain or lose before an alert; repo variable ALERT_WX_HDD (default 10, 0 = off)
const ALERT_WX_HDD = process.env.ALERT_WX_HDD === undefined || process.env.ALERT_WX_HDD === '' ? WX.ALERT_HDD : Math.max(0, Number(process.env.ALERT_WX_HDD) || 0);
const ALERT_STEP_LOG_KEEP = 10; // the page keeps the last 10 step alerts besides the other alerts
const ALERT_LEVEL_COOLDOWN_H = 6, ALERT_FLIP_COOLDOWN_H = 2, ALERT_ANALYST_COOLDOWN_H = 4, ALERT_LOG_KEEP = 25;
const OUTBOX = [];             // alerts found in this build, sent at the end of main()
const TG_OFF = new Set();      // markets whose Telegram alerts were switched off on the page (watchlist.json telegramOff)
const tzTime = (t, opts = {}) => new Intl.DateTimeFormat('en-GB', { timeZone: ALERT_TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...opts }).format(new Date(t));
const dirOf = (bias) => (/^Bullish/.test(bias || '') ? 1 : /^Bearish/.test(bias || '') ? -1 : 0);

const newsWords = (t) => new Set(String(t).toLowerCase().replace(/[^a-z0-9%$. ]+/g, ' ').split(/\s+/).filter((w) => w.length > 3));
const newsSimilar = (a, b) => { let n = 0; for (const w of a) if (b.has(w)) n++; return n / Math.max(1, Math.min(a.size, b.size)) >= 0.6; };
function newsAlertText(it, a, now) {
  const mins = Math.max(0, Math.round((now - Date.parse(it.publishedAt)) / 60e3)), ago = mins < 60 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`;
  const lean = a.s > 0 ? 'likely positive' : a.s < 0 ? 'likely negative' : 'direction unclear';
  return `${it.title} (${it.source}, ${ago}) · ${lean} for the price${a.why ? `: ${a.why}` : ''}`;
}

function alertsFor(m, out, prev, now) {
  const dec = out.meta.decimals ?? 2;
  const f = (x) => Number(x).toFixed(dec);
  const prevA = prev?.alerts?.v === ALERTS_VERSION ? prev.alerts : null;
  const seed = !prevA;                              // no memory yet: record only
  const st = seed ? { side: {}, sent: {} } : structuredClone(prevA.state || { side: {}, sent: {} });
  st.side ||= {}; st.sent ||= {};
  const found = [];
  const fire = (type, key, text, extra = {}) => {
    if (st.sent[key]) return false;
    st.sent[key] = new Date(now).toISOString();
    if (!seed) found.push({ t: new Date(now).toISOString(), type, text, ...extra });
    return true;
  };
  const hoursSince = (key) => (st.sent[key] ? (now - Date.parse(st.sent[key])) / 36e5 : Infinity);
  const last = out.price.last, prevClose = out.price.prevClose, sigma = out.forecast.sigmaDaily;
  const daily = out.price.daily || [];
  const session = daily.at(-1)?.date || ymd(now);

  // 1. Unusual move: today's change beyond the range that holds on about 90% of days, and beyond 3 sigma
  if (last && prevClose && sigma) {
    const z = Math.log(last / prevClose) / sigma, pct = 100 * (last / prevClose - 1);
    const band = 100 * (Math.exp(Z90 * sigma) - 1);
    // both thresholds crossed at once give one line (the larger); each fires once per session and direction
    const lvl = Math.abs(z) >= 3 ? 2 : Math.abs(z) >= Z90 ? 1 : 0;
    if (lvl && !st.sent[`move:${session}:${Math.sign(z)}:${lvl}`]) {
      for (let k = 1; k < lvl; k++) st.sent[`move:${session}:${Math.sign(z)}:${k}`] ||= new Date(now).toISOString();
      fire('move', `move:${session}:${Math.sign(z)}:${lvl}`, `${pct > 0 ? 'Up' : 'Down'} ${Math.abs(pct).toFixed(1)}% today: ${lvl === 2 ? 'a very large' : 'an unusual'} move (90% of days stay within ±${band.toFixed(1)}%)`);
    }
  }

  // 1b. Price steps: every ALERT_STEP_PCT move from the price at the previous step alert, in either direction.
  //     A jump of several steps between two builds is one alert with the whole move. Prices are sampled about
  //     every 5 minutes, so a spike that reverses between two samples is not seen.
  if (ALERT_STEP_PCT > 0 && last > 0 && (!ALERT_STEP_MARKETS.length || ALERT_STEP_MARKETS.includes(String(m.id).toUpperCase()))) {
    if (!(st.anchor > 0)) st.anchor = last;      // first sight: remember the price, no alert
    else {
      const mv = 100 * (last / st.anchor - 1);
      if (Math.abs(mv) >= ALERT_STEP_PCT - 1e-9) {
        const today = out.price.changePct;
        const text = `${mv > 0 ? '▲ +' : '▼ '}${mv.toFixed(2)}% since the last price alert: ${f(st.anchor)} → ${f(last)}${today != null ? ` (today ${today > 0 ? '+' : ''}${today.toFixed(2)}%)` : ''}`;
        if (!seed) found.push({ t: new Date(now).toISOString(), type: 'step', text });
        st.anchor = last;
      }
    }
  }

  // 2. Key level breaks: the 50- and 200-day averages and the high/low of the previous 20 sessions.
  //    A side only changes once the price is clearly past the level (a quarter of a day's typical move), and a
  //    break only counts when the price itself moved through it (a level that moved past a still price is ignored).
  if (last && sigma) {
    const prior = daily.length > 21 ? daily.slice(-21, -1) : []; // the newest bar is the live session
    const lv = out.forecast.levels || [];
    const L = [
      ['50-day average', lv.find((x) => x.label === '50-day average')?.price],
      ['200-day average', lv.find((x) => x.label === '200-day average')?.price],
      ['20-day high', prior.length ? Math.max(...prior.map((x) => x.h ?? x.c)) : null],
      ['20-day low', prior.length ? Math.min(...prior.map((x) => x.l ?? x.c)) : null]
    ];
    const prevLast = prev?.price?.last;
    for (const [label, p] of L) {
      if (!(p > 0)) continue;
      const buf = 0.25 * sigma * p;
      const side = last > p + buf ? 'above' : last < p - buf ? 'below' : null;
      if (!side) continue;                          // too close to call: keep the old side
      const old = st.side[label];
      st.side[label] = side;
      if (!old || old === side) continue;
      const movedThrough = prevLast != null && (side === 'above' ? prevLast <= p + buf : prevLast >= p - buf);
      if (!movedThrough || hoursSince(`lvl:${label}`) < ALERT_LEVEL_COOLDOWN_H) continue;
      delete st.sent[`lvl:${label}`];
      const what = label === '20-day high' ? 'New 20-day high: broke above' : label === '20-day low' ? 'New 20-day low: broke below' : `Crossed ${side}`;
      fire('level', `lvl:${label}`, `${what} the ${label === '20-day high' || label === '20-day low' ? 'previous ' : ''}${label} at ${f(p)}`);
    }
  }

  // 3. Model lean flips between bullish and bearish (passing through Neutral does not count as a flip)
  const d = dirOf(out.forecast.bias);
  if (d) {
    if (!st.dir) st.dir = d;
    else if (d !== st.dir && hoursSince('flip') >= ALERT_FLIP_COOLDOWN_H) {
      const h1 = out.forecast.horizons?.[1];
      delete st.sent.flip;
      fire('flip', 'flip', `Model lean flipped to ${d > 0 ? 'bullish' : 'bearish'} (was ${st.dir > 0 ? 'bullish' : 'bearish'})${h1 ? `: 1-day centre ${f(h1.center)}, ${Math.round(100 * h1.pUp)}% chance of closing higher` : ''}`);
      st.dir = d;
    }
  }

  // 4. AI analyst switches between bullish and bearish in a new note. Hourly notes often wobble through
  //    "neutral", so neutral is ignored (like the model lean) and there is at most one such alert per 4 hours.
  const ai = out.ai;
  const side = (x) => (/bull/i.test(x || '') ? 'bullish' : /bear/i.test(x || '') ? 'bearish' : null);
  if (ai?.status === 'ok' && side(ai.stance)) {
    if (!side(st.stance)) st.stance = side(ai.stance);
    else if (side(ai.stance) !== st.stance && ai.at !== prev?.ai?.at && hoursSince('analyst') >= ALERT_ANALYST_COOLDOWN_H) {
      delete st.sent.analyst;
      fire('analyst', 'analyst', `AI analyst turned ${side(ai.stance)} (was ${st.stance})${ai.headline ? `: ${ai.headline}` : ''}`);
      st.stance = side(ai.stance);
    }
  }

  // 5. Scheduled events. Release days move (US holidays, closures, a rescheduled meeting or earnings date), so:
  //    a. a changed day or time for a release already announced here -> one "new time" alert
  //    b. a release that moves away from its usual day -> one heads-up when it is 7 days or less away
  //    c. a reminder shortly before, at the real time (all-day events such as earnings: from 18:00 UTC the day before)
  const zone = ALERT_TZ.split('/').pop().replace(/_/g, ' ');
  const whenOf = (e, at = e.at, date = e.date) => (e.allDay ? dayLabel(date) : `${tzTime(at, { weekday: 'short', day: 'numeric', month: 'short' })} ${zone} time`);
  const why = (e) => (e.expected ? ` (${e.why}; ${/^eia/.test(e.id) ? 'EIA has' : 'the publisher has'} not confirmed it yet)` : e.why ? ` (${e.why})` : '');
  st.evAt ||= {};
  for (const e of out.events || []) {
    if (!e.slot) continue;
    const was = st.evAt[e.slot], mark = e.allDay ? e.date : e.at, future = (e.allDay ? Date.parse(e.date + 'T23:59:59Z') : Date.parse(e.at)) > now;
    if (was && was !== mark && future) {
      const old = e.allDay ? dayLabel(was) : `${tzTime(was, { weekday: 'short', day: 'numeric', month: 'short' })}`;
      const txt = `now ${whenOf(e)}, was ${old}${why(e)}`;
      if (fire('event', `evchg:${e.slot}:${mark}`, `${e.name}: ${txt}`, { event: `chg:${e.slot}:${mark}`, eventName: `${e.name.replace(/ \(expected date\)/, '')} rescheduled`, eventWhen: txt })) st.sent[`evmove:${e.slot}:${mark}`] ||= new Date(now).toISOString();
    }
    st.evAt[e.slot] = mark;
  }
  for (const e of out.events || []) {
    if (!e.moved || !e.usual || e.allDay) continue;
    const at = Date.parse(e.at);
    if (at - now > 7 * 864e5 || at - now <= ALERT_EVENT_LEAD_MIN * 60e3) continue; // inside the reminder window the reminder says it
    const txt = `${e.expected ? 'expected ' : ''}on ${whenOf(e)} instead of ${tzTime(e.usual.at, { weekday: 'short', day: 'numeric', month: 'short' })}${why(e)}`;
    fire('event', `evmove:${e.slot}:${e.at}`, `${e.name} moves: ${txt}`, { event: `mv:${e.slot}:${e.at}`, eventName: `${e.name} moves`, eventWhen: txt });
  }
  for (const e of out.events || []) {
    const at = Date.parse(e.at);
    const due = e.allDay ? now >= Date.parse(e.date + 'T00:00:00Z') - 6 * 36e5 && now < Date.parse(e.date + 'T00:00:00Z') + 864e5
      : at > now && at - now <= ALERT_EVENT_LEAD_MIN * 60e3;
    if (!due) continue;
    const when = e.allDay ? `on ${dayLabel(e.date)} (time not announced)`
      : `at ${tzTime(at)} ${zone} time (in ${Math.max(1, Math.round((at - now) / 60e3))} min)${e.moved ? ` · moved from ${dayLabel(e.usual.date)}${why(e)}` : ''}`;
    const key = e.allDay ? `${e.id}:${e.date}` : `${e.id}:${e.at}`;
    if (!e.allDay && now - Date.parse(st.sent[`ev:${e.id}:${e.date}`] || 0) < 2 * 36e5) continue; // already reminded under the older key format
    fire('event', `ev:${key}`, `${e.name} ${when}`, { event: key, eventName: e.name, eventWhen: when });
  }
  for (const [k, t] of Object.entries(st.evAt)) if (now - Date.parse(t.length === 10 ? t + 'T23:59:59Z' : t) > 2 * 864e5) delete st.evAt[k];

  // 6. Important news: a fresh headline the AI marked as market-moving. Several outlets often carry the same story,
  //    so a headline sharing most of its words with one sent in the last 12 hours is skipped.
  //    While the 1-minute news watcher is running it sends these itself: its alerts are copied into this market's
  //    log here (not sent again), and this build's own news check stands down.
  st.newsT = (st.newsT || []).filter((x) => now - Date.parse(x.t) < 12 * 36e5);
  if (watchFresh(now)) {
    for (const x of (WATCH.sent || []).filter((x) => x.id === m.id).sort((a, b) => Date.parse(a.t) - Date.parse(b.t))) {
      if (st.sent[x.key] || now - Date.parse(x.t) > 3 * 864e5) continue;
      st.sent[x.key] = x.t;
      st.newsT.push({ t: x.t, title: x.title });
      if (!seed) found.push({ t: x.t, type: 'news', text: x.text, link: x.link, lean: x.lean, tg: false, by: 'watcher' });
    }
  } else {
    let nNews = 0;
    for (const it of (out.news?.items || []).slice().sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt))) {
      const a = it.ai || it.aiq;
      if (!a || a.v !== NEWS_AI_VERSION || !a.big || a.rel === false) continue;
      const age = now - Date.parse(it.publishedAt);
      if (!(age >= -36e5 && age <= ALERT_NEWS_MAX_AGE_H * 36e5)) continue;
      const key = `news:${titleKey(it.title).slice(0, 80)}`;
      if (st.sent[key] || nNews >= ALERT_NEWS_PER_RUN) continue;
      const w = newsWords(it.title);
      if (st.newsT.some((x) => newsSimilar(w, newsWords(x.title)))) { st.sent[key] = new Date(now).toISOString(); continue; }
      if (fire('news', key, newsAlertText(it, a, now), { link: /^https?:\/\//.test(it.link || '') ? it.link : undefined, lean: Math.sign(a.s) })) {
        st.newsT.push({ t: new Date(now).toISOString(), title: it.title });
        nNews++;
      }
    }
  }

  // 7. Weather outlook (natural gas): the 2-week US heating demand outlook shifted, or turned colder/warmer than normal
  if (ALERT_WX_HDD > 0) for (const a of out._wxAlerts || []) fire('weather', a.key, a.text, { lean: a.dir });

  // forget sent markers older than 3 days, except the ones that hold state; move and reschedule notes are kept until the release is past
  for (const [k, t] of Object.entries(st.sent)) {
    const ev = k.match(/^ev(?:move|chg):.*:(\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z)?)$/);
    if (ev ? now - Date.parse(ev[1].length === 10 ? ev[1] + 'T23:59:59Z' : ev[1]) > 864e5 : now - Date.parse(t) > 3 * 864e5 && !/^(lvl:|flip$|analyst$)/.test(k)) delete st.sent[k];
  }
  let nStep = 0, nOther = 0; // step alerts can be frequent: keep them from pushing the other alerts off the page
  const log = [...found.slice().reverse(), ...(prevA?.log || [])].filter((x) => now - Date.parse(x.t) < 7 * 864e5)
    .filter((x) => (x.type === 'step' ? nStep++ < ALERT_STEP_LOG_KEEP : nOther++ < ALERT_LOG_KEEP));
  if (found.length) OUTBOX.push({ id: m.id, name: m.name, last, changePct: out.price.changePct, dec, items: found });
  return { v: ALERTS_VERSION, state: st, log, telegram: !!(TG_TOKEN && TG_CHAT), muted: TG_OFF.has(String(m.id).toUpperCase()) || undefined };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function alertMessages(base) {
  const want = (a) => !TG_OFF.has(a.id.toUpperCase()) && (!ALERT_MARKETS.length || ALERT_MARKETS.includes(a.id.toUpperCase()));
  const boxes = OUTBOX.filter(want).map((b) => ({ ...b, items: b.items.filter((x) => ALERT_TYPES.includes(x.type) && x.tg !== false) })).filter((b) => b.items.length);
  // a release shared by several markets (Fed day) becomes one line
  const events = new Map();
  for (const b of boxes) for (const x of b.items.filter((x) => x.type === 'event')) {
    const e = events.get(x.event) || { name: x.eventName, when: x.eventWhen, ids: [] };
    e.ids.push(b.id); events.set(x.event, e);
  }
  const parts = [];
  for (const b of boxes) {
    const items = b.items.filter((x) => x.type !== 'event');
    if (!items.length) continue;
    const icon = { move: '📈', level: '🧱', flip: '🔄', analyst: '🧠', step: '', news: '📰', weather: '🌡' };
    const chg = b.changePct != null ? ` (${b.changePct > 0 ? '+' : ''}${b.changePct.toFixed(2)}%)` : '';
    parts.push(`<b>${esc(b.name)}</b> ${Number(b.last).toFixed(b.dec)}${chg}\n` + items.map((x) => `${icon[x.type] ?? '•'} ${x.type === 'news' ? '<b>Important news:</b> ' : ''}${esc(x.text)}${x.link ? ` <a href="${esc(x.link)}">Read</a>` : ''}`.trim()).join('\n') + (base ? `\n<a href="${esc(base)}#${encodeURIComponent(b.id)}/1d">Open ${esc(b.id)}</a>` : ''));
  }
  for (const e of events.values()) parts.push(`🗓 <b>${esc(e.name)}</b> ${esc(e.when)}\nMarkets: ${esc(e.ids.join(', '))}`);
  if (!parts.length) return [];
  const msgs = [];
  let cur = '';
  for (const p of parts) { if (cur && (cur + '\n\n' + p).length > 3800) { msgs.push(cur); cur = p; } else cur = cur ? cur + '\n\n' + p : p; }
  if (cur) msgs.push(cur);
  return msgs;
}
function quietNow(now) {
  if (!ALERT_QUIET) return false;
  const h = Number(tzTime(now, { minute: undefined })), a = Number(ALERT_QUIET[1]), b = Number(ALERT_QUIET[2]);
  return a > b ? h >= a || h < b : h >= a && h < b;
}
// Sends each text as one Telegram message; returns how many went out.
async function tgSend(msgs, quiet) {
  let sent = 0;
  for (const text of msgs) {
    try {
      const res = await fetch(`${TG_API}/bot${TG_TOKEN}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: TG_CHAT, text, parse_mode: 'HTML', disable_web_page_preview: true, disable_notification: quiet }), signal: AbortSignal.timeout(15000) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || j.ok === false) throw new Error(`HTTP ${res.status} ${j.description || ''}`.trim());
      sent++;
    } catch (e) { console.log(`::warning title=Telegram::message not sent - ${String(e.message).replace(TG_TOKEN, '***').slice(0, 200)}`); }
  }
  return sent;
}
async function sendAlerts(base, now) {
  const total = OUTBOX.reduce((n, b) => n + b.items.filter((x) => x.tg !== false).length, 0);
  const copied = OUTBOX.reduce((n, b) => n + b.items.filter((x) => x.tg === false).length, 0);
  if (copied) console.log(`Alerts: ${copied} news alert(s) from the news watcher added to the page (already sent by the watcher)`);
  if (!total) return;
  const msgs = alertMessages(base);
  if (!TG_TOKEN || !TG_CHAT) { console.log(`::notice title=Alerts::${total} new alert(s), shown on the site only (Telegram not set up: add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID)`); return; }
  if (!msgs.length) { console.log(`::notice title=Alerts::${total} new alert(s), none selected for Telegram (switched off on the page, ALERT_TYPES or ALERT_MARKETS)`); return; }
  const quiet = quietNow(now);
  const sent = await tgSend(msgs, quiet);
  console.log(`::notice title=Alerts::${total} new alert(s); ${sent} of ${msgs.length} Telegram message(s) sent${quiet ? ' silently (quiet hours)' : ''}`);
}

// ---------- weather outlook for natural gas (free Open-Meteo forecast, see scripts/weather.mjs) ----------
// Read about hourly; the snapshots of the last two days travel in m/NATGAS.json (weather.hist) so each build can compare
// today's outlook with the one from about a day ago. A failed read keeps the older snapshots.
async function weatherFor(prev, now) {
  let hist = Array.isArray(prev?.weather?.hist) ? prev.weather.hist : [];
  const status = [];
  if (!hist.length || now - hist.at(-1).t > (WX.ENS_EVERY_MIN - 1) * 60e3) {
    const p = nyParts(new Date(now)), today = `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
    try {
      // the ECMWF and GFS ensembles (Dec 2026); a single-run forecast only if they cannot be read
      hist = WX.addSnapshot(hist, WX.ensSnapshot(await get(WX.ensUrl(), { type: 'json', timeout: 30000 }), today, now));
      status.push({ name: 'Weather outlook (ECMWF + GFS ensembles, Open-Meteo)', ok: true });
    } catch (e) {
      status.push({ name: 'Weather outlook (ECMWF + GFS ensembles, Open-Meteo)', ok: false, error: String(e.message || e).slice(0, 160) });
      console.log(`::warning title=Weather outlook::ensembles: ${String(e.message || e).slice(0, 160)}`);
      try {
        hist = WX.addSnapshot(hist, { t: now, days: WX.hddByDate(await get(WX.url(), { type: 'json', timeout: 20000 }), today) });
        status.push({ name: 'Weather outlook (Open-Meteo single run, fallback)', ok: true });
      } catch (e2) {
        status.push({ name: 'Weather outlook (Open-Meteo single run, fallback)', ok: false, error: String(e2.message || e2).slice(0, 160) });
      }
    }
  } else status.push({ name: `Weather outlook (Open-Meteo, reused, refreshes every ~${WX.ENS_EVERY_MIN} min)`, ok: true });
  const s = WX.signal(hist, now);
  console.log(`weather::${s.ready ? `change ${s.delta} HDD over ${s.days} days vs ${s.hours} h ago, reading ${s.value.toFixed(2)}` : s.detail}`);
  // weather alerts: state travels with the snapshots; alertsFor turns the found ones into alerts
  const al = WX.alertCheck(hist, now, prev?.weather?.al || {}, { hdd: ALERT_WX_HDD });
  for (const a of al.alerts) console.log(`weather alert::${a.text}`);
  const cur = hist.at(-1), nm = cur?.src === 'ens' ? WX.vsNormal(cur.days) : null;
  return {
    signal: { ready: s.ready, value: s.value, detail: s.detail },
    alerts: al.alerts,
    out: { at: cur?.t ? new Date(cur.t).toISOString() : null, src: cur?.src || 'det', ready: s.ready, delta: s.delta ?? null, days: s.days ?? null, hours: s.hours ?? null, total: s.total ?? null, normal: nm, pCold: cur?.p ?? null, next: cur?.days || null, al: al.state, hist },
    status
  };
}

// ---------- NATGAS (CNBC quote + self-maintained history) ----------
const NATGAS = { id: 'NATGAS', name: 'Natural gas (Henry Hub)', symbol: 'NG front month', category: 'energy', provider: 'cnbc', tv: 'OANDA:NATGASUSD', instrument: 'Henry Hub natural gas, NYMEX front-month futures (NG=F)' };
async function buildNatgas(base, now) {
  const prev = (await loadPrev(base, 'm/NATGAS.json', now)) || (await loadPrev(base, 'latest.json', now));
  const log = await carryForward('NATGAS', prev, now);
  const px = await loadPrices(prev, now);
  const news = await loadNews(prev, now, GAS_PROFILE);
  await aiScoreNews(NATGAS, news, prev?.news, now);
  const tf = mtfFor(NATGAS, px, prev, log, now);
  const bt = backtest(px, { category: 'energy' }), L = learnRanges(NATGAS, bt, log, prev, now);
  const wx = await weatherFor(prev, now);
  const N = learnLean(NATGAS, bt, log, prev, now, { mtf: tf.signal, weather: wx.signal });
  const fc = buildForecast(px, news, now, { calendar: 'ng', category: 'energy', hol: holKind(NATGAS), mtf: tf.signal, weather: wx.signal, z: L?.z, lean: N?.b });
  const out = packOutput(NATGAS, px, news, fc, now, marketStatus(new Date(now)));
  out.mtf = tf.out; out.learn = L?.out; out.lean = N?.out; out.weather = wx.out; out.sources.push(...wx.status);
  out._wxAlerts = wx.alerts; // read by alertsFor, not saved
  await trackRecord(NATGAS, px, fc, out, prev, log, now, { calendar: 'ng', category: 'energy', hol: holKind(NATGAS), bt, learn: L });
  await attachEvents(NATGAS, out, prev, now);
  out.ai = await aiFor(NATGAS, out, prev?.ai, now);
  out.alerts = alertsFor(NATGAS, out, prev, now);
  delete out._wxAlerts;
  await save('m/NATGAS.json', out);
  await save('latest.json', out); // kept for older links
  return out;
}
// Other futures on the same free route: CNBC live quote + bootstrapped daily history (data/<seed>)
async function buildCnbcFutures(m, base, now, plan) {
  const prev = await loadPrev(base, `m/${m.id}.json`, now);
  const log = await carryForward(m.id, prev, now);
  const px = await loadPrices(prev, now, { yahoo: m.yahoo, cnbc: m.cnbc, seed: m.seed });
  const prof = profileFor(m);
  prof.maxReads = Math.min(prof.maxReads, plan.readsLeft);
  const news = await loadNews(prev, now, prof);
  plan.readsLeft = Math.max(0, plan.readsLeft - (news.reused ? 0 : prof.maxReads));
  await aiScoreNews(m, news, prev?.news, now);
  const tf = mtfFor(m, px, prev, log, now);
  const bt = backtest(px, { category: m.category }), L = learnRanges(m, bt, log, prev, now), N = learnLean(m, bt, log, prev, now, { mtf: tf.signal });
  const fc = buildForecast(px, news, now, { calendar: 'ng', category: m.category, hol: holKind(m), mtf: tf.signal, z: L?.z, lean: N?.b });
  const out = packOutput(m, px, news, fc, now, marketStatus(new Date(now)));
  out.mtf = tf.out; out.learn = L?.out; out.lean = N?.out;
  await trackRecord(m, px, fc, out, prev, log, now, { calendar: 'ng', category: m.category, hol: holKind(m), bt, learn: L });
  await attachEvents(m, out, prev, now);
  out.ai = await aiFor(m, out, prev?.ai, now);
  out.alerts = alertsFor(m, out, prev, now);
  await save(`m/${m.id}.json`, out);
  return out;
}

// ---------- Twelve Data markets ----------
const TD_KEY = process.env.TWELVE_DATA_KEY || '';
const TD_DAILY_BUDGET = 760, TD_PER_RUN = 4; // free plan: 800 credits/day, 8/minute (builds can start <1 min apart, so 4 per build)
let tdCredits = TD_PER_RUN;
async function td(path, params) {
  if (tdCredits <= 0) throw new Error('per-minute API budget used; next refresh');
  tdCredits--;
  const u = new URL('https://api.twelvedata.com' + path);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') u.searchParams.set(k, v);
  u.searchParams.set('apikey', TD_KEY);
  const j = await get(u.toString(), { type: 'json', timeout: 15000, retries: 0 });
  if (j?.status === 'error' || (j?.code && j?.message)) throw new Error(`Twelve Data ${j.code || ''}: ${j.message}`);
  return j;
}
const tdArgs = (m) => ({ symbol: m.symbol, exchange: ['equity', 'etf'].includes(m.category) ? m.exchange : '' });
// Friday quotes run until 23:00 UTC so the US close (21:00 UTC in winter) and the currency close (22:00 UTC) are both captured
const weekendClosed = (now) => { const d = new Date(now), w = d.getUTCDay(), h = d.getUTCHours(); return w === 6 || (w === 0 && h < 21) || (w === 5 && h >= 23); };
const num = (v) => { const x = parseFloat(v); return isFinite(x) && x > 0 ? x : null; };

async function buildTwelveData(m, prev, now, plan) {
  const log = await carryForward(m.id, prev, now);
  const status = [];
  const byDate = new Map((prev?.price?.daily || []).map((r) => [r.date, { t: Date.parse(r.date + 'T22:00:00Z'), o: r.o, h: r.h, l: r.l, c: r.c }]));
  let last = prev?.price?.last ?? null, prevClose = prev?.price?.prevClose ?? null, lastTime = prev?.price?.asOf ? Date.parse(prev.price.asOf) : now;
  let market = prev?.market || 'closed', historyDate = prev?.meta?.historyDate || '', quotedAt = prev?.price?.quotedAt ? Date.parse(prev.price.quotedAt) : 0;
  let intraday = (prev?.price?.intraday || []).filter(([t]) => now - t < INTRADAY_KEEP_MS).map(([t, c, h, l]) => ({ t, c, h, l }));
  let c15 = readC15(prev);
  const todayUTC = new Date(now).toISOString().slice(0, 10);
  if (!TD_KEY) status.push({ name: 'Twelve Data', ok: false, error: 'API key missing: add the TWELVE_DATA_KEY repository secret' });
  else {
    if ((historyDate !== todayUTC || byDate.size < 30) && tdCredits > 0) {
      try {
        const j = await td('/time_series', { ...tdArgs(m), interval: '1day', outputsize: 260 });
        for (const v of j.values || []) byDate.set(v.datetime.slice(0, 10), { t: Date.parse(v.datetime.slice(0, 10) + 'T22:00:00Z'), o: num(v.open), h: num(v.high), l: num(v.low), c: num(v.close) });
        historyDate = todayUTC; status.push({ name: 'Twelve Data daily history', ok: true });
        if (last == null && j.values?.length) { last = num(j.values[0].close); lastTime = Date.parse(j.values[0].datetime); }
      } catch (e) { status.push({ name: 'Twelve Data daily history', ok: false, error: e.message }); }
    }
    const due = now - quotedAt >= (plan.intervalMin - 0.5) * 60e3 && !(m.category !== 'crypto' && weekendClosed(now) && last != null && now - quotedAt < 12 * 36e5);
    if (due && tdCredits <= 0) status.push({ name: 'Twelve Data quote (queued for the next refresh: per-minute API limit)', ok: true });
    else if (due) {
      try {
        const q = await td('/quote', tdArgs(m));
        last = num(q.close); prevClose = num(q.previous_close) ?? prevClose; lastTime = (q.last_quote_at || q.timestamp) * 1000 || now; quotedAt = now;
        market = q.is_market_open ? 'open' : 'closed';
        const day = String(q.datetime || todayUTC).slice(0, 10);
        const bar = byDate.get(day) || { t: Date.parse(day + 'T22:00:00Z'), o: num(q.open) ?? last };
        bar.c = last; bar.h = Math.max(bar.h ?? last, num(q.high) ?? last, last); bar.l = Math.min(bar.l ?? last, num(q.low) ?? last, last);
        byDate.set(day, bar);
        if (market === 'open') intraday.push({ t: now, c: last, h: num(q.high), l: num(q.low) });
        status.push({ name: 'Twelve Data live quote', ok: true });
      } catch (e) { status.push({ name: 'Twelve Data live quote', ok: false, error: e.message }); }
    } else status.push({ name: `Twelve Data quote (refreshes every ${plan.intervalMin} min to stay on the free plan)`, ok: true });
    // 15-minute candles for the timeframe reading: about every 15 minutes while the market trades, once more after the
    // close, and once a day a long run (5,000 bars, the same single credit) on which the patterns are scored. Quotes
    // come first: a candle request is made only when a credit is left for every market still to be quoted in this build.
    const calls = plan.candleCalls || 0, span = US_CASH.includes(m.category) ? 390 : 1440; // minutes a day the market trades
    const every = calls >= 1 ? Math.max(15, Math.ceil(span / calls / 5) * 5) : 0;           // 0 = no allowance left for candles
    const wantLong = !!every && c15?.deep !== todayUTC && c15?.tried !== todayUTC && (!weekendClosed(now) || !c15?.rows?.length);
    const wait = every * 2 ** Math.min(c15?.fails || 0, 4); // after failures the pause doubles, up to 16 times
    const dueC = !!every && (wantLong || (now - (c15?.tryAt || 0) >= (wait - 0.5) * 60e3 && (market === 'open' || c15?.open || !c15?.rows?.length)));
    if (dueC && tdCredits - 1 >= (plan.left || 0)) {
      try {
        const j = await td('/time_series', { ...tdArgs(m), interval: '15min', outputsize: wantLong ? 5000 : MTF_KEEP, timezone: 'UTC' });
        const intradayTimes = /\d[ T]\d\d:\d\d/.test(String(j.values?.[0]?.datetime || '')); // "2026-11-12 14:30:00", in UTC as asked
        const rows = (intradayTimes ? j.values : []).map((v) => cleanBar({ t: Date.parse(String(v.datetime).replace(' ', 'T') + 'Z'), o: num(v.open), h: num(v.high), l: num(v.low), c: num(v.close) }))
          .filter((r) => isFinite(r.t) && r.c > 0).sort((a, b) => a.t - b.t);
        if (rows.length < 20) throw new Error('the answer holds no 15-minute candles');
        c15 = { at: now, tryAt: now, fails: 0, deep: wantLong ? todayUTC : c15?.deep, tried: c15?.tried, open: market === 'open', rows: rows.slice(-MTF_KEEP), long: wantLong ? rows : null };
        status.push({ name: `Twelve Data 15-minute candles${wantLong ? ` (${rows.length} bars for the pattern scores)` : ''}`, ok: true });
      } catch (e) {
        // the long run is tried once a day and its failure does not slow the normal requests down; those pause longer after each failure
        c15 = { ...(c15 || { at: 0, deep: undefined, open: false, rows: [] }), tryAt: now, fails: wantLong ? c15?.fails || 0 : (c15?.fails || 0) + 1, tried: wantLong ? todayUTC : c15?.tried };
        status.push({ name: 'Twelve Data 15-minute candles (the timeframes use the site\'s own price samples meanwhile)', ok: false, error: e.message });
      }
    }
  }
  const daily = [...byDate.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([, r]) => r).filter((r) => r.c != null).slice(-260);
  if (!daily.length || last == null) return { error: status.find((x) => !x.ok)?.error || 'no price data yet', status };
  if (prevClose == null && daily.length > 1) prevClose = daily.at(-2).c;
  const px = { daily, intraday, last, prevClose, lastTime, source: 'Twelve Data', stale: !TD_KEY, status, c15 };
  const prof = profileFor(m);
  prof.maxReads = Math.min(prof.maxReads, plan.readsLeft);
  const news = await loadNews(prev, now, prof);
  plan.readsLeft = Math.max(0, plan.readsLeft - (news.reused ? 0 : prof.maxReads));
  await aiScoreNews(m, news, prev?.news, now);
  const tf = mtfFor(m, px, prev, log, now, { formingDay: market === 'open' }); // after the close today's daily bar is complete and its patterns count
  const bt = backtest(px, { category: m.category }), L = learnRanges(m, bt, log, prev, now), N = learnLean(m, bt, log, prev, now, { mtf: tf.signal });
  const fc = buildForecast(px, news, now, { category: m.category, hol: holKind(m), calendar: m.category === 'crypto' ? 'daily' : 'weekday', today: daily.at(-1) ? new Date(daily.at(-1).t).toISOString().slice(0, 10) : todayUTC, mtf: tf.signal, z: L?.z, lean: N?.b });
  const out = packOutput({ ...m, provider: 'twelvedata' }, px, news, fc, now, market, { meta: { historyDate }, price: { quotedAt: quotedAt ? new Date(quotedAt).toISOString() : null, c15: c15 ? packC15(c15, last >= 20 ? 3 : 6) : undefined } });
  out.mtf = tf.out; out.learn = L?.out; out.lean = N?.out;
  await trackRecord(m, px, fc, out, prev, log, now, { calendar: m.category === 'crypto' ? 'daily' : 'weekday', category: m.category, hol: holKind(m), bt, learn: L });
  await attachEvents(m, out, prev, now);
  return { out };
}

// low/high of the last 20 daily bars: the yardstick the page draws each market's likely range on
function range20(daily) {
  const rows = (daily || []).slice(-20).filter((r) => r && r.c > 0);
  if (rows.length < 5) return undefined;
  const lo = Math.min(...rows.map((r) => (r.l > 0 ? r.l : r.c))), hi = Math.max(...rows.map((r) => (r.h > 0 ? r.h : r.c)));
  return hi > lo ? [lo, hi] : undefined;
}
// today's price line for the market switcher's sparkline: the last session's closes (it ends at the first gap over 2 h,
// or 24 h back), thinned to at most 48 points, rounded one place finer than the price. b: previous close, the line's baseline.
function sparkOf(out) {
  const rows = (out.price.intraday || []).map((r) => (Array.isArray(r) ? [r[0], r[1]] : [r.t, r.c])).filter(([t, c]) => t > 0 && c > 0);
  if (rows.length < 2) return undefined;
  const lastT = rows.at(-1)[0];
  let i = rows.length - 1;
  while (i > 0 && rows[i][0] - rows[i - 1][0] < 2 * 36e5 && lastT - rows[i - 1][0] <= 864e5) i--;
  const sess = rows.slice(i);
  if (sess.length < 3) return undefined;
  const n = 48, t0 = sess[0][0], span = Math.max(1, lastT - t0), out2 = [];
  for (const [t, c] of sess) { const k = Math.min(n - 1, Math.floor(((t - t0) / span) * (n - 1))); if (out2.length && out2.at(-1)[0] === k) out2[out2.length - 1] = [k, c]; else out2.push([k, c]); }
  const d = Math.min(6, (out.meta.decimals ?? 3) + 1);
  return { v: out2.map(([, c]) => round(c, d)), b: out.price.prevClose ? round(out.price.prevClose, d) : undefined };
}
function summary(out, m, error) {
  if (!out) return { id: m.id, name: m.name, symbol: m.symbol, category: m.category, exchange: m.exchange || '', tv: m.tv || undefined, error };
  const h = out.forecast.horizons;
  return { id: m.id, name: m.name, symbol: m.symbol, category: m.category, exchange: m.exchange || '', tv: m.tv || undefined, last: out.price.last, changePct: out.price.changePct, decimals: out.meta.decimals,
    market: out.market, ai: out.ai?.status === 'ok' ? { stance: out.ai.stance, headline: out.ai.headline } : null, bias: out.forecast.bias, score: out.forecast.score, h: Object.fromEntries(Object.entries(h).map(([k, v]) => [k, { center: v.center, changePct: v.changePct, pUp: v.pUp, lo68: v.lo68, hi68: v.hi68, events: v.events && v.events.length ? v.events : undefined }])),
    tf: out.mtf?.verdict ? { id: out.mtf.verdict.id, dir: out.mtf.verdict.dir, title: out.mtf.verdict.title, l: MTF.TF_ORDER.map((k) => (out.mtf.tfs[k]?.ready ? out.mtf.tfs[k].label[0] : '-')).join('') } : undefined,
    r20: range20(out.price.daily), rsi: out.forecast.rsi, next: out.events && out.events[0] ? { id: out.events[0].id, name: out.events[0].name, date: out.events[0].date, at: out.events[0].at, allDay: out.events[0].allDay || undefined } : null, asOf: out.price.asOf, tgOff: TG_OFF.has(String(m.id).toUpperCase()) || undefined,
    sp: sparkOf(out), // today's line for the switcher's sparkline
    alT: out.alerts && out.alerts.log && out.alerts.log.length ? out.alerts.log.map((x) => Math.round(Date.parse(x.t) / 1000)).filter(Number.isFinite) : undefined, // alert times (unix s) for the page's unread badge
    error };
}

// The Actions log of a public repo is public: while the site is locked it only says which markets built.
const okDetail = (out) => (LOCK_KEY ? '' : ` last=${out.price.last} bias=${out.forecast.bias}`);

// ---------- News watcher (every minute; .github/workflows/newswatch.yml runs `node scripts/update.mjs --watch 5`) ----------
// The 5-minute build cannot go faster (a 1-minute deploy cadence froze GitHub Pages on 12 Nov 2026), so a separate job
// checks the news every minute and sends market-moving headlines to Telegram at once. It does not publish the site.
// Its memory (.newswatch/state.json) is saved to the Actions cache every 5 minutes; the 5-minute build restores the
// newest copy, reuses the watcher's AI judgments (each headline is judged once) and copies the watcher's alerts into
// "Recent alerts" without sending them again. Google News is asked gently: each market's main search every minute,
// its other searches every 3 minutes, within a budget of searches a minute that shrinks when Google pushes back. Logs never show headlines
// (the repository is public).
const NEWSWATCH_FILE = process.env.NEWSWATCH_FILE || join(ROOT, '.newswatch', 'state.json');
const WATCH_V = 1;
const WATCH_FRESH_MIN = 15;        // the build leaves news alerts to the watcher while the watcher's memory is this recent
const WATCH_STALE_MIN = 30;        // older memory: the first round only records what is there (no burst of old news)
const WATCH_MAX_AI = 40;           // headlines per AI request (all markets together)
const WATCH_G_RATE = 3, WATCH_G_MAX = 6; // Google News searches a minute: start, ceiling (2 Dec: ~6 a minute was blocked within minutes)
let WATCH = {};
// the build leaves news alerts to the watcher only while it runs with its own AI key (Google)
const watchFresh = (now) => !!(WATCH.inCharge && WATCH.updatedAt && now - Date.parse(WATCH.updatedAt) < WATCH_FRESH_MIN * 60e3);
async function loadWatch() {
  try { const j = JSON.parse(await readFile(NEWSWATCH_FILE, 'utf8')); if (j && j.v === WATCH_V) return j; } catch { /* none yet */ }
  return null;
}
async function saveWatch(S) { await mkdir(dirname(NEWSWATCH_FILE), { recursive: true }); await writeFile(NEWSWATCH_FILE, JSON.stringify(S)); }
const googleNewsUrl = (q) => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;

async function watchRound(S, markets, now, base) {
  const minute = Math.floor(now / 60e3);
  const googleOk = !(S.pause.google > now);
  const feeds = new Map();
  const feed = (url) => { if (!feeds.has(url)) feeds.set(url, get(url, { timeout: 12000, retries: 0 }).then(parseRss)); return feeds.get(url); };
  // Google News searches share a budget per minute (S.gRate, adapts: halves after Google pushes back, grows again
  // after 30 calm minutes). The most overdue searches go first: a market's main search is due every minute, the
  // others every 3 minutes. Publisher feeds (EIA, Rigzone, ...) are read every minute.
  let searches = 0, failed = 0, limited = '';
  S.qAt = S.qAt || {};
  S.gRate = clamp(S.gRate || WATCH_G_RATE, 1, WATCH_G_MAX);
  if (!S.gCalmSince) S.gCalmSince = now;
  if (now - S.gCalmSince > 30 * 60e3 && S.gRate < WATCH_G_MAX) { S.gRate++; S.gCalmSince = now; }
  const picked = new Set();
  if (googleOk) {
    const all = [];
    markets.forEach(({ m, prof }) => prof.queries.forEach((q, i) => { const k = `${m.id}|${i}`; all.push({ k, over: now - (S.qAt[k] || 0) - (i ? 180e3 : 60e3) }); }));
    all.sort((a, b) => b.over - a.over).slice(0, S.gRate).forEach((x) => picked.add(x.k));
  }
  const found = await pool(markets, 3, async ({ m, prof }) => {
    const all = [];
    for (const [i, q] of prof.queries.entries()) {
      const k = `${m.id}|${i}`;
      if (!picked.has(k) || limited) continue;
      try { all.push(...parseRss(await get(googleNewsUrl(q), { timeout: 12000, retries: 0 }))); searches++; S.qAt[k] = now; }
      catch (e) { failed++; const st = String(e.message).match(/HTTP (\d+)/)?.[1]; if (['429', '503', '403'].includes(st)) limited = st; }
    }
    for (const f of prof.directFeeds) {
      try { all.push(...(await feed(f.url)).map((x) => ({ ...x, source: x.source || f.source, sourceUrl: f.url, direct: true }))); }
      catch { failed++; }
    }
    return cleanItems(all, prof, now);
  });
  if (limited) {
    S.pause.google = now + 5 * 60e3; S.gRate = Math.max(1, Math.floor(S.gRate / 2)); S.gCalmSince = now + 5 * 60e3;
    console.log(`::warning title=News watcher::Google News answered HTTP ${limited}: searches pause for 5 minutes, then ${S.gRate} a minute`);
  }

  // new headlines: remember them; the first round after a gap only records
  const seed = !S.seeded;
  let fresh = 0;
  found.forEach((items, k) => {
    const { m } = markets[k];
    for (const it of items) {
      const id = `${m.id}|${it._key}`;
      if (S.seen[id]) continue;
      S.seen[id] = now;
      if (seed || S.screened[id] || now - Date.parse(it.publishedAt) > 24 * 36e5) continue;
      S.pending[id] = { title: it.title, source: it.source, link: it.link, publishedAt: it.publishedAt };
      fresh++;
    }
  });
  S.seeded = true;

  // one AI request for every waiting headline (newest first)
  const byId = new Map(markets.map((x) => [x.m.id, x]));
  const ids = Object.keys(S.pending).sort((a, b) => Date.parse(S.pending[b].publishedAt) - Date.parse(S.pending[a].publishedAt)).slice(0, WATCH_MAX_AI);
  let judged = 0, model = '', aiErr = '';
  const results = [];
  if (ids.length) {
    const groups = new Map();
    for (const id of ids) {
      const mid = id.slice(0, id.indexOf('|'));
      if (!byId.has(mid)) { delete S.pending[id]; continue; }
      if (!groups.has(mid)) groups.set(mid, { m: byId.get(mid).m, items: [] });
      groups.get(mid).items.push({ ...S.pending[id], _id: id, _mid: mid });
    }
    // Groq is only a fallback here (its free allowance is for the analyst notes): at most one Groq request per 5 minutes
    const r = await screenHeadlines([...groups.values()], now, { paused: (k) => S.pause[k] > now || (k.startsWith('groq/') && S.pause.groq > now), onLimit: (k, ms) => { S.pause[k] = now + ms; } });
    if (r.model && r.model.startsWith('groq/')) S.pause.groq = now + 5 * 60e3;
    for (const [it, rec] of r.results) { S.screened[it._id] = { ...rec, t: now }; delete S.pending[it._id]; results.push([it, rec]); }
    judged = r.results.size; model = r.model || ''; aiErr = judged ? '' : r.errors.join(' | ').slice(0, 300);
    if (judged) S.ai = { model, at: new Date(now).toISOString(), usage: r.usage };
  }

  // important news -> Telegram, grouped by market
  const sendNow = new Map();
  let nAlerts = 0;
  if (ALERT_TYPES.includes('news')) {
    const perMarket = {};
    for (const [it, a] of results.sort((x, y) => Date.parse(x[0].publishedAt) - Date.parse(y[0].publishedAt))) {
      if (!a.big || a.rel === false) continue;
      const age = now - Date.parse(it.publishedAt);
      if (!(age >= -36e5 && age <= ALERT_NEWS_MAX_AGE_H * 36e5)) continue;
      const mid = it._mid, key = `news:${titleKey(it.title).slice(0, 80)}`;
      if (S.sent.some((x) => x.id === mid && x.key === key) || (perMarket[mid] || 0) >= ALERT_NEWS_PER_RUN) continue;
      S.newsT[mid] = (S.newsT[mid] || []).filter((x) => now - Date.parse(x.t) < 12 * 36e5);
      const w = newsWords(it.title);
      if (S.newsT[mid].some((x) => newsSimilar(w, newsWords(x.title)))) continue;
      const x = { t: new Date(now).toISOString(), id: mid, key, title: it.title, text: newsAlertText(it, a, now), link: /^https?:\/\//.test(it.link || '') ? it.link : undefined, lean: Math.sign(a.s) };
      S.sent.push(x); S.newsT[mid].push({ t: x.t, title: it.title });
      perMarket[mid] = (perMarket[mid] || 0) + 1; nAlerts++;
      if (!TG_OFF.has(mid.toUpperCase()) && (!ALERT_MARKETS.length || ALERT_MARKETS.includes(mid.toUpperCase()))) { if (!sendNow.has(mid)) sendNow.set(mid, []); sendNow.get(mid).push(x); }
    }
  }
  const muted = nAlerts - [...sendNow.values()].reduce((n, xs) => n + xs.length, 0);
  let tgNote = muted ? `, ${muted} for muted markets (page only)` : '';
  if (sendNow.size) {
    const parts = [...sendNow].map(([mid, xs]) => `<b>${esc(byId.get(mid).m.name)}</b>\n` + xs.map((x) => `📰 <b>Important news:</b> ${esc(x.text)}${x.link ? ` <a href="${esc(x.link)}">Read</a>` : ''}`).join('\n') + (base ? `\n<a href="${esc(base)}#${encodeURIComponent(mid)}/1d">Open ${esc(mid)}</a>` : ''));
    if (TG_TOKEN && TG_CHAT) { const quiet = quietNow(now); const n = await tgSend([parts.join('\n\n')], quiet); tgNote += n ? `, sent to Telegram${quiet ? ' silently (quiet hours)' : ''}` : ', Telegram failed'; }
    else tgNote += ', Telegram not set up';
  }

  // forget old memory
  for (const [k, t] of Object.entries(S.seen)) if (now - t > 8 * 864e5) delete S.seen[k];
  for (const [k, x] of Object.entries(S.screened)) if (now - x.t > 8 * 864e5) delete S.screened[k];
  for (const [k, x] of Object.entries(S.pending)) if (now - Date.parse(x.publishedAt) > 24 * 36e5) delete S.pending[k];
  for (const [k, t] of Object.entries(S.pause)) if (t <= now) delete S.pause[k];
  S.sent = S.sent.filter((x) => now - Date.parse(x.t) < 7 * 864e5);
  S.updatedAt = new Date(now).toISOString();
  const waiting = Object.keys(S.pending).length;
  console.log(`${tzTime(now)} ${seed ? 'first look (recorded only), ' : ''}${searches} searches${googleOk ? ` (budget ${S.gRate})` : ' (Google paused)'}${failed ? `, ${failed} failed` : ''}; ${fresh} new headline(s); ${judged ? `${judged} judged by ${model}` : ids.length ? 'AI unavailable' : 'nothing to judge'}${waiting ? `, ${waiting} waiting` : ''}; ${nAlerts} important${tgNote}`);
  if (aiErr) console.log(`::warning title=News watcher AI::headlines wait for the next minute - ${aiErr}`);
}

// One-off live test (newswatch-test.yml): judges the newest natural gas headlines with the real AI and sends one
// Telegram message marked TEST with the verdicts and a sample alert. Touches no watcher memory.
async function watchTest() {
  const now = Date.now(), base = siteUrl();
  const all = [];
  let gErr = '';
  try { all.push(...parseRss(await get(googleNewsUrl(GAS_PROFILE.queries[0]), { timeout: 12000, retries: 0 }))); } catch (e) { gErr = String(e.message).slice(0, 80); }
  for (const f of GAS_PROFILE.directFeeds) { try { all.push(...parseRss(await get(f.url, { timeout: 12000, retries: 0 })).map((x) => ({ ...x, source: x.source || f.source, sourceUrl: f.url, direct: true }))); } catch { /* skip */ } }
  const items = cleanItems(all, GAS_PROFILE, now).slice(0, 5);
  console.log(`Test: ${items.length} natural gas headlines${gErr ? ` (Google News: ${gErr})` : ''}`);
  if (!items.length) throw new Error('no headlines found');
  const r = await screenHeadlines([{ m: NATGAS, items }], now);
  console.log(`Test: ${r.results.size} judged by ${r.model || 'nothing'}${r.errors.length ? ` - ${r.errors.join(' | ')}` : ''}${r.usage ? ` (${r.usage.input} in / ${r.usage.output} out tokens)` : ''}`);
  const ago = (it) => { const mn = Math.max(0, Math.round((now - Date.parse(it.publishedAt)) / 60e3)); return mn < 60 ? `${mn} min ago` : mn < 2880 ? `${Math.round(mn / 60)} h ago` : `${Math.round(mn / 1440)} d ago`; };
  const lines = items.map((it) => { const a = r.results.get(it); return a ? `${a.big ? '🔴 important' : '⚪ routine'}${a.rel === false ? ' (not about gas)' : ''} · ${a.s > 0 ? '+' : ''}${a.s} · ${esc(it.title)} (${esc(it.source)}, ${ago(it)})${a.why ? ` - <i>${esc(a.why)}</i>` : ''}` : `❔ not judged · ${esc(it.title)}`; });
  const top = items.find((it) => r.results.get(it)?.big) || items[0], ta = r.results.get(top) || { s: 0, why: '' };
  const msg = `🧪 <b>TEST of the 1-minute news watcher</b> (not a real alert)\nAI: ${esc((r.model || 'none').replace(/^(groq|gemini)\//, ''))}\n\nNewest natural gas headlines and how the AI judged them:\n${lines.join('\n')}\n\nA real alert looks like this:\n<b>${esc(NATGAS.name)}</b>\n📰 <b>Important news:</b> ${esc(newsAlertText(top, ta, now))}${/^https?:\/\//.test(top.link || '') ? ` <a href="${esc(top.link)}">Read</a>` : ''}${base ? `\n<a href="${esc(base)}#NATGAS/1d">Open NATGAS</a>` : ''}`;
  if (!TG_TOKEN || !TG_CHAT) throw new Error('Telegram secrets missing');
  const n = await tgSend([msg], false);
  console.log(n ? '::notice title=Test::Telegram test message sent' : '::error title=Test::Telegram message not sent');
}

async function watchMain(minutes) {
  const t0 = Date.now();
  const end = t0 + minutes * 60e3 - 15e3;
  const base = siteUrl();
  let watch = { markets: [] };
  try { watch = JSON.parse(await readFile(join(ROOT, 'watchlist.json'), 'utf8')); } catch { /* default */ }
  for (const id of watch.telegramOff || []) TG_OFF.add(String(id).toUpperCase());
  const markets = [{ m: NATGAS, prof: GAS_PROFILE }, ...(watch.markets || []).map((m) => ({ m, prof: profileFor(m) }))];
  if (!GEMINI_KEY) {
    // nothing to do without the Google key: idle (no searches) so the chain stays alive; the 5-minute build keeps the news alerts
    console.log('::notice title=News watcher::waiting for the GEMINI_API_KEY secret (free key from aistudio.google.com); until then the 5-minute build sends the news alerts');
    await sleep(Math.max(0, end - Date.now()));
    return;
  }
  let S = await loadWatch();
  S = { v: WATCH_V, seen: {}, screened: {}, pending: {}, sent: [], newsT: {}, pause: {}, ...(S || {}) };
  if (!S.updatedAt || t0 - Date.parse(S.updatedAt) > WATCH_STALE_MIN * 60e3) S.seeded = false;
  S.inCharge = ALERT_TYPES.includes('news'); // only runs with a Google key; without one the 5-minute build keeps sending news alerts
  console.log(`News watcher: ${markets.length} markets, ${minutes} min; memory ${S.updatedAt ? `from ${tzTime(Date.parse(S.updatedAt))}` : 'new'}${S.seeded ? '' : ' (first round records only)'}; AI ${NEWS_AI_MODELS.filter((e) => newsModel(e).key).join(', ')}; Telegram ${TG_TOKEN && TG_CHAT ? 'on' : 'off'}`);
  for (;;) {
    const now = Date.now();
    const minute = Math.floor(now / 60e3);
    if (S.lastMinute === minute) {
      const next = (minute + 1) * 60e3 + 2e3;
      if (next > end) break;
      await sleep(next - now);
      continue;
    }
    S.lastMinute = minute;
    exhausted.clear(); // limits are tracked with times in S.pause
    try { await watchRound(S, markets, now, base); }
    catch (e) { console.log(`::warning title=News watcher::round failed - ${String(e?.message || e).slice(0, 300)}`); }
    await saveWatch(S);
  }
}

async function main() {
  const now = Date.now();
  const base = siteUrl();
  BASE = base;
  let watch = { markets: [] };
  try { watch = JSON.parse(await readFile(join(ROOT, 'watchlist.json'), 'utf8')); } catch { /* default */ }
  for (const id of watch.telegramOff || []) TG_OFF.add(String(id).toUpperCase());
  const markets = (watch.markets || []).filter((m) => m.provider === 'twelvedata');
  const futures = (watch.markets || []).filter((m) => m.provider === 'cnbc');
  WATCH = (await loadWatch()) || {};
  console.log(WATCH.updatedAt ? `News watcher: memory from ${tzTime(Date.parse(WATCH.updatedAt))}${watchFresh(now) ? ' (running: it sends the news alerts)' : ' (stale: this build sends news alerts)'}, ${Object.keys(WATCH.screened || {}).length} headlines judged` : 'News watcher: no memory found (this build sends news alerts)');
  console.log(LOCK_KEY ? '::notice title=Password lock::on - data files are published encrypted' : 'Password lock: off (no SITE_PASSWORD secret)');
  const index = { generatedAt: new Date(now).toISOString(), keyConfigured: !!TD_KEY, maxMarkets: 8, markets: [] };
  try { await loadCalendars(base, now); } catch (e) { console.log(`::warning title=Release schedules::${e.message}`); }

  try { const out = await buildNatgas(base, now); index.markets.push(summary(out, NATGAS)); console.log(`OK NATGAS${okDetail(out)}`); for (const s of out.sources) if (!s.ok) console.log(`::warning title=NATGAS ${s.name}::${(s.error || 'no answer').replace(/\n/g, ' ')}`); }
  catch (e) { index.markets.push(summary(null, NATGAS, e.message)); console.log(`::error title=NATGAS failed::${e.message}`); FAILED.length = 0; }

  const n = Math.max(1, markets.length);
  const plan = { intervalMin: Math.max(10, Math.ceil((n * 1440) / (TD_DAILY_BUDGET - n) / 5) * 5), readsLeft: 30 };
  // 15-minute candle requests each Twelve Data market can make a day with what the quotes leave (2 a market set aside: daily history and the long candle run)
  plan.candleCalls = Math.floor((TD_DAILY_BUDGET - 2 * n - (n * 1440) / plan.intervalMin) / n);
  for (const m of futures) {
    try { FAILED.length = 0; const out = await buildCnbcFutures(m, base, now, plan); index.markets.push(summary(out, m)); console.log(`OK ${m.id}${okDetail(out)}`); for (const s of out.sources) if (!s.ok && /CNBC|history/.test(s.name)) console.log(`::warning title=${m.id} ${s.name}::${s.error || ''}`); }
    catch (e) { index.markets.push(summary(null, m, e.message)); console.log(`::warning title=${m.id} failed::${e.message} ${FAILED.map((x) => x.name + ': ' + x.error).join(' | ')}`); }
  }
  index.quoteIntervalMin = plan.intervalMin;
  // markets quoted longest ago go first so the per-minute API budget is shared fairly
  const prevs = await Promise.all(markets.map((m) => loadPrev(base, `m/${m.id}.json`, now)));
  const order = markets.map((m, i) => i).sort((a, b) => Date.parse(prevs[a]?.price?.quotedAt || 0) - Date.parse(prevs[b]?.price?.quotedAt || 0));
  const results = new Array(markets.length);
  for (const [pos, i] of order.entries()) {
    const m = markets[i];
    plan.left = order.length - 1 - pos; // markets after this one: each keeps one credit for its quote
    try {
      const r = await buildTwelveData(m, prevs[i], now, plan);
      if (r.out) { r.out.ai = await aiFor(m, r.out, prevs[i]?.ai, now); r.out.alerts = alertsFor(m, r.out, prevs[i], now); await save(`m/${m.id}.json`, r.out); results[i] = summary(r.out, m, r.out.sources.find((x) => !x.ok && /Twelve Data/.test(x.name))?.error); console.log(`OK ${m.id}${okDetail(r.out)}`); }
      else { results[i] = summary(null, m, r.error); console.log(`::warning title=${m.id}::${r.error}`); }
    } catch (e) { results[i] = summary(null, m, e.message); console.log(`::warning title=${m.id} failed::${e.message}`); }
  }
  index.markets.push(...results);
  await save('index.json', index);
  // alerts go out only when this build will be published, so the record of what was sent is kept
  if (!TRACK_UNSAFE) await sendAlerts(base, now);
  if (TRACK_UNSAFE) { console.log('::error title=Not published::the forecast log could not be read back from the live site, so this refresh is not deployed (the site keeps its previous data; the next refresh retries)'); process.exitCode = 1; }
}

const watchArg = process.argv.indexOf('--watch');
(process.argv.includes('--watch-test') ? watchTest() : watchArg > 0 ? watchMain(Math.max(1, Number(process.argv[watchArg + 1]) || 5)) : main()).catch(async (e) => {
  console.log(`::error title=Build failed::${String(e?.message || e).replace(/\n/g, ' ')}`);
  process.exit(0);
});
