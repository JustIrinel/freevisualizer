import test from 'node:test';
import assert from 'node:assert';
import { beamHit, describeBeam, presetTargets } from '../public/js/aim-tools.js';

const room = { width: 24, depth: 20, height: 6 };
const norm = (v) => { const l = Math.hypot(v.x, v.y, v.z); return { x: v.x / l, y: v.y / l, z: v.z / l }; };

test('beam 35° down towards the guests lands on the floor at the right distance', () => {
  const a = (35 * Math.PI) / 180;
  const origin = { x: 0, y: 3, z: -9 };
  const d = describeBeam(origin, { x: 0, y: -Math.sin(a), z: Math.cos(a) }, 15, room);
  assert.strictEqual(Math.round(d.downDeg), 35);
  assert.strictEqual(d.towards, 'spre public');
  assert.strictEqual(d.hit.surface, 'floor');
  const run = 3 / Math.tan(a);
  assert.ok(Math.abs(d.hit.point.z - (-9 + run)) < 1e-6);
  assert.match(d.text, /35° în jos, spre public · atinge podeaua la 4,3 m · cerc de lumină ⌀ 1,4 m \(alungit 2,4 m\)/);
});

test('straight down, walls, ceiling', () => {
  const down = describeBeam({ x: 1, y: 4, z: 0 }, { x: 0, y: -1, z: 0 }, 10, room);
  assert.match(down.text, /^drept în jos · atinge podeaua chiar dedesubt · cerc de lumină ⌀ 0,7 m$/);
  const back = beamHit({ x: 0, y: 3, z: 0 }, { x: 0, y: 0, z: -1 }, room);
  assert.deepStrictEqual([back.surface, back.distance], ['back', 10]);
  const up = describeBeam({ x: 0, y: 1, z: 0 }, norm({ x: 1, y: 2, z: 0 }), 10, room);
  assert.match(up.text, /în sus, spre dreapta · atinge tavanul/);
});

test('presets: dance floor, fan, crossed', () => {
  const pos = [{ x: 2, y: 3, z: -9 }, { x: -2, y: 3, z: -9 }, { x: 0, y: 3, z: -9 }];
  const area = { x: 0, z: -3.5, width: 8, depth: 7 };
  assert.ok(presetTargets('floor', pos, area).every((p) => p.x === 0 && p.z === -3.5));
  const fan = presetTargets('fan', pos, area).map((p) => p.x);
  assert.deepStrictEqual(fan, [3.2, -3.2, 0]);
  const cross = presetTargets('cross', pos, area).map((p) => p.x);
  assert.deepStrictEqual(cross, [-3.2, 3.2, 0]);
});
