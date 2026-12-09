import test from 'node:test';
import assert from 'node:assert/strict';
import { priceAt, sinceMove, fadeFor, annotate } from './newsfade.mjs';

const H = 36e5, T0 = Date.parse('2026-12-08T12:00:00Z');
const px = {
  daily: [{ t: Date.parse('2026-12-07T22:00:00Z'), c: 3.47 }],
  intraday: [{ t: T0, c: 3.50 }, { t: T0 + 6 * H, c: 3.62 }, { t: T0 + 10 * H, c: 3.61 }, { t: T0 + 24 * H, c: 3.54 }]
};

test('priceAt uses the last sample at or before the time, then daily closes', () => {
  assert.equal(priceAt(px, T0 + 7 * H), 3.62);
  assert.equal(priceAt(px, T0 + 10 * H), 3.61);
  assert.equal(priceAt(px, T0 - H), 3.47);
  assert.equal(priceAt(px, Date.parse('2026-12-01T00:00:00Z')), null);
});

test('sinceMove is the change from the price at publication to the last price', () => {
  const m = sinceMove(px, 3.54, new Date(T0 + 8 * H).toISOString());
  assert.ok(Math.abs(m - (3.54 / 3.62 - 1)) < 1e-9);
  assert.equal(sinceMove(px, 3.54, 'bad date'), null);
});

test('fadeFor only fades stories the price moved clearly against', () => {
  const sigma = 0.035;
  assert.equal(fadeFor(1, 0.03, sigma), 1);           // moved with the story
  assert.equal(fadeFor(1, -0.01, sigma), 1);          // less than half a day's volatility against
  assert.equal(fadeFor(1, -0.07, sigma), 0.25);       // 2 vols against: floor
  assert.equal(fadeFor(-1, 0.10, sigma), 0.25);       // bearish story, price rallied
  const mid = fadeFor(1, -0.035 * 1.25, sigma);       // halfway between start and full
  assert.ok(mid > 0.6 && mid < 0.65, String(mid));
  assert.equal(fadeFor(0, -0.2, sigma), 1);           // neutral stories are untouched
});

test('annotate sets since and fade on the items', () => {
  const items = [
    { title: 'Colder forecasts boost prices', publishedAt: new Date(T0 + 6 * H).toISOString(), score: 1 },
    { title: 'Warm weather knocks prices lower', publishedAt: new Date(T0 + 6 * H).toISOString(), score: -1, fade: 0.1 }
  ];
  annotate(items, px, 3.54, 0.02);
  assert.equal(items[0].since, -2.2);
  assert.ok(items[0].fade < 1);
  assert.equal(items[1].since, -2.2);
  assert.equal(items[1].fade, undefined);
});
