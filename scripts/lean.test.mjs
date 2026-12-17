// node --test scripts/lean.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from './lean.mjs';

function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
function normals(n, seed) { const r = rng(seed), out = []; while (out.length < n) { const u = r() || 1e-9, v = r(); out.push(Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)); } return out; }
const B0 = { trend: 0.05, momentum: 0.04, rsi: 0.05, news: 0.1 };
// forecasts whose next move follows `truth` (coefficients in vol units) plus unit noise; news never seen (as in the replay)
function rows(n, truth, seed) {
  const e = normals(n * 4, seed);
  return Array.from({ length: n }, (_, k) => {
    const x = { trend: e[4 * k], momentum: e[4 * k + 1], rsi: e[4 * k + 2] };
    const y = Object.entries(truth).reduce((t, [id, c]) => t + c * (x[id] ?? 0), 0) + e[4 * k + 3];
    return { k, kt: k + 1, x, y, ys: L.predict(B0, x, 1) };
  });
}

test('no evidence keeps the standard coefficients', () => {
  assert.deepEqual(L.fit([], 0, B0).b, B0);
});

test('a signal never seen keeps its standard coefficient', () => {
  const { b } = L.fit(rows(500, { trend: 0.3 }, 1), 500, B0);
  assert.equal(b.news, B0.news);
});

test('a signal that keeps pointing the wrong way fades to 0 but never turns around', () => {
  const { b } = L.fit(rows(1500, { trend: 0.05, momentum: -0.15, rsi: 0.05 }, 2), 1500, B0);
  assert.equal(b.momentum, 0);
  assert.ok(Math.abs(b.trend - 0.05) < 0.04, String(b.trend));
});

test('coefficients stay inside the limits', () => {
  const { b } = L.fit(rows(3000, { trend: 3 }, 3), 3000, B0);
  assert.equal(b.trend, 2 * B0.trend);
});

test('news and weather keep the standard weight until enough live forecasts have scored', () => {
  const live = (n, seed) => rows(n, {}, seed).map((e, i) => ({ ...e, live: true, x: { ...e.x, news: i % 2 ? 1 : -1 }, y: e.y - 2 * (i % 2 ? 1 : -1) }));
  const few = live(30, 8);
  assert.deepEqual(L.holdFor(few), L.LIVE_ONLY);
  assert.equal(L.fit(few, 30, B0, L.holdFor(few)).b.news, B0.news);
  const many = live(L.LIVE_SIG_MIN + 40, 9);
  assert.deepEqual(L.holdFor(many), []);
  assert.equal(L.fit(many, many.length, B0, L.holdFor(many)).b.news, 0, 'wrong-way news fades to 0, not below');
});

test('the learned centre is capped', () => {
  assert.equal(L.predict({ trend: 1 }, { trend: 5 }, 4), L.MAX_LEAN * 2);
});

test('when a signal really works, the learned lean beats the standard one out of sample and is chosen', () => {
  const wf = L.compare(L.walkForward(rows(300, { trend: 0.1, momentum: -0.15 }, 4), B0, 1));
  assert.ok(wf.gain > L.WF_MIN_GAIN, String(wf.gain));
  const live = L.compare(L.walkForward(rows(40, { trend: 0.1, momentum: -0.15 }, 5), B0, 1));
  assert.equal(L.decide(wf, { ...live, gain: Math.max(0, live.gain) }, undefined).use, true);
});

test('walk-forward never uses a close that was not known yet', () => {
  // the first 60 forecasts follow momentum, the rest the opposite: the prediction at k may only use targets known by k
  const a = rows(60, { momentum: 0.4 }, 6), b = rows(60, { momentum: -0.4 }, 7).map((e) => ({ ...e, k: e.k + 60, kt: e.kt + 60 }));
  const wf = L.walkForward([...a, ...b], B0, 1);
  const at60 = wf.find((r) => r.k === 60);
  const { b: seen } = L.fit(a.filter((p) => p.kt <= 60), 60, B0);
  assert.equal(at60.yl, L.predict(seen, at60.x, 1));
});

test('decide: waits for live evidence, then keeps its answer unless the evidence turns', () => {
  const good = { n: 200, gain: 0.01, std: { dir: 50 }, learn: { dir: 52 } };
  assert.equal(L.decide(good, { n: 3, gain: 0.05, std: {}, learn: {} }).why, 'waiting-live');
  assert.equal(L.decide({ ...good, gain: 0 }, { n: 30, gain: 0.05, std: {}, learn: {} }).why, 'replay-not-better');
  assert.equal(L.decide({ ...good, learn: { dir: 45 } }, { n: 30, gain: 0.05, std: {}, learn: {} }).use, false, 'worse direction refused');
  const inUse = { use: true, since: '2026-12-01' };
  assert.equal(L.decide(good, { n: 30, gain: -0.005, std: {}, learn: {} }, inUse).use, true);
  assert.equal(L.decide(good, { n: 30, gain: -0.05, std: {}, learn: {} }, inUse).why, 'live-worse');
  const liveDirWorse = { n: 30, gain: 0.02, std: { dir: 62 }, learn: { dir: 36 } };
  assert.equal(L.decide(good, liveDirWorse).use, false, 'smaller miss but worse live direction is refused');
  assert.equal(L.decide(good, liveDirWorse, inUse).use, false, 'and steps back when in use');
});
