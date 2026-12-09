// News that the price has already moved against.
// A headline keeps its tag for days, but gas news mostly explains the last move ("colder forecasts boost prices").
// When the next weather run flips and the price reverses, the old story still reads Bullish. Here each story gets
// the price change since it was published, and a story the price has moved clearly against counts less in the
// news signal: no fade up to half a day's volatility against it, then linear down to FADE_MIN at 2 days' volatility.

export const FADE_START = 0.5; // in daily volatilities (sigma)
export const FADE_FULL = 2.0;
export const FADE_MIN = 0.25;

// Price at time t: the last intraday sample at or before t, else the last daily close before t.
export function priceAt(px, t) {
  const intra = (px.intraday || []).filter((s) => s && s.c > 0);
  if (intra.length && intra[0].t <= t) {
    let lo = 0, hi = intra.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (intra[mid].t <= t) lo = mid; else hi = mid - 1; }
    return intra[lo].c;
  }
  let best = null;
  for (const r of px.daily || []) if (r.t <= t && r.c > 0) best = r.c;
  return best;
}

// fraction (e.g. -0.021) the price moved since the story, or null when unknown
export function sinceMove(px, last, publishedAt) {
  const t = Date.parse(publishedAt);
  if (!isFinite(t) || !(last > 0)) return null;
  const p0 = priceAt(px, t);
  return p0 > 0 ? last / p0 - 1 : null;
}

// weight multiplier for a story with this score, given the move since and the daily volatility
export function fadeFor(score, since, sigma) {
  if (!score || since == null || !(sigma > 0)) return 1;
  const against = Math.max(0, -Math.sign(score) * since) / sigma; // in daily vols
  if (against <= FADE_START) return 1;
  const k = Math.min(1, (against - FADE_START) / (FADE_FULL - FADE_START));
  return Math.round((1 - k * (1 - FADE_MIN)) * 100) / 100;
}

// Annotates news items in place: since (% move, 1 decimal) and fade (weight multiplier, only when below 1).
export function annotate(items, px, last, sigma) {
  for (const n of items || []) {
    const mv = sinceMove(px, last, n.publishedAt);
    delete n.since; delete n.fade;
    if (mv == null) continue;
    n.since = Math.round(mv * 1000) / 10;
    const f = fadeFor(n.score, mv, sigma);
    if (f < 1) n.fade = f;
  }
}
