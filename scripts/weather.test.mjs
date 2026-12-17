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

// ---------- ensembles, normals and alerts (Dec 2026) ----------
const ENS_DAYS = Array.from({ length: 16 }, (_, i) => new Date(Date.UTC(2026, 11, 17 + i)).toISOString().slice(0, 10));
// an Open-Meteo ensemble answer: ECMWF 50 members + control (15 days), GEFS 30 members + control (16 days)
// temp(model, member, dayIndex) -> F
function ensAnswer(temp) {
  return WX.CITIES.map(() => {
    const daily = { time: ENS_DAYS };
    for (const [key, suf, n, len] of [['e', 'ecmwf_ifs025_ensemble', 50, 15], ['g', 'ncep_gefs05', 30, 16]]) {
      for (let m = 0; m <= n; m++) {
        const name = m ? `temperature_2m_mean_member${String(m).padStart(2, '0')}_${suf}` : `temperature_2m_mean_${suf}`;
        daily[name] = ENS_DAYS.map((d, i) => (i < len ? temp(key, m, i) : null));
      }
    }
    return { daily };
  });
}
const TODAY = '2026-12-17';

test('ensemble: each model is read on its own, members averaged as HDD (not as temperature)', () => {
  // half the ECMWF members at 25 F, half at 75 F: mean temperature 50 F would give 15 HDD, the members give (40+0)/2 = 20
  const r = WX.ensByModel(ensAnswer((k, m) => (k === 'e' ? (m % 2 ? 25 : 75) : 40)), TODAY);
  const d = '2026-12-18';
  assert.ok(Math.abs(r.models.e[d][0] - 40 * 25 / 51) < 0.05, String(r.models.e[d][0])); // 25 of 51 members cold
  assert.equal(r.models.g[d][0], 25);
  assert.equal(r.models.e[d][2], 51); assert.equal(r.models.g[d][2], 31);
  assert.equal(r.models.e['2027-01-01'], undefined); // ECMWF ends a day earlier
  assert.equal(r.models.g['2027-01-01'][0], 25);
  assert.equal(r.models.e[TODAY], undefined); // today is not counted
});

test('ensemble: consensus weights ECMWF 60 / GFS 40 on the days both cover', () => {
  const s = WX.ensSnapshot(ensAnswer((k) => (k === 'e' ? 35 : 45)), TODAY, 0);
  assert.equal(s.src, 'ens');
  assert.equal(s.days['2026-12-18'], 0.6 * 30 + 0.4 * 20);
  assert.equal(Object.keys(s.days).length, 14);
  assert.equal(s.m.e['2026-12-18'], 30); assert.equal(s.m.g['2026-12-18'], 20);
  assert.throws(() => WX.ensByModel([{}], TODAY));
});

test('normals: 366 calendar days, colder in January than July, a cold outlook reads colder than normal', () => {
  assert.ok(WX.normalOf('2027-01-20') > 30 && WX.normalOf('2027-07-20') < 1);
  assert.equal(WX.normalOf('2028-02-29') != null, true);
  const s = WX.ensSnapshot(ensAnswer(() => 20), TODAY, 0); // 45 HDD a day, normal ~31-33
  const n = WX.vsNormal(s.days);
  assert.ok(n.pct > 30, JSON.stringify(n)); assert.equal(n.days, 14);
  assert.equal(s.p, 100);
  const warm = WX.ensSnapshot(ensAnswer(() => 50), TODAY, 0);
  assert.ok(WX.vsNormal(warm.days).pct < -40); assert.equal(warm.p, 0);
  // half the members cold, half warm: about a coin flip
  const mixed = WX.ensSnapshot(ensAnswer((k, m) => (m % 2 ? 20 : 50)), TODAY, 0);
  assert.ok(mixed.p > 35 && mixed.p < 65, String(mixed.p));
});

const T0 = Date.UTC(2026, 11, 17, 12);
const snap = (t, temp) => WX.ensSnapshot(ensAnswer(temp), TODAY, t);

test('signal never compares an ensemble with an older single-run forecast', () => {
  const det = { t: T0 - 24 * H, days: Object.fromEntries(ENS_DAYS.slice(1).map((d) => [d, 0])) };
  const s = WX.signal([det, snap(T0, () => 30)], T0);
  assert.equal(s.ready, false);
  const s2 = WX.signal([snap(T0 - 24 * H, () => 31), snap(T0, () => 30)], T0);
  assert.equal(s2.ready, true); assert.equal(s2.delta, 14); assert.match(s2.detail, /ensembles/); assert.match(s2.detail, /Vs normal/);
});

test('alert: a colder shift both ensembles agree on fires once, with models, weeks and normal', () => {
  const hist = [snap(T0 - 24 * H, () => 33), snap(T0, () => 32)]; // +1 HDD a day for 14 days
  const r = WX.alertCheck(hist, T0, {});
  assert.equal(r.alerts.length, 1);
  const a = r.alerts[0];
  assert.equal(a.kind, 'shift'); assert.equal(a.dir, 1); assert.equal(a.delta, 14); assert.equal(a.big, false);
  assert.match(a.text, /Shift colder/); assert.match(a.text, /\+14 heating degree days/); assert.match(a.text, /next 7 days \+7, after that \+7/);
  assert.match(a.text, /ECMWF ensemble \+14, GFS ensemble \+14, both agree/); assert.match(a.text, /bullish/);
  assert.doesNotMatch(a.text, /most change/); // an even change has no stand-out stretch
  // the next hourly build with the same forecast: nothing new
  const r2 = WX.alertCheck([...hist, snap(T0 + H, () => 32)], T0 + H, r.state);
  assert.equal(r2.alerts.length, 0);
  // 4 hours later another +1 a day: measured from the alerted forecast, so it fires again
  const r3 = WX.alertCheck([...hist, snap(T0 + 4 * H, () => 31)], T0 + 4 * H, r2.state);
  assert.equal(r3.alerts.length, 1); assert.match(r3.alerts[0].text, /vs the last weather alert 4 h ago/);
});

test('alert: small changes and disagreeing models stay quiet; a big move fires anyway and says they disagree', () => {
  const small = WX.alertCheck([snap(T0 - 24 * H, () => 33), snap(T0, (k, m, i) => (i % 2 ? 32.5 : 33))], T0, {});
  assert.equal(small.alerts.filter((a) => a.kind === 'shift').length, 0);
  // ECMWF +1/day colder, GFS +0.3/day warmer: consensus +0.48*14 = 6.7 < 10, quiet
  const split = WX.alertCheck([snap(T0 - 24 * H, () => 33), snap(T0, (k) => (k === 'e' ? 32 : 33.3))], T0, {});
  assert.equal(split.alerts.filter((a) => a.kind === 'shift').length, 0);
  // ECMWF +3/day, GFS -1/day: consensus +1.4/day = 19.6 (agree fails, under 2x) -> quiet
  const disagree = WX.alertCheck([snap(T0 - 24 * H, () => 33), snap(T0, (k) => (k === 'e' ? 30 : 34))], T0, {});
  assert.equal(disagree.alerts.filter((a) => a.kind === 'shift').length, 0);
  // ECMWF +4/day, GFS -1/day: consensus +2/day = 28 >= 20 -> fires, flagged
  const big = WX.alertCheck([snap(T0 - 24 * H, () => 33), snap(T0, (k) => (k === 'e' ? 29 : 34))], T0, {});
  const a = big.alerts.find((x) => x.kind === 'shift');
  assert.ok(a); assert.equal(a.big, true); assert.match(a.text, /Big shift colder/); assert.match(a.text, /disagree/);
});

test('alert: warmer shift says bearish; no alert within 3 hours of the last one', () => {
  const r = WX.alertCheck([snap(T0 - 24 * H, () => 30), snap(T0, () => 31)], T0, {});
  assert.equal(r.alerts[0].dir, -1); assert.match(r.alerts[0].text, /Shift warmer.*bearish/);
  const r2 = WX.alertCheck([snap(T0, () => 31), snap(T0 + 2 * H, () => 33)], T0 + 2 * H, r.state);
  assert.equal(r2.alerts.filter((a) => a.kind === 'shift').length, 0);
});

test('alert: colder / warmer than normal fires on crossing, with hysteresis', () => {
  // first look only records the side
  let r = WX.alertCheck([snap(T0, () => 34)], T0, {}); // ~31 HDD a day, near normal
  assert.equal(r.alerts.length, 0); assert.equal(r.state.norm, 0);
  r = WX.alertCheck([snap(T0 + H, () => 28)], T0 + H, r.state); // ~37 a day, ~+17%
  assert.equal(r.alerts.length, 1); assert.equal(r.alerts[0].kind, 'normal'); assert.match(r.alerts[0].text, /colder than normal/);
  assert.match(r.alerts[0].text, /100% chance/);
  r = WX.alertCheck([snap(T0 + 2 * H, () => 31)], T0 + 2 * H, r.state); // ~+6%: still "colder" (hysteresis)
  assert.equal(r.alerts.length, 0); assert.equal(r.state.norm, 1);
  r = WX.alertCheck([snap(T0 + 3 * H, () => 40)], T0 + 3 * H, r.state); // warmer than normal
  assert.equal(r.alerts.length, 1); assert.match(r.alerts[0].text, /warmer than normal.*bearish/);
});

test('alert: nothing from a single-run snapshot or a stale one', () => {
  const det = { t: T0, days: { '2026-12-18': 30 } };
  assert.equal(WX.alertCheck([det], T0, {}).alerts.length, 0);
  assert.equal(WX.alertCheck([snap(T0 - 7 * H, () => 20)], T0, { norm: 0 }).alerts.length, 0);
});

test('alert: names the stretch that changed most when the change is concentrated', () => {
  const r = WX.alertCheck([snap(T0 - 24 * H, () => 33), snap(T0, (k, m, i) => (i >= 8 && i <= 10 ? 28 : 33))], T0, {});
  assert.match(r.alerts[0].text, /most change 25 Dec-27 Dec/);
  assert.match(r.alerts[0].text, /next 7 days 0, after that \+15/);
});
