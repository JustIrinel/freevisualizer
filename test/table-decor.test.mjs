// Table decor (table-decor.js): defaults, clean overrides, merges, place settings, head table seats.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DECOR_DEFAULTS, normalizeDecor, resolveDecor, mergeDecor, decorKey, placeSettingSpots, headTableSeats } from '../public/js/table-decor.js';
import { runTool } from '../public/js/assistant.js';
import { weddingProject } from '../public/js/project.js';
import { chairCount } from '../public/js/guest-layout.js';

const require = createRequire(import.meta.url);
const server = require('../server/assistant.js');

test('defaults and clean overrides', () => {
  assert.deepEqual(resolveDecor(null), { ...DECOR_DEFAULTS });
  assert.equal(normalizeDecor({ chairs: 'throne', cloth: 'red' }), null);
  assert.deepEqual(normalizeDecor({ chairs: 'cover', sash: '#AA00CC', overlay: null, centerpiece: 'low', tableware: false, junk: 1 }),
    { chairs: 'cover', sash: '#aa00cc', overlay: null, centerpiece: 'low', tableware: false });
  const d = resolveDecor({ chairs: 'cover' });
  assert.equal(d.chairs, 'cover');
  assert.equal(d.centerpiece, 'tall');
});

test('patches merge; values equal to the default are dropped; null overlay removes it', () => {
  const a = mergeDecor(null, { chairs: 'cover', overlay: '#c9a7a0' });
  assert.deepEqual(a, { chairs: 'cover', overlay: '#c9a7a0' });
  const b = mergeDecor(a, { overlay: null, chairs: 'chiavari-gold' });
  assert.equal(b, null);
  assert.notEqual(decorKey(a), decorKey(null));
  assert.equal(decorKey({ chairs: 'chiavari-gold' }), decorKey(null));
});

test('a place setting in front of every chair, inside the table', () => {
  for (const d of [1.2, 1.6, 1.8, 2.4]) {
    const n = chairCount(d);
    const s = placeSettingSpots(d, n);
    assert.equal(s.length, n);
    for (const p of s) assert.ok(Math.hypot(p.x, p.z) < d / 2 - 0.15);
  }
  const xs = headTableSeats(4);
  assert.ok(xs.length >= 4 && xs.every((x) => Math.abs(x) < 2));
  assert.ok(Math.abs(xs[0] + xs[xs.length - 1]) < 1e-9);
});

test('assistant: set_decor changes the decor, get_scene reports it, bad values are refused', async () => {
  const project = weddingProject();
  const calls = [];
  const app = {
    project, builtins: [], profilesById: {}, vis: {}, profile: () => ({ channels: [], kind: 'par', name: 'x' }),
    updateDecor(patch) { calls.push(patch); project.decor = patch === null ? undefined : mergeDecor(project.decor, patch) || undefined; },
  };
  const r = await runTool(app, 'set_decor', { chairs: 'cover', sash: '#b07a8c', centerpiece: 'candelabra' });
  assert.equal(r.decor.chairs, 'cover');
  assert.equal(r.decor.sash, '#b07a8c');
  const scene = await runTool(app, 'get_scene', {});
  assert.equal(scene.decor.centerpiece, 'candelabra');
  await assert.rejects(runTool(app, 'set_decor', { chairs: 'throne' }), /chairs must be/);
  await assert.rejects(runTool(app, 'set_decor', {}), /Nothing to change/);
  await runTool(app, 'set_decor', { reset: true });
  assert.equal(calls.at(-1), null);
  const schema = server.TOOLS.find((t) => t.name === 'set_decor');
  assert.ok(schema && schema.input_schema.properties.chairs.enum.includes('cover'));
});
