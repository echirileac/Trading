// Self-tuning ranges: the width of the 68% and 90% ranges learns from how far past closes landed from the forecast centre.
//
// Every scored forecast gives one number: u = |log(close / centre)| / (daily volatility x sqrt(days)), the miss measured in
// the model's own volatility units. The standard ranges assume u stays under 1 for 68% of closes and under 1.75 for 90%.
// The learner reads the actual 68th and 90th percentiles of u from the recent past (newer forecasts count more), pulls them
// toward the standard values while there is little evidence, and keeps them inside hard limits. Volatility itself already
// adapts every day; this corrects what volatility alone gets wrong (calm-then-jumpy markets, mean reversion over days).
//
// It runs in shadow first. It takes over a market and horizon only when, on forecasts it had not seen, it scores better than
// the standard ranges: first on the replayed year (walk-forward: each learned width uses only closes known at that time),
// then on the live log. The score is the interval score (Gneiting & Raftery 2007): range width plus a penalty for each close
// outside it (2 / (1 - coverage) x the distance outside). Narrower ranges that still hold the close score better; ranges
// that miss score worse. Lower is better.

export const Z_STD = { z68: 1, z90: 1.75 };
export const LIMITS = { z68: [0.8, 1.25], z90: [1.45, 2.2] }; // never more than about 20-25% narrower or wider than standard
export const HALF_LIFE = 120;   // sessions: a forecast this old counts half as much as today's
export const PRIOR_N = 30;      // the standard widths count as this many forecasts of evidence
export const LIVE_MIN = 15;     // live scored forecasts per horizon needed before the learned widths can take over
export const WF_MIN_GAIN = 0.01; // the replay must be at least 1% better
const A = { z68: 0.32, z90: 0.10 };
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const r4 = (x) => Math.round(x * 1e4) / 1e4;

// weighted quantile: smallest value whose cumulative weight reaches q of the total
export function wquantile(vals, wts, q) {
  const ix = vals.map((_, i) => i).sort((a, b) => vals[a] - vals[b]);
  const tot = wts.reduce((s, w) => s + w, 0);
  if (!(tot > 0)) return null;
  let acc = 0;
  for (const i of ix) { acc += wts[i]; if (acc >= q * tot) return vals[i]; }
  return vals[ix.at(-1)];
}

// learned widths from scored forecasts (each { u, k }, k = session index of the day it was made), as seen at session `at`
export function learnZ(pool, at) {
  const vals = [], wts = [];
  for (const e of pool) { vals.push(e.u); wts.push(Math.pow(0.5, Math.max(0, at - e.k) / HALF_LIFE)); }
  const n = wts.reduce((s, w) => s + w, 0);
  const out = { n: r4(n) };
  for (const [key, q] of [['z68', 0.68], ['z90', 0.9]]) {
    const raw = n > 0 ? wquantile(vals, wts, q) : Z_STD[key];
    out[key] = r4(clamp((n * raw + PRIOR_N * Z_STD[key]) / (n + PRIOR_N), ...LIMITS[key]));
  }
  return out;
}

// interval score of one forecast in log units (x 100 = roughly percent of price); y = log(close / centre), sd = vol x sqrt(days)
export function iscore(y, sd, z68, z90) {
  const s = (z, a) => { const half = z * sd; return 2 * half + (2 / a) * Math.max(0, Math.abs(y) - half); };
  return s(z68, A.z68) + s(z90, A.z90);
}

// Scores a list of forecasts under the standard and the learned widths.
// rows: { y, sd, zl: {z68, z90} } -> { n, std: {...}, learn: {...}, gain }
export function compare(rows) {
  const tally = (pick) => {
    let in68 = 0, in90 = 0, is = 0, w68 = 0, w90 = 0;
    for (const r of rows) {
      const z = pick(r), ay = Math.abs(r.y);
      if (ay <= z.z68 * r.sd) in68++;
      if (ay <= z.z90 * r.sd) in90++;
      is += iscore(r.y, r.sd, z.z68, z.z90);
      w68 += 2 * z.z68 * r.sd; w90 += 2 * z.z90 * r.sd;
    }
    const n = rows.length || 1;
    return { in68: r4(100 * in68 / n), in90: r4(100 * in90 / n), is: r4(100 * is / n), w68: r4(100 * w68 / n), w90: r4(100 * w90 / n) };
  };
  const std = tally(() => Z_STD), learn = tally((r) => r.zl);
  return { n: rows.length, std, learn, gain: rows.length && std.is > 0 ? r4(1 - learn.is / std.is) : null };
}

// Walk-forward over scored forecasts of one horizon, sorted by session: each one is scored with the widths learned from the
// forecasts whose target close was already known when it was made (kt <= k). entries: { k, kt, y, sd }
export function walkForward(entries, minPool = 20) {
  const rows = [];
  for (const e of entries) {
    const pool = [];
    for (const p of entries) if (p.kt <= e.k) pool.push({ u: Math.abs(p.y) / p.sd, k: p.k });
    if (pool.length < minPool) continue;
    rows.push({ ...e, zl: learnZ(pool, e.k) });
  }
  return rows;
}

// Should the learned widths be the ones published? Keeps its previous answer unless the evidence turns.
// wf / live: results of compare(); prev: last decision { use, since } or undefined
export function decide(wf, live, prev, liveMin = LIVE_MIN) {
  const wfOk = wf.n >= 40 && wf.gain != null && wf.gain >= WF_MIN_GAIN
    && Math.abs(wf.learn.in68 - 68) <= 5 && Math.abs(wf.learn.in90 - 90) <= 4;
  const liveReady = live.n >= liveMin;
  const liveOk = liveReady && live.gain != null && live.gain >= 0;
  if (prev?.use) {
    // in use: step back only on clear evidence that it now does worse
    const worse = (wf.gain != null && wf.gain < 0) || (liveReady && live.gain != null && live.gain < -0.02);
    return worse ? { use: false, why: wf.gain < 0 ? 'replay-worse' : 'live-worse' } : { use: true, since: prev.since, why: 'better' };
  }
  if (!wfOk) return { use: false, why: wf.n < 40 ? 'little-history' : 'replay-not-better' };
  if (!liveReady) return { use: false, why: 'waiting-live' };
  return liveOk ? { use: true, why: 'better' } : { use: false, why: 'live-not-better' };
}
