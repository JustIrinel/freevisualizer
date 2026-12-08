// Room details (room-features.js): defaults = the halls before v1.11, clean overrides, layouts.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  featureDefaults, normalizeRoomFeatures, resolveRoomFeatures, mergeRoomFeatures, chandelierSpots, windowSpots, drapeWidth,
} from '../public/js/room-features.js';

test('without features the halls look exactly as before', () => {
  const b = resolveRoomFeatures({ style: 'banquet', width: 26, depth: 20 });
  assert.deepEqual(b, featureDefaults('banquet'));
  assert.equal(b.chandeliers.count, 4);
  assert.deepEqual(b.windows.walls, ['left', 'right']);
  assert.equal(b.ceiling.type, 'coffered');
  assert.equal(b.drape.on, true);
  const p = resolveRoomFeatures({ style: 'plain' });
  assert.equal(p.chandeliers.count, 0);
  assert.deepEqual(p.windows.walls, []);
  assert.equal(p.ceiling.type, 'flat');
  assert.equal(p.wainscot, false);
  // The classic 4 chandeliers and the old window spacing.
  const w = 26; const d = 20;
  assert.deepEqual(chandelierSpots(w, d, 4, 2), [[-0.27 * w, -0.12 * d], [0.27 * w, -0.12 * d], [-0.27 * w, 0.25 * d], [0.27 * w, 0.25 * d]].map((p2) => p2.map((v) => Math.round(v * 1000) / 1000)));
  const old = []; for (let v = -d / 2 + 3; v <= d / 2 - 2; v += 4) old.push(v);
  assert.deepEqual(windowSpots(d, 4), old);
  assert.equal(drapeWidth(26), 12);
});

test('overrides are cleaned and clamped; junk is dropped', () => {
  assert.equal(normalizeRoomFeatures(null), null);
  assert.equal(normalizeRoomFeatures({ chandeliers: { style: 'disco' }, ceiling: { color: 'red' } }), null);
  const f = normalizeRoomFeatures({
    chandeliers: { count: 99.4, rows: 0, drop: 9, style: 'modern' },
    windows: { walls: ['back', 'roof', 'left'], spacing: 1 },
    ceiling: { type: 'tent', color: '#FFFFFF' },
    drape: { on: false },
    wallColors: { back: '#123456', left: 'blue' },
    uplight: { on: true, color: '#ff00aa' },
    wainscot: 'yes',
  });
  assert.deepEqual(f, {
    chandeliers: { count: 24, style: 'modern', rows: 1, drop: 4 },
    windows: { walls: ['left', 'back'], spacing: 2 },
    ceiling: { type: 'tent', color: '#ffffff' },
    drape: { on: false },
    wallColors: { back: '#123456' },
    uplight: { on: true, color: '#ff00aa' },
  });
  const r = resolveRoomFeatures({ style: 'banquet', features: f });
  assert.equal(r.chandeliers.count, 24);
  assert.equal(r.coves.on, true); // untouched default
  assert.equal(r.wallColors.left, null);
});

test('patches merge into what is stored', () => {
  const a = mergeRoomFeatures(null, { chandeliers: { count: 6 } });
  const b = mergeRoomFeatures(a, { chandeliers: { style: 'modern' }, uplight: { on: true } });
  assert.deepEqual(b, { chandeliers: { count: 6, style: 'modern' }, uplight: { on: true } });
  const r = resolveRoomFeatures({ style: 'banquet', features: b });
  assert.equal(r.chandeliers.rows, 2);
  assert.equal(r.chandeliers.drop, 1.25);
});

test('chandelier layouts: exact count, inside the room, rows respected', () => {
  for (const [n, rows] of [[1, 1], [3, 2], [6, 2], [9, 3], [12, 4], [24, 4]]) {
    const s = chandelierSpots(30, 20, n, rows);
    assert.equal(s.length, n, `${n} in ${rows} rows`);
    for (const [x, z] of s) { assert.ok(Math.abs(x) < 15 && Math.abs(z) < 10); }
    assert.ok(new Set(s.map((p) => p[1])).size <= rows);
  }
  assert.deepEqual(chandelierSpots(10, 10, 0, 2), []);
  // Windows stay away from the drape when asked.
  assert.ok(windowSpots(26, 3, 7).every((x) => Math.abs(x) >= 7));
});

test('a wall colour set to null goes back to the room colour', () => {
  const a = mergeRoomFeatures(null, { wallColors: { back: '#112233', left: '#445566' } });
  assert.deepEqual(mergeRoomFeatures(a, { wallColors: { back: null } }), { wallColors: { left: '#445566' } });
});
