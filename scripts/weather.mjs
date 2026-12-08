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

// the whole signal from history: { ready, value, delta, days, hours, total, detail }
export function signal(hist, t) {
  const cur = (hist || []).at(-1);
  if (!cur || t - cur.t > 6 * 36e5) return { ready: false, value: 0, detail: 'No recent weather forecast' };
  const total = Math.round(Object.values(cur.days).reduce((s, x) => s + x, 0));
  const base = baseline(hist, cur.t);
  const nd = Object.keys(cur.days).length;
  if (!base) return { ready: false, value: 0, total, detail: `${nd}-day outlook: ${total} heating degree days. Needs a forecast from about a day ago to compare with, so it is not counted yet.` };
  const c = change(cur.days, base.days);
  if (c.days < 5) return { ready: false, value: 0, total, detail: 'Too few days shared with the earlier forecast' };
  const value = Math.tanh(c.delta / SCALE);
  const hours = Math.round((cur.t - base.t) / 36e5);
  const way = Math.abs(c.delta) < 1 ? 'about the same as' : c.delta > 0 ? 'colder than' : 'warmer than';
  return {
    ready: true, value, delta: c.delta, days: c.days, hours, total,
    detail: `US outlook ${way} ${hours} h ago: ${c.delta > 0 ? '+' : ''}${c.delta} heating degree days over the ${c.days} days both forecasts cover (${nd}-day total now ${total}). Colder leans up, warmer leans down.`
  };
}
