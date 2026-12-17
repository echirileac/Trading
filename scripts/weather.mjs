import { NORMAL_HDD } from './weather-normals.mjs';

// Weather outlook signal for natural gas.
//
// US gas prices move most on changes in the weather forecast: a colder 2-week outlook means more gas burned for heating.
// This reads the free Open-Meteo forecast (no key) for a basket of cities weighted roughly by their winter gas demand,
// turns it into heating degree days (HDD: how far the daily mean is below 65 F), and compares it with the forecast the
// site read about a day earlier, on the days both forecasts cover. More HDD than a day ago = colder = leans up.
// Only the change counts: a cold spell that was already forecast yesterday is already in the price.

// [name, latitude, longitude, weight] - weights are a rough split of US residential and commercial gas use in winter
export const CITIES = [
  ['Chicago', 41.88, -87.63, 0.16], ['New York', 40.71, -74.01, 0.16], ['Detroit', 42.33, -83.05, 0.09],
  ['Philadelphia', 39.95, -75.17, 0.07], ['Boston', 42.36, -71.06, 0.07], ['Columbus', 39.96, -83.0, 0.06],
  ['Minneapolis', 44.98, -93.27, 0.06], ['Dallas', 32.78, -96.8, 0.06], ['Pittsburgh', 40.44, -79.99, 0.05],
  ['Atlanta', 33.75, -84.39, 0.05], ['Denver', 39.74, -104.99, 0.05], ['Milwaukee', 43.04, -87.91, 0.04],
  ['Indianapolis', 39.77, -86.16, 0.04], ['Houston', 29.76, -95.37, 0.04]
];
export const HDD_BASE_F = 65;
export const SCALE = 12;              // a 12 HDD change over the shared days gives a reading of about 0.76
export const BASE_AGE_H = [16, 36];   // the earlier forecast compared against must be this many hours old
export const KEEP_H = 48;             // snapshots kept
export const EVERY_MIN = 60;          // Open-Meteo refresh (the weather models update every 6 hours)

export function url(cities = CITIES) {
  const q = (i) => cities.map((c) => c[i]).join(',');
  return `https://api.open-meteo.com/v1/forecast?latitude=${q(1)}&longitude=${q(2)}&daily=temperature_2m_mean&temperature_unit=fahrenheit&timezone=America%2FNew_York&forecast_days=16`;
}

// Open-Meteo answer (an array for several places, an object for one) -> { 'YYYY-MM-DD': weighted HDD } for days after `today`
export function hddByDate(resp, today, cities = CITIES) {
  const list = Array.isArray(resp) ? resp : [resp];
  if (list.length !== cities.length) throw new Error(`weather: ${list.length} places in the answer, ${cities.length} asked`);
  const sum = {}, wsum = {};
  list.forEach((p, i) => {
    const d = p?.daily, w = cities[i][3];
    if (!d || !Array.isArray(d.time) || !Array.isArray(d.temperature_2m_mean)) return;
    d.time.forEach((day, k) => {
      const t = d.temperature_2m_mean[k];
      if (day <= today || t == null || !isFinite(t)) return;
      sum[day] = (sum[day] || 0) + w * Math.max(0, HDD_BASE_F - t);
      wsum[day] = (wsum[day] || 0) + w;
    });
  });
  const out = {};
  // a day counts only when most of the basket has a reading for it
  for (const day of Object.keys(sum).sort()) if (wsum[day] >= 0.8) out[day] = Math.round((100 * sum[day]) / wsum[day]) / 100;
  if (Object.keys(out).length < 5) throw new Error('weather: fewer than 5 forecast days');
  return out;
}

// keep one snapshot per ~hour, at most KEEP_H hours back
export function addSnapshot(hist, snap) {
  const h = (hist || []).filter((x) => x && x.t && x.days && snap.t - x.t <= KEEP_H * 36e5 && x.t < snap.t);
  const last = h.at(-1);
  if (last && snap.t - last.t < (EVERY_MIN - 5) * 60e3) h.pop();
  h.push(snap);
  return h;
}

// the snapshot nearest to 24 hours before `t`, within BASE_AGE_H
export function baseline(hist, t) {
  const ok = (hist || []).filter((x) => t - x.t >= BASE_AGE_H[0] * 36e5 && t - x.t <= BASE_AGE_H[1] * 36e5);
  if (!ok.length) return null;
  return ok.reduce((a, b) => (Math.abs(t - b.t - 864e5) < Math.abs(t - a.t - 864e5) ? b : a));
}

// change in total HDD over the days both forecasts cover
export function change(nowDays, baseDays) {
  const days = Object.keys(nowDays).filter((d) => baseDays[d] != null);
  const delta = days.reduce((s, d) => s + nowDays[d] - baseDays[d], 0);
  return { delta: Math.round(delta * 10) / 10, days: days.length };
}

const normTxt = (cur) => { const n = cur.src === 'ens' ? vsNormal(cur.days) : null; return n ? ` Vs normal: ${n.hdd} vs ${n.normal} (${n.pct > 0 ? '+' : ''}${n.pct}%)${cur.p != null ? `, ${cur.p}% chance colder than normal` : ''}.` : ''; };

// the whole signal from history: { ready, value, delta, days, hours, total, detail }
export function signal(hist, t) {
  const cur = (hist || []).at(-1);
  if (!cur || t - cur.t > 6 * 36e5) return { ready: false, value: 0, detail: 'No recent weather forecast' };
  const total = Math.round(Object.values(cur.days).reduce((s, x) => s + x, 0));
  const base = baseline((hist || []).filter((x) => (x.src || 'det') === (cur.src || 'det')), cur.t); // never compare an ensemble with a single run
  const nd = Object.keys(cur.days).length;
  if (!base) return { ready: false, value: 0, total, detail: `${nd}-day outlook: ${total} heating degree days. Needs a forecast from about a day ago to compare with, so it is not counted yet.` };
  const c = change(cur.days, base.days);
  if (c.days < 5) return { ready: false, value: 0, total, detail: 'Too few days shared with the earlier forecast' };
  const value = Math.tanh(c.delta / SCALE);
  const hours = Math.round((cur.t - base.t) / 36e5);
  const way = Math.abs(c.delta) < 1 ? 'about the same as' : c.delta > 0 ? 'colder than' : 'warmer than';
  return {
    ready: true, value, delta: c.delta, days: c.days, hours, total,
    detail: `US outlook${cur.src === 'ens' ? ' (ECMWF + GFS ensembles)' : ''} ${way} ${hours} h ago: ${c.delta > 0 ? '+' : ''}${c.delta} heating degree days over the ${c.days} days both forecasts cover (${nd}-day total now ${total}). Colder leans up, warmer leans down.${normTxt(cur)}`
  };
}

// ---------- ensemble outlook (Dec 2026): what the alerts and the signal read ----------
// A single model run flips a lot past day 7; the average of an ensemble (many runs of the same model with slightly
// different starting points) is the most accurate free forecast beyond a few days, and the spread between its members
// says how sure it is. Two ensembles are read, as gas traders do: ECMWF ENS (51 runs, 15 days, the more skilful one)
// and NOAA's GEFS (31 runs, 16 days). Each member's basket HDD is worked out on its own and then averaged (the HDD of
// an averaged temperature would understate cold spells that only some members show).
export const ENS = [
  // [key, Open-Meteo model, name, weight in the consensus]
  ['e', 'ecmwf_ifs025', 'ECMWF ensemble', 0.6],
  ['g', 'gfs05', 'GFS ensemble', 0.4]
];
export const ENS_EVERY_MIN = 60; // the ensembles update 4 times a day; one read an hour keeps well inside the free limit

export function ensUrl(cities = CITIES) {
  const q = (i) => cities.map((c) => c[i]).join(',');
  return `https://ensemble-api.open-meteo.com/v1/ensemble?latitude=${q(1)}&longitude=${q(2)}&daily=temperature_2m_mean&temperature_unit=fahrenheit&timezone=America%2FNew_York&forecast_days=16&models=${ENS.map((x) => x[1]).join(',')}`;
}

// which model a daily key belongs to: temperature_2m_mean[_memberNN]_<model> (the run without a member number is the control)
const KEY_RE = { e: /_ecmwf_ifs025/, g: /_ncep_gefs05|_gfs05/ };
const modelOf = (k) => ENS.find(([key]) => KEY_RE[key].test(k));

// Open-Meteo ensemble answer -> { e: { day: [meanHDD, sd, members] }, g: {...} } for days after `today`, and the
// members' basket HDD per day (kept only while computing the chance of a colder than normal outlook)
export function ensByModel(resp, today, cities = CITIES) {
  const list = Array.isArray(resp) ? resp : [resp];
  if (list.length !== cities.length) throw new Error(`weather: ${list.length} places in the ensemble answer, ${cities.length} asked`);
  const out = {}, members = {};
  for (const [key] of ENS) {
    // series per member name, per city
    const sum = {}, wsum = {};
    list.forEach((p, i) => {
      const d = p?.daily, w = cities[i][3];
      if (!d || !Array.isArray(d.time)) return;
      for (const [k, arr] of Object.entries(d)) {
        if (k === 'time' || !Array.isArray(arr)) continue;
        const m = modelOf(k);
        if (!m || m[0] !== key) continue;
        const mem = (k.match(/_member(\d+)/) || [, '00'])[1];
        d.time.forEach((day, j) => {
          const t = arr[j];
          if (day <= today || t == null || !isFinite(t)) return;
          const id = mem + '|' + day;
          sum[id] = (sum[id] || 0) + w * Math.max(0, HDD_BASE_F - t);
          wsum[id] = (wsum[id] || 0) + w;
        });
      }
    });
    const byDay = {};
    for (const id of Object.keys(sum)) {
      if (wsum[id] < 0.8) continue; // most of the basket must have this member and day
      const [mem, day] = id.split('|');
      (byDay[day] ||= {})[mem] = sum[id] / wsum[id];
    }
    const days = {};
    for (const day of Object.keys(byDay).sort()) {
      const v = Object.values(byDay[day]);
      if (v.length < 10) continue; // an ensemble needs most of its members
      const mean = v.reduce((s, x) => s + x, 0) / v.length;
      const sd = Math.sqrt(v.reduce((s, x) => s + (x - mean) ** 2, 0) / v.length);
      days[day] = [Math.round(mean * 100) / 100, Math.round(sd * 100) / 100, v.length];
    }
    if (Object.keys(days).length >= 5) { out[key] = days; members[key] = byDay; }
  }
  if (!Object.keys(out).length) throw new Error('weather: no ensemble had 5 forecast days');
  return { models: out, members };
}

// the consensus: on days every model covers, the weighted mean of the ensemble means
export function consensus(models) {
  const keys = ENS.filter(([k]) => models[k]);
  const days = Object.keys(models[keys[0][0]]).filter((d) => keys.every(([k]) => models[k][d]));
  const wsum = keys.reduce((s, x) => s + x[3], 0), out = {};
  for (const d of days.sort()) out[d] = Math.round((100 * keys.reduce((s, [k, , , w]) => s + w * models[k][d][0], 0)) / wsum) / 100;
  return out;
}

// --- normal heating degree days for the same basket: ERA5 reanalysis 1991-2020 (the 30-year period NOAA uses for
//     its normals), each city's daily HDD averaged over the 30 years per calendar day, smoothed over 15 days, then
//     weighted like the forecast. Built once from the Open-Meteo archive on 17 Dec 2026 (scripts/weather-normals.mjs).
export const normalOf = (day) => NORMAL_HDD[String(day).slice(5)] ?? null;

export function vsNormal(days) {
  const ds = Object.keys(days).filter((d) => normalOf(d) != null);
  if (!ds.length) return null;
  const hdd = ds.reduce((s, d) => s + days[d], 0), normal = ds.reduce((s, d) => s + normalOf(d), 0);
  return { hdd: Math.round(hdd), normal: Math.round(normal), diff: Math.round(hdd - normal), pct: normal > 0 ? Math.round((1000 * (hdd - normal)) / normal) / 10 : 0, days: ds.length };
}

// chance that the outlook ends colder than normal over the consensus days: share of all members (each model's
// members together carry that model's weight) whose total HDD beats the normal total
export function chanceColder(members, days) {
  const ds = Object.keys(days).filter((d) => normalOf(d) != null);
  if (!ds.length) return null;
  const normal = ds.reduce((s, d) => s + normalOf(d), 0);
  let p = 0, w = 0;
  for (const [k, , , wt] of ENS) {
    const byDay = members?.[k];
    if (!byDay) continue;
    const mems = Object.keys(byDay[ds[0]] || {}).filter((m) => ds.every((d) => byDay[d]?.[m] != null));
    if (!mems.length) continue;
    p += (wt * mems.filter((m) => ds.reduce((s, d) => s + byDay[d][m], 0) > normal).length) / mems.length;
    w += wt;
  }
  return w ? Math.round((100 * p) / w) : null;
}

// one ensemble snapshot for the history
export function ensSnapshot(resp, today, t, cities = CITIES) {
  const { models, members } = ensByModel(resp, today, cities);
  const days = consensus(models);
  if (Object.keys(days).length < 5) throw new Error('weather: the ensembles share fewer than 5 days');
  const m = {};
  for (const [k, d] of Object.entries(models)) m[k] = Object.fromEntries(Object.entries(d).map(([day, v]) => [day, Math.round(v[0] * 10) / 10])); // ensemble means only, to keep the history small
  return { t, src: 'ens', days, m, p: chanceColder(members, days) };
}

// --- alerts ---------------------------------------------------------------------------------------------------
// Gas traders react to how much heating demand the newest model runs added or took away over the next two weeks
// ("the overnight models added 12 HDDs"). An alert fires when the consensus has moved at least ALERT_HDD heating
// degree days since the forecast of the previous weather alert (or, with none in the last 36 hours, since about a
// day ago) and both ensembles agree on the direction (each moved at least half as far the same way). A move of twice
// that fires even if they disagree, and says so. A second alert, independent of the changes: the whole outlook
// turning clearly colder or warmer than normal (8% either side, back to "near normal" only inside 4%).
export const ALERT_HDD = 10, ALERT_GAP_H = 3, NORMAL_ON = 8, NORMAL_OFF = 4;
const sameSrc = (a, b) => (a?.src || 'det') === (b?.src || 'det');
const fmtD = (n) => `${n > 0 ? '+' : ''}${Math.round(n)}`;
const mdLabel = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

// change between two snapshots over the days both cover: overall, first week vs the rest, per model, biggest days
export function shift(now, ref) {
  const c = change(now.days, ref.days);
  const ds = Object.keys(now.days).filter((d) => ref.days[d] != null).sort();
  const half = ds.slice(0, 7), rest = ds.slice(7);
  const sumOf = (list) => Math.round(10 * list.reduce((s, d) => s + now.days[d] - ref.days[d], 0)) / 10;
  const per = {};
  for (const [k] of ENS) {
    const a = now.m?.[k], b = ref.m?.[k];
    if (!a || !b) continue;
    const kd = ds.filter((d) => a[d] != null && b[d] != null);
    if (kd.length >= 5) per[k] = Math.round(10 * kd.reduce((s, d) => s + a[d] - b[d], 0)) / 10;
  }
  // the 3-day stretch that changed most in the direction of the move
  let peak = null;
  for (let i = 0; i + 2 < ds.length; i++) {
    const v = ds.slice(i, i + 3).reduce((s, d) => s + now.days[d] - ref.days[d], 0);
    if (!peak || Math.sign(c.delta) * v > Math.sign(c.delta) * peak.v) peak = { from: ds[i], to: ds[i + 2], v: Math.round(v * 10) / 10 };
  }
  return { ...c, week1: sumOf(half), week2: sumOf(rest), per, peak, from: ds[0], to: ds.at(-1) };
}

// state: { ref: {t, days, m}, at, norm } carried between builds. Returns { state, alerts: [{ key, kind, text, dir }] }
export function alertCheck(hist, now, state = {}, opts = {}) {
  const T = opts.hdd || ALERT_HDD;
  const st = { ...state }, alerts = [];
  const cur = (hist || []).at(-1);
  if (!cur || cur.src !== 'ens' || now - cur.t > 6 * 36e5) return { state: st, alerts };
  const nm = vsNormal(cur.days);

  // 1. outlook change
  let ref = st.ref && sameSrc(st.ref, cur) && cur.t - st.ref.t <= 36 * 36e5 && cur.t > st.ref.t ? st.ref : null;
  const fromAlert = !!ref;
  if (!ref) { const b = baseline((hist || []).filter((x) => sameSrc(x, cur)), cur.t); if (b) ref = b; }
  if (ref && (!st.at || now - st.at >= ALERT_GAP_H * 36e5)) {
    const s = shift(cur, ref);
    const models = ENS.filter(([k]) => s.per[k] != null);
    const agree = models.length >= 2 && models.every(([k]) => Math.sign(s.per[k]) === Math.sign(s.delta) && Math.abs(s.per[k]) >= T / 2);
    if (s.days >= 5 && Math.abs(s.delta) >= T && (agree || models.length < 2 || Math.abs(s.delta) >= 2 * T)) {
      const dir = Math.sign(s.delta), hours = Math.round((cur.t - ref.t) / 36e5);
      const big = Math.abs(s.delta) >= 2 * T;
      const modelTxt = models.map(([k, , name]) => `${name} ${fmtD(s.per[k])}`).join(', ');
      const parts = [
        `${big ? 'Big shift' : 'Shift'} ${dir > 0 ? 'colder' : 'warmer'} in the US 2-week weather outlook: ${fmtD(s.delta)} heating degree days over ${mdLabel(s.from)}-${mdLabel(s.to)} vs ${fromAlert ? 'the last weather alert' : 'the forecast'} ${hours} h ago`,
        `(next 7 days ${fmtD(s.week1)}, after that ${fmtD(s.week2)})`,
        modelTxt ? `· ${modelTxt}${models.length >= 2 ? (agree ? ', both agree' : ', the models disagree, so less certain') : ''}` : '',
        s.peak && Math.sign(s.peak.v) === dir && Math.abs(s.peak.v) >= 3 && Math.abs(s.peak.v) >= 0.4 * Math.abs(s.delta) ? `· most change ${mdLabel(s.peak.from)}-${mdLabel(s.peak.to)}` : '',
        nm ? `· outlook now ${Math.abs(nm.pct) < 1 ? 'near' : `${Math.abs(nm.pct)}% ${nm.pct > 0 ? 'colder' : 'warmer'} than`} normal${cur.p != null ? `, ${cur.p}% chance of colder than normal` : ''}` : '',
        `· ${dir > 0 ? 'more heating demand, usually bullish' : 'less heating demand, usually bearish'} for gas`
      ];
      alerts.push({ key: `wx:${cur.t}`, kind: 'shift', dir, big, delta: s.delta, text: parts.filter(Boolean).join(' ') });
      st.ref = { t: cur.t, src: cur.src, days: cur.days, m: cur.m };
      st.at = now;
    }
  }

  // 2. outlook vs normal (hysteresis so it does not chatter around the line)
  if (nm && nm.days >= 7) {
    const was = st.norm ?? null;
    let side = was ?? 0;
    if (nm.pct >= NORMAL_ON) side = 1; else if (nm.pct <= -NORMAL_ON) side = -1; else if (Math.abs(nm.pct) < NORMAL_OFF) side = 0;
    if (was !== null && side !== was && side !== 0) {
      alerts.push({
        key: `wxn:${cur.t}`, kind: 'normal', dir: side,
        text: `US 2-week weather outlook turned ${side > 0 ? 'colder' : 'warmer'} than normal: ${nm.hdd} heating degree days over the next ${nm.days} days vs ${nm.normal} normal (${nm.pct > 0 ? '+' : ''}${nm.pct}%)${cur.p != null ? `, ${cur.p}% chance of colder than normal across both ensembles` : ''} · ${side > 0 ? 'usually bullish' : 'usually bearish'} for gas`
      });
    }
    st.norm = side;
  }
  return { state: st, alerts };
}
