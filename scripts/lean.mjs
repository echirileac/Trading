// Self-tuning lean: how much each signal moves the forecast centre is learned from how past forecasts actually scored.
//
// Every scored forecast gives one number: y = log(close / price when made) / (daily volatility x sqrt(days)), the move that
// followed, in the model's own volatility units. The standard forecast predicts y = sum(weight x signal) x DRIFT_K x sqrt(days).
// The learner fits, per market and horizon, one coefficient per signal by recency-weighted ridge regression of y on the
// signal values logged with each forecast (newer forecasts count more), pulled toward the standard coefficients while there is
// little evidence. A signal that kept pointing the wrong way loses its pull or turns around; one that kept being right
// gains, within hard limits. News, weather and the timeframe reading are learned only from live forecasts (they cannot be
// replayed); trend, momentum and RSI also learn from the replayed year.
//
// Like the self-tuning ranges it runs in shadow first. It takes over a market and horizon only when, on forecasts it had not
// seen, its centre landed closer to the close than the standard centre: first on the replayed year (walk-forward: each
// coefficient uses only closes known at that time), then on the live log. Score: mean squared miss in volatility units,
// plus how often the direction was right. Lower miss is better.

export const HALF_LIFE = 120;  // sessions: a forecast this old counts half as much as today's
export const PRIOR_N = 200;    // the standard coefficients count as this many forecasts of evidence, per signal (a year of daily forecasts is ~250)
export const LIVE_MIN = 15;    // live scored forecasts per horizon needed before the learned lean can take over
export const WF_MIN_GAIN = 0.002; // replay miss must be at least 0.2% smaller (the lean is small next to daily noise)
export const MAX_LEAN = 0.5;   // the learned centre moves at most 0.5 x volatility x sqrt(days) (the standard one at most 0.25)
const r4 = (x) => Math.round(x * 1e4) / 1e4;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// Solves A x = b (small dense system, Gaussian elimination with partial pivoting). Returns null if singular.
function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}

// Limits for one coefficient: it keeps its sign (a signal's direction is what it means: colder weather leans up, an
// overbought RSI leans down) and can only fade to 0 or grow to twice its standard size. Turning signals around on a few
// dozen live forecasts (first version, 16-17 Dec 2026) flipped news and weather on noise.
export function limits(c0) { return c0 >= 0 ? [0, 2 * c0] : [2 * c0, 0]; }
export const LIVE_ONLY = ['news', 'weather']; // cannot be replayed: they keep the standard weight until LIVE_SIG_MIN live forecasts
export const LIVE_SIG_MIN = 60;

// Learned coefficients from scored forecasts (each { k, y, x: {id: value} }), as seen at session `at`.
// b0: standard coefficients for this horizon {id: weight x DRIFT_K x sqrt(h)}. Returns { b: {id: coef}, n }.
export function fit(pool, at, b0, hold = []) {
  const ids = Object.keys(b0).filter((id) => !hold.includes(id)), m = ids.length;
  const A = ids.map(() => new Array(m).fill(0)), rhs = new Array(m).fill(0), v = new Array(m).fill(0);
  let n = 0;
  for (const e of pool) {
    const w = Math.pow(0.5, Math.max(0, at - e.k) / HALF_LIFE);
    const x = ids.map((id) => e.x?.[id] ?? 0);
    n += w;
    for (let i = 0; i < m; i++) { if (!x[i]) continue; v[i] += w * x[i] * x[i]; rhs[i] += w * x[i] * e.y; for (let j = 0; j < m; j++) A[i][j] += w * x[i] * x[j]; }
  }
  // ridge toward the standard coefficients: worth PRIOR_N typical observations of each signal (signals never seen stay put)
  for (let i = 0; i < m; i++) {
    const typ = n > 0 && v[i] > 0 ? v[i] / n : 0.1;
    const lam = PRIOR_N * typ;
    A[i][i] += lam; rhs[i] += lam * b0[ids[i]];
  }
  // held signals: their standard contribution is taken off the target, so the others learn around them
  for (const id of Object.keys(b0)) if (hold.includes(id)) for (let i = 0; i < m; i++) {
    let s = 0; for (const e of pool) { const w = Math.pow(0.5, Math.max(0, at - e.k) / HALF_LIFE); s += w * (e.x?.[ids[i]] ?? 0) * (e.x?.[id] ?? 0); }
    rhs[i] -= b0[id] * s;
  }
  const sol = m ? solve(A, rhs) : [];
  const b = {};
  for (const id of Object.keys(b0)) b[id] = b0[id];
  ids.forEach((id, i) => { b[id] = r4(clamp(sol ? sol[i] : b0[id], ...limits(b0[id]))); });
  return { b, n: r4(n) };
}

// live-only signals are held at their standard weight until enough live forecasts have scored
export function holdFor(pool) { const live = pool.filter((e) => e.live).length; return live >= LIVE_SIG_MIN ? [] : LIVE_ONLY; }

// predicted move in volatility units; the learned one is capped so the lean never runs away
export function predict(b, x, h) {
  let s = 0; for (const [id, c] of Object.entries(b)) s += c * (x?.[id] ?? 0);
  return clamp(s, -MAX_LEAN * Math.sqrt(h), MAX_LEAN * Math.sqrt(h));
}

// Scores rows { y, ys (standard prediction), yl (learned prediction) } -> { n, std, learn, none, gain }
// mse: mean squared miss in volatility units; dir: % of moves whose direction the centre called (rows with a lean only)
export function compare(rows) {
  const tally = (pick) => {
    let se = 0, dn = 0, dh = 0;
    for (const r of rows) { const p = pick(r); se += (r.y - p) ** 2; if (Math.abs(p) > 1e-6 && r.y !== 0) { dn++; if ((p > 0) === (r.y > 0)) dh++; } }
    const n = rows.length || 1;
    return { mse: r4(se / n), dir: dn ? r4(100 * dh / dn) : null, dirN: dn };
  };
  const std = tally((r) => r.ys), learn = tally((r) => r.yl), none = tally(() => 0);
  return { n: rows.length, std, learn, none, gain: rows.length && std.mse > 0 ? r4(1 - learn.mse / std.mse) : null };
}

// Walk-forward over scored forecasts of one horizon, sorted by session: each one is predicted with the coefficients learned
// from the forecasts whose target close was already known when it was made (kt <= k). entries: { k, kt, y, ys, x }
export function walkForward(entries, b0, h, minPool = 20) {
  const rows = [];
  for (const e of entries) {
    const pool = entries.filter((p) => p.kt <= e.k);
    if (pool.length < minPool) continue;
    const { b } = fit(pool, e.k, b0, holdFor(pool));
    rows.push({ ...e, yl: predict(b, e.x, h) });
  }
  return rows;
}

// Should the learned lean be the one published? Keeps its previous answer unless the evidence turns.
export function decide(wf, live, prev, liveMin = LIVE_MIN) {
  const dirOk = (c) => c.learn.dir == null || c.std.dir == null || c.learn.dir >= c.std.dir - 1;
  const wfOk = wf.n >= 40 && wf.gain != null && wf.gain >= WF_MIN_GAIN && dirOk(wf);
  const liveReady = live.n >= liveMin;
  const liveOk = liveReady && live.gain != null && live.gain >= 0 && dirOk(live); // never trade direction calls for a smaller miss
  if (prev?.use) {
    const worse = (wf.gain != null && wf.gain < 0) || (liveReady && ((live.gain != null && live.gain < -0.01) || !dirOk(live)));
    return worse ? { use: false, why: wf.gain < 0 ? 'replay-worse' : 'live-worse' } : { use: true, since: prev.since, why: 'better' };
  }
  if (!wfOk) return { use: false, why: wf.n < 40 ? 'little-history' : 'replay-not-better' };
  if (!liveReady) return { use: false, why: 'waiting-live' };
  return liveOk ? { use: true, why: 'better' } : { use: false, why: 'live-not-better' };
}
