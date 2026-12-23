// Unit tests for the Intelligent Audio pure logic (A0–A6): `pnpm test`.
// Fixtures are real engine steps (lib/fixtures/steps.json). No AudioContext is needed: playback is not tested here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AlarmTracker, MAX_ACTIONS } from './alarmPolicy.ts';
import { AUDIO_DEFAULTS, applyProfile, categoryGain, sanitizeAudioPrefs, sliderGain } from './prefs.ts';
import { acousticSnapshot, rainBand, runNorms } from './snapshot.ts';
import { planLoops, MAX_LOOPS } from './mixPlan.ts';
import { ecef, panGain } from './spatial.ts';
import { chunks, speakable } from './speakable.ts';
import { ALARM, duration, RECOVERY } from './patterns.ts';
import { alarmAnnouncement } from './announce.ts';
import type { AlarmRef } from '../audioEvents.ts';
import type { Step } from '../types.ts';

const fixtures: Record<string, Step> = JSON.parse(readFileSync(new URL('../fixtures/steps.json', import.meta.url), 'utf8'));
const steps = Object.values(fixtures);

const alarm = (id: string, detected: number, severity: AlarmRef['severity'] = 'major', extra: Partial<AlarmRef> = {}): AlarmRef => ({
  anomaly_id: id, run_id: 'r', severity, asset_code: 'HG001-P4-MZN001', category: 'leak', phase_id: 4, detected_step: detected, end_step: detected + 5, ...extra,
});
const adv = (t: AlarmTracker, from: number, to: number, alarms: AlarmRef[], o: Partial<Parameters<AlarmTracker['advance']>[0]> = {}) =>
  t.advance({ scopeKey: 'p|v|r', session: 0, from, to, origin: 'playback', playing: true, alarms, ...o });

test('alarms sound only on forward playback at the detection hour, once per session', () => {
  const t = new AlarmTracker();
  const a = [alarm('a', 5)];
  assert.deepEqual(adv(t, 3, 4, a), []);
  const r = adv(t, 4, 5, a);
  assert.equal(r.length, 1); assert.equal(r[0].kind, 'raise');
  assert.deepEqual(adv(t, 4, 5, a), [], 'repeat of the same hour does not sound again');
  assert.deepEqual(adv(t, 5, 4, a, { origin: 'seek' }), [], 'backward seek is silent');
  assert.deepEqual(adv(t, 4, 5, a), [], 'dedup survives a backward seek');
});

test('a detection at hour 0 sounds when playback starts from hour 0', () => {
  assert.equal(adv(new AlarmTracker(), 0, 1, [alarm('a', 0)]).length, 1);
  assert.deepEqual(adv(new AlarmTracker(), 1, 2, [alarm('a', 0)]), []);
});

test('seek, loop, presentation and paused steps never replay history', () => {
  for (const origin of ['seek', 'loop', 'presentation', 'replay'] as const) assert.deepEqual(adv(new AlarmTracker(), 4, 5, [alarm('a', 5)], { origin }), [], origin);
  assert.deepEqual(adv(new AlarmTracker(), 4, 5, [alarm('a', 5)], { playing: false }), []);
  assert.deepEqual(adv(new AlarmTracker(), 0, 30, [alarm('a', 5)]), [], 'a long jump is treated as a seek');
});

test('explicit replay (new session) clears dedup; a new scope clears announcements', () => {
  const t = new AlarmTracker();
  const a = [alarm('a', 5)];
  assert.equal(adv(t, 4, 5, a).length, 1);
  assert.equal(adv(t, 4, 5, a, { session: 1 }).length, 1);
  assert.equal(adv(t, 4, 5, a, { scopeKey: 'p|v|other', session: 1 }).length, 1);
});

test('skipped interval is coalesced: bounded, highest severity first', () => {
  const t = new AlarmTracker();
  const many = [alarm('m1', 3, 'minor', { asset_code: 'A1' }), alarm('c', 4, 'critical', { asset_code: 'A2' }), alarm('m2', 5, 'moderate', { asset_code: 'A3' }),
    alarm('j', 5, 'major', { asset_code: 'A4' }), alarm('m3', 6, 'minor', { asset_code: 'A5' })];
  const r = adv(t, 2, 6, many);
  assert.ok(r.length <= MAX_ACTIONS);
  assert.equal(r[0].alarm.severity, 'critical');
  const first = r[0]; assert.ok(first.kind === 'raise' && first.coalesced === 2);
});

test('escalation on higher severity for the same asset and category; recovery after the detector end_step', () => {
  const t = new AlarmTracker();
  adv(t, 4, 5, [alarm('a', 5, 'moderate', { end_step: 6 })]);
  const up = adv(t, 6, 7, [alarm('a', 5, 'moderate', { end_step: 6 }), alarm('b', 7, 'critical', { end_step: 9 })]);
  assert.ok(up.some(x => x.kind === 'escalate' && x.from === 'moderate'));
  // a (end 6) ended but b is still active on the same asset: no recovery yet
  assert.ok(!up.some(x => x.kind === 'recover'));
  const rec = adv(t, 9, 10, [alarm('a', 5, 'moderate', { end_step: 6 }), alarm('b', 7, 'critical', { end_step: 9 })]);
  assert.ok(rec.some(x => x.kind === 'recover' && x.alarm.anomaly_id === 'b'));
});

test('acknowledged alarms do not recover-chime and are excluded from the critical repeat', () => {
  const t = new AlarmTracker();
  adv(t, 4, 5, [alarm('c', 5, 'critical', { end_step: 8 })]);
  assert.equal(t.activeCritical(6).length, 1);
  t.acknowledge('c');
  assert.equal(t.activeCritical(6).length, 0);
  assert.deepEqual(adv(t, 8, 9, [alarm('c', 5, 'critical', { end_step: 8 })]), []);
});

test('preferences: defaults, validation, profiles and perceptual gain', () => {
  const d = sanitizeAudioPrefs(null);
  assert.deepEqual(d, AUDIO_DEFAULTS);
  assert.equal(d.master, 60); assert.equal(d.categories.alarms.volume, 80); assert.equal(d.categories.environment.volume, 35);
  const bad = sanitizeAudioPrefs({ master: 400, categories: { alarms: { on: 'yes', volume: -5 } }, profile: 'loud', rate: 9, voiceURI: 3 });
  assert.equal(bad.master, 100); assert.equal(bad.categories.alarms.volume, 0); assert.equal(bad.categories.alarms.on, true);
  assert.equal(bad.profile, 'immersive'); assert.equal(bad.rate, 1.6); assert.equal(bad.voiceURI, null);
  const control = applyProfile(d, 'control');
  assert.equal(control.categories.environment.on, false); assert.equal(control.categories.alarms.on, true);
  assert.equal(control.categories.environment.volume, 35, 'profiles keep volumes');
  assert.equal(categoryGain(applyProfile(d, 'silent'), 'alarms'), 0);
  assert.equal(sliderGain(50), 0.25); assert.ok(categoryGain(d, 'alarms') <= 1);
  assert.equal(JSON.stringify(sanitizeAudioPrefs(d)).includes('enabled'), false, 'enabled state is never persisted');
});

test('acoustic snapshot: rain bands, wind unsupported, bounded levels', () => {
  assert.equal(rainBand(0), 'none'); assert.equal(rainBand(1), 'light'); assert.equal(rainBand(5), 'moderate'); assert.equal(rainBand(12), 'heavy');
  const norms = runNorms(steps);
  for (const s of steps) {
    const a = acousticSnapshot('r', s, norms);
    assert.equal(a.wind, null);
    for (const v of [a.spill, a.penstock, a.inverter, a.distributionPumping, a.delivery, a.tankRelease]) assert.ok(v >= 0 && v <= 1);
    if (!(s.rainfall_mm > 0)) assert.equal(a.rain?.band, 'none');
    if (s.solar_ac_w === 0) assert.equal(a.inverter, 0, 'no inverter hum at zero AC output');
  }
});

test('mix plan: silent when paused/hidden; DR-001 pumps only with served power; outage silences transformers', () => {
  const norms = runNorms(steps);
  const outage = acousticSnapshot('r', fixtures.grid_outage, norms);
  assert.deepEqual(planLoops(outage, { screen: 'overview', playing: false, visible: true }), []);
  assert.deepEqual(planLoops(outage, { screen: 'overview', playing: true, visible: false }), []);
  // Grid outage = safe shutdown without islanding: every transformer is de-energised, not only the main one.
  assert.ok(outage.transformers.every(t => !t.energised), 'all transformers silent during a grid outage');
  assert.ok(!planLoops(outage, { screen: 'electrical', playing: true, visible: true }).some(l => l.id.startsWith('transformer:')));
  for (const s of steps) {
    const snap = acousticSnapshot('r', s, norms);
    const plan = planLoops(snap, { screen: 'overview', playing: true, visible: true });
    assert.ok(plan.length <= MAX_LOOPS);
    if (!((s.distribution_pumping_w ?? 0) > 0)) assert.ok(!plan.some(l => l.id === 'pump:distribution'), 'DR-001: no distribution pump sound without served power');
    if (!(s.pump_flow_m3_s > 0)) assert.ok(!plan.some(l => l.id.startsWith('pump:HG001')), 'no return pump sound without return flow');
    if (!(s.upper_spill_m3 + s.lower_spill_m3 > 0)) assert.ok(!plan.some(l => l.kind === 'spill'));
    for (const t of snap.transformers) if (!t.energised) assert.ok(!plan.some(l => l.id === `transformer:${t.code}`));
  }
  // DR-002: delivery water may sound with every pump stopped
  const tankFed = { ...acousticSnapshot('r', fixtures.grid_outage, norms), returnPumps: [], distributionPumping: 0, delivery: 0.6, tankRelease: 0.5 };
  const plan = planLoops(tankFed, { screen: 'water', playing: true, visible: true });
  assert.ok(plan.some(l => l.kind === 'delivery') && plan.some(l => l.kind === 'tank') && !plan.some(l => l.kind === 'pump'));
  // screen weighting: the analytical screens of other phases mute equipment
  assert.ok(!planLoops(tankFed, { screen: 'ai', playing: true, visible: true }).some(l => l.category === 'equipment'));
});

test('spatial: metres from geodesy, pan follows the right vector, gain bounded', () => {
  const a = ecef(77, 12, 0), b = ecef(77.01, 12, 0);
  const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  assert.ok(Math.abs(d - 1088) < 15, `0.01° of longitude at 12° N ≈ 1.09 km, got ${d}`);
  const l = { position: [0, 0, 0] as [number, number, number], right: [1, 0, 0] as [number, number, number] };
  assert.equal(panGain(l, [10, 0, 0], 5, 100).pan, 1);
  assert.equal(panGain(l, [-10, 0, 0], 5, 100).pan, -1);
  assert.equal(panGain(l, [0, 0, -3], 5, 100).gain, 1);
  const far = panGain(l, [0, 0, -1000], 5, 100);
  assert.ok(far.gain > 0 && far.gain <= 0.1);
});

test('speech text: markdown stripped, units expanded, long text chunked', () => {
  const t = speakable('## Result\n- **Hydro** 6.00 MW · flow 13.4 m³/s at `HG001-P2-TRB001` (92 %)\n```json\n{"x":1}\n```');
  assert.ok(!/[#*`]/.test(t));
  assert.match(t, /megawatts/); assert.match(t, /cubic metres per second/); assert.match(t, /92 percent/); assert.match(t, /phase 2 T R B 1/);
  assert.match(t, /code omitted/);
  const parts = chunks('A. '.repeat(200) + 'x'.repeat(500));
  assert.ok(parts.every(p => p.length <= 220));
});

test('patterns and announcements: severities distinct and bounded, recovery two tones, no invented values', () => {
  const sig = (n: typeof ALARM.minor) => n.map(x => `${x.f}:${x.type ?? 'sine'}`).join();
  const all = Object.values(ALARM).map(sig);
  assert.equal(new Set(all).size, 4);
  for (const n of Object.values(ALARM)) assert.ok(duration(n) < 1.5, 'no long continuous siren');
  assert.equal(RECOVERY.length, 2); assert.ok(RECOVERY[1].f > RECOVERY[0].f);
  const text = alarmAnnouncement(alarm('a', 20, 'critical'), 'raise');
  assert.match(text, /Critical alarm: suspected leak at phase 4, M Z N 1, detected at simulated hour 21/);
  assert.ok(!/\d+(\.\d+)? ?(MW|m³)/.test(text));
});
