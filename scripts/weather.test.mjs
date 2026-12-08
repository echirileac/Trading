// node --test scripts/weather.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as WX from './weather.mjs';

const DAYS = Array.from({ length: 16 }, (_, i) => `2026-12-${String(8 + i).padStart(2, '0')}`);
const answer = (temp) => WX.CITIES.map(() => ({ daily: { time: DAYS, temperature_2m_mean: DAYS.map((d, i) => temp(i)) } }));
const H = 36e5;

test('weights add up to 1', () => {
  assert.ok(Math.abs(WX.CITIES.reduce((s, c) => s + c[3], 0) - 1) < 1e-9);
});

test('heating degree days skip today and count only below 65 F', () => {
  const d = WX.hddByDate(answer((i) => (i < 8 ? 40 : 70)), '2026-12-08');
  assert.equal(d['2026-12-08'], undefined);
  assert.equal(d['2026-12-09'], 25);
  assert.equal(d['2026-12-20'], 0);
  assert.equal(Object.keys(d).length, 15);
});

test('a broken answer is refused', () => {
  assert.throws(() => WX.hddByDate([{}], '2026-12-08'));
  assert.throws(() => WX.hddByDate(answer(() => null), '2026-12-08'));
});

test('no reading until a forecast from about a day ago exists', () => {
  const t = Date.UTC(2026, 11, 8, 12);
  const hist = [{ t: t - 2 * H, days: WX.hddByDate(answer(() => 40), '2026-12-08') }, { t, days: WX.hddByDate(answer(() => 40), '2026-12-08') }];
  const s = WX.signal(hist, t);
  assert.equal(s.ready, false); assert.equal(s.value, 0);
});

test('colder than a day ago leans up, warmer leans down, same is flat', () => {
  const t = Date.UTC(2026, 11, 9, 12);
  const old = { t: t - 24 * H, days: WX.hddByDate(answer(() => 40), '2026-12-08') };
  const cold = WX.signal([old, { t, days: WX.hddByDate(answer(() => 39), '2026-12-09') }], t);
  assert.equal(cold.ready, true); assert.equal(cold.days, 14); assert.equal(cold.delta, 14); assert.ok(cold.value > 0.75);
  const warm = WX.signal([old, { t, days: WX.hddByDate(answer(() => 41), '2026-12-09') }], t);
  assert.ok(warm.value < -0.75);
  const same = WX.signal([old, { t, days: WX.hddByDate(answer(() => 40), '2026-12-09') }], t);
  assert.equal(same.value, 0); assert.match(same.detail, /about the same/);
});

test('a stale latest forecast is not used', () => {
  const t = Date.UTC(2026, 11, 9, 12);
  const days = WX.hddByDate(answer(() => 40), '2026-12-08');
  assert.equal(WX.signal([{ t: t - 30 * H, days }, { t: t - 7 * H, days }], t).ready, false);
});

test('history keeps hourly snapshots for two days, and a quick second read replaces the last one', () => {
  const t0 = Date.UTC(2026, 11, 8), days = { '2026-12-09': 1 };
  let h = [];
  for (let m = 0; m <= 60 * 60; m += 60) h = WX.addSnapshot(h, { t: t0 + m * 60e3, days });
  assert.ok(h.length >= 48 && h.length <= 50, String(h.length));
  assert.ok(h.at(-1).t - h[0].t <= WX.KEEP_H * H);
  const b = WX.baseline(h, h.at(-1).t);
  assert.ok(Math.abs(h.at(-1).t - b.t - 24 * H) <= 60 * 60e3);
  const n = h.length, h2 = WX.addSnapshot(h, { t: h.at(-1).t + 5 * 60e3, days });
  assert.equal(h2.at(-2).t, h.at(-2).t); assert.equal(h2.at(-1).t, h.at(-1).t + 5 * 60e3); assert.ok(h2.length <= n);
});
