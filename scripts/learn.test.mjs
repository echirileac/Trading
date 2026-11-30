// node --test scripts/learn.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from './learn.mjs';

// deterministic normal draws
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
function normals(n, seed, scale = 1) { const r = rng(seed), out = []; while (out.length < n) { const u = r() || 1e-9, v = r(); out.push(scale * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)); } return out; }
const series = (ys, h = 1, sd = 0.02) => ys.map((y, k) => ({ k, kt: k + h, y: y * sd, sd }));

test('no evidence gives the standard widths', () => {
  const z = L.learnZ([], 0);
  assert.equal(z.z68, 1); assert.equal(z.z90, 1.75);
});

test('a well-sized normal model learns about 1 and 1.645-1.75', () => {
  const pool = normals(3000, 1).map((y, k) => ({ u: Math.abs(y), k }));
  const z = L.learnZ(pool, 3000);
  assert.ok(Math.abs(z.z68 - 0.99) < 0.06, String(z.z68));
  assert.ok(z.z90 > 1.6 && z.z90 < 1.76, String(z.z90));
});

test('ranges that are too wide get narrower, and the narrower ranges score better out of sample', () => {
  const rows = L.walkForward(series(normals(260, 7, 0.8)));
  const c = L.compare(rows);
  assert.ok(c.std.in68 > 75, 'standard 68% range holds too many closes: ' + c.std.in68);
  assert.ok(Math.abs(c.learn.in68 - 68) < 6, 'learned holds about 68%: ' + c.learn.in68);
  assert.ok(c.learn.w68 < c.std.w68, 'learned is narrower');
  assert.ok(c.gain > 0.03, 'scores better: ' + c.gain);
});

test('ranges that are too narrow get wider, within the limits', () => {
  const pool = normals(2000, 3, 2).map((y, k) => ({ u: Math.abs(y), k }));
  const z = L.learnZ(pool, 2000);
  assert.equal(z.z68, L.LIMITS.z68[1]); assert.equal(z.z90, L.LIMITS.z90[1]);
});

test('walk-forward never uses a close that was not known yet', () => {
  // first 100 forecasts calm, then 100 wild ones: widths learned at forecast k may only use targets known by k
  const ys = [...normals(100, 5, 0.5), ...normals(100, 6, 3)];
  const rows = L.walkForward(series(ys, 5));
  const at = rows.find((r) => r.k === 100);
  assert.ok(at.zl.z68 < 0.9, 'still calm at the switch: ' + at.zl.z68);
  const pool = series(ys, 5).filter((p) => p.kt <= 100).map((p) => ({ u: Math.abs(p.y) / p.sd, k: p.k }));
  assert.deepEqual(at.zl, L.learnZ(pool, 100));
});

test('newer forecasts count more', () => {
  const old = normals(300, 8, 2).map((y, k) => ({ u: Math.abs(y), k }));
  const recent = normals(300, 9, 0.8).map((y, k) => ({ u: Math.abs(y), k: 1000 + k }));
  const z = L.learnZ([...old, ...recent], 1300);
  assert.ok(z.z68 < 0.9, String(z.z68));
});

test('take-over rules: replay first, then enough live closes, then step back only on clear evidence', () => {
  const good = { n: 200, gain: 0.04, learn: { in68: 69, in90: 90 } };
  const liveFew = { n: 6, gain: 0.05 }, liveOk = { n: 20, gain: 0.01 }, liveBad = { n: 20, gain: -0.01 }, liveWorse = { n: 20, gain: -0.05 };
  assert.equal(L.decide(good, liveFew).why, 'waiting-live');
  assert.equal(L.decide(good, liveOk).use, true);
  assert.equal(L.decide(good, liveBad).use, false);
  assert.equal(L.decide({ ...good, gain: 0.002 }, liveOk).why, 'replay-not-better');
  assert.equal(L.decide({ ...good, learn: { in68: 60, in90: 90 } }, liveOk).use, false, 'off-target coverage is refused');
  assert.equal(L.decide({ n: 10, gain: 0.2, learn: { in68: 68, in90: 90 } }, liveOk).why, 'little-history');
  const inUse = { use: true, since: '2026-12-20' };
  assert.deepEqual(L.decide(good, liveBad, inUse), { use: true, since: '2026-12-20', why: 'better' }, 'a small dip does not flip it');
  assert.equal(L.decide(good, liveWorse, inUse).use, false);
  assert.equal(L.decide({ ...good, gain: -0.01 }, liveOk, inUse).why, 'replay-worse');
});

test('interval score: a close outside costs more than the width it saves', () => {
  const inside = L.iscore(0.01, 0.02, 1, 1.75), outside = L.iscore(0.05, 0.02, 1, 1.75);
  assert.ok(outside > inside);
  assert.ok(L.iscore(0, 0.02, 0.9, 1.6) < L.iscore(0, 0.02, 1, 1.75), 'narrower is better when the close is at the centre');
});
