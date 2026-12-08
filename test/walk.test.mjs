// "🚶 Plimbare" (walk.js): obstacles, sliding steps, start spots.
import test from 'node:test';
import assert from 'node:assert/strict';
import { walkObstacles, moveWalker, resolvePosition, walkSpots, yawTowards, WALKER_RADIUS } from '../public/js/walk.js';
import { weddingProject } from '../public/js/project.js';

const room = { width: 20, depth: 16 };
const table = { type: 'table', position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, params: { diameter: 1.6 } };

test('you cannot walk through a table with its chairs, you slide past it', () => {
  const obs = walkObstacles([table], room);
  const r = obs.list[0].r + WALKER_RADIUS;
  // Straight at the table: stops at its edge.
  const p = moveWalker({ x: 0, z: 4 }, 0, -4, obs);
  assert.ok(Math.abs(Math.hypot(p.x, p.z) - r) < 1e-6, JSON.stringify(p));
  // A little to the side: slides round it and keeps going.
  const q = moveWalker({ x: 0.3, z: 4 }, 0, -8, obs);
  assert.ok(q.z < -1.5 && Math.hypot(q.x, q.z) >= r - 1e-6, JSON.stringify(q));
});

test('walls and turned boxes hold', () => {
  const obs = walkObstacles([{ type: 'headtable', position: { x: 5, y: 0, z: 0 }, rotation: { x: 0, y: 90, z: 0 }, params: { width: 4, depth: 0.9 } }], room);
  const wall = moveWalker({ x: 0, z: 0 }, 50, 0, { list: [], bounds: obs.bounds });
  assert.equal(wall.x, 10 - 0.3);
  // Turned 90°: the 4 m table runs along z; walking along x at z = 1.5 hits it.
  const hit = moveWalker({ x: 2, z: 1.5 }, 6, 0, obs);
  assert.ok(hit.x < 5, JSON.stringify(hit));
  // Walking along x at z = 3 passes beside it.
  const pass = moveWalker({ x: 2, z: 3 }, 6, 0, obs);
  assert.ok(pass.x > 7.9, JSON.stringify(pass));
  // Overhead props do not block.
  assert.equal(walkObstacles([{ type: 'truss', position: { x: 0, y: 3.5, z: 0 }, params: {} }], room).list.length, 0);
});

test('a point inside an obstacle is pushed out', () => {
  const obs = walkObstacles([table], room);
  const p = resolvePosition({ x: 0.1, z: 0.1 }, obs);
  assert.ok(Math.hypot(p.x, p.z) >= obs.list[0].r + WALKER_RADIUS - 1e-6);
});

test('the walk starts on the dance floor, looking at the DJ, and every spot is free', () => {
  const p = weddingProject();
  const spots = walkSpots(p.props, p.room);
  assert.equal(spots[0].id, 'dancefloor');
  assert.ok(spots.some((s) => s.id === 'headtable') && spots.some((s) => s.id === 'table'));
  const obs = walkObstacles(p.props, p.room);
  for (const s of spots) {
    const q = resolvePosition(s, obs);
    assert.ok(Math.hypot(q.x - s.x, q.z - s.z) < 1e-6, s.id);
  }
  const booth = p.props.find((x) => x.type === 'booth');
  assert.ok(Math.abs(spots[0].yaw - yawTowards(spots[0], booth.position)) < 1e-9);
  assert.equal(yawTowards({ x: 0, z: 0 }, { x: 0, z: -5 }) + 0, 0);
});
