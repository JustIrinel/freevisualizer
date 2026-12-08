// „Show de noapte” look, the haze settings in projects and the haze quality presets.
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.document ??= { documentElement: {}, createElement: () => ({ style: {}, getContext: () => null }) };

const { nightShowPatch, nightShowScene, NIGHT_SHOW } = await import('../public/js/night-show.js');
const { defaultSettings, normalizeProject } = await import('../public/js/project.js');
const { QUALITY, QUALITY_LEVELS } = await import('../public/js/quality.js');

test('night show: on applies the look, off restores the previous view', () => {
  const s = { ...defaultSettings(), houseLight: 0.45, haze: 0.3, bloom: 1.4, workLights: true };
  const on = nightShowPatch(s, true);
  assert.equal(on.nightShow, true);
  assert.equal(on.houseLight, 0);
  assert.equal(on.workLights, false);
  assert.equal(on.haze, NIGHT_SHOW.haze);
  assert.ok(on.bloom < s.bloom);
  Object.assign(s, on);
  assert.deepEqual(nightShowPatch(s, true), {}, 'already on: nothing to do');
  // Survives a save / load (plain JSON).
  const saved = JSON.parse(JSON.stringify(normalizeProject({ settings: s }).settings));
  assert.equal(saved.nightShow, true);
  const off = nightShowPatch(saved, false);
  Object.assign(saved, off);
  assert.equal(saved.nightShow, false);
  assert.equal(saved.houseLight, 0.45);
  assert.equal(saved.haze, 0.3);
  assert.equal(saved.bloom, 1.4);
  assert.equal(saved.workLights, true);
  assert.equal(saved.nightShowPrev, null);
  assert.deepEqual(nightShowPatch(saved, false), {}, 'already off: nothing to do');
});

test('night show never raises a bloom that is already low', () => {
  assert.equal(nightShowPatch({ bloom: 0.2 }, true).bloom, 0.2);
});

test('night show scene: darker ambient, smaller halos', () => {
  const on = nightShowScene(true);
  const off = nightShowScene(false);
  assert.ok(on.ambient < off.ambient && on.environment < off.environment && on.background < off.background);
  assert.ok(on.bloomRadius < off.bloomRadius && on.bloomThreshold > off.bloomThreshold);
});

test('haze settings have defaults and persist', () => {
  const d = defaultSettings();
  assert.equal(d.hazeUniformity, 0.5);
  assert.equal(d.airMotion, 0.3);
  assert.equal(d.nightShow, false);
  const p = normalizeProject({ settings: { haze: 0.8, hazeUniformity: 0.1, airMotion: 0.9 } });
  assert.equal(p.settings.hazeUniformity, 0.1);
  assert.equal(p.settings.airMotion, 0.9);
  assert.equal(normalizeProject({}).settings.hazeUniformity, 0.5);
});

test('haze quality: Scăzută stays cheap, more samples on better presets', () => {
  assert.equal(QUALITY.low.hazeNoise, false);
  for (const k of ['medium', 'high', 'clip']) assert.equal(QUALITY[k].hazeNoise, true);
  const samples = QUALITY_LEVELS.map((k) => QUALITY[k].beamSamples);
  for (let i = 1; i < samples.length; i++) assert.ok(samples[i] >= samples[i - 1], `${samples}`);
  assert.equal(QUALITY.low.cellBeams, false);
  assert.equal(QUALITY.high.cellBeams, true);
});
