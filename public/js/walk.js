// "🚶 Plimbare": walk through the hall at a guest's eye height. Pure maths (no Three.js), tested in
// Node: what is in the way (tables with their chairs, the head table, the DJ booth, speakers,
// stands, walls), how a step slides along it, and where the walk starts (the dance floor).
import { CHAIR_OFFSET } from './guest-layout.js';

export const EYE_HEIGHT = 1.62;
export const WALKER_RADIUS = 0.25;
export const WALK_SPEED = 1.4; // m/s, a calm walk
export const RUN_SPEED = 3.2;

const deg = (v) => ((Number(v) || 0) * Math.PI) / 180;
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

/** A box obstacle: centre, half sizes and the rotation about y (radians). */
function box(x, z, hw, hd, rot = 0) {
  return { kind: 'box', x, z, hw, hd, c: Math.cos(rot), s: Math.sin(rot) };
}
const circle = (x, z, r) => ({ kind: 'circle', x, z, r });

/** Offset (lx, lz) in a prop's local frame → world, for a prop turned by `rot` about y. */
function local(p, rot, lx, lz) {
  const c = Math.cos(rot); const s = Math.sin(rot);
  // Three.js: rotation about y maps local (x, z) to (x c + z s, -x s + z c).
  return [p.x + lx * c + lz * s, p.z - lx * s + lz * c];
}

/** What stands in the way, from the project's props and room. */
export function walkObstacles(props, room) {
  const list = [];
  for (const pr of props || []) {
    const p = pr.position || { x: 0, y: 0, z: 0 };
    if ((p.y || 0) > 1.9) continue; // overhead: truss, mirror ball
    const q = pr.params || {};
    const rot = deg(pr.rotation && pr.rotation.y);
    switch (pr.type) {
      case 'table': list.push(circle(p.x, p.z, num(q.diameter, 1.6) / 2 + CHAIR_OFFSET + 0.22)); break;
      case 'headtable': {
        const w = num(q.width, 4); const d = num(q.depth, 0.9);
        // The couple's chairs are behind the table (-z).
        const [cx, cz] = local(p, rot, 0, -0.3);
        list.push(box(cx, cz, w / 2 + 0.1, d / 2 + 0.4, rot));
        break;
      }
      case 'booth': {
        const w = num(q.width, 2); const d = num(q.depth, 0.7);
        const [cx, cz] = local(p, rot, 0, -0.3); // the DJ stands behind it
        list.push(box(cx, cz, w / 2 + 0.05, d / 2 + 0.35, rot));
        break;
      }
      case 'speaker': case 'sub': case 'case': case 'platform':
        list.push(box(p.x, p.z, num(q.width, 0.6) / 2, num(q.depth, 0.5) / 2, rot));
        break;
      case 'screen': case 'wall':
        list.push(box(p.x, p.z, num(q.width, 3) / 2, 0.12, rot));
        break;
      case 'column': list.push(circle(p.x, p.z, 0.35)); break;
      case 'totem': list.push(circle(p.x, p.z, Math.max(0.3, num(q.plate, 0.5) * 0.6))); break;
      case 'tripod': list.push(circle(p.x, p.z, Math.max(0.35, num(q.legs, 1.2) * 0.35))); break;
      case 'speakerstand': list.push(circle(p.x, p.z, 0.4)); break;
      default: break; // dance floor, guests (you can squeeze between the dancers)
    }
  }
  const w = num(room && room.width, 24); const d = num(room && room.depth, 20);
  const bounds = { minX: -w / 2 + 0.3, maxX: w / 2 - 0.3, minZ: -d / 2 + 0.3, maxZ: d / 2 - 0.3 };
  return { list, bounds };
}

/** Push a point out of one obstacle (radius r around the walker). Returns true when it moved. */
function pushOut(pos, o, r) {
  if (o.kind === 'circle') {
    const dx = pos.x - o.x; const dz = pos.z - o.z;
    const dist = Math.hypot(dx, dz); const min = o.r + r;
    if (dist >= min) return false;
    const k = dist > 1e-6 ? min / dist : 0;
    if (k) { pos.x = o.x + dx * k; pos.z = o.z + dz * k; } else pos.x = o.x + min;
    return true;
  }
  // Box: to local frame (inverse rotation), clamp, back.
  const dx = pos.x - o.x; const dz = pos.z - o.z;
  const lx = dx * o.c - dz * o.s; const lz = dx * o.s + dz * o.c;
  const cx = Math.max(-o.hw, Math.min(o.hw, lx)); const cz = Math.max(-o.hd, Math.min(o.hd, lz));
  const ex = lx - cx; const ez = lz - cz;
  const dist = Math.hypot(ex, ez);
  if (dist >= r) return false;
  let nx; let nz;
  if (dist > 1e-6) { nx = cx + (ex / dist) * r; nz = cz + (ez / dist) * r; } else {
    // Inside: leave by the nearest side.
    const gaps = [[o.hw - lx, 1, 0], [lx + o.hw, -1, 0], [o.hd - lz, 0, 1], [lz + o.hd, 0, -1]].sort((a, b) => a[0] - b[0]);
    const [, sx, sz] = gaps[0];
    nx = sx ? sx * (o.hw + r) : lx; nz = sz ? sz * (o.hd + r) : lz;
  }
  pos.x = o.x + nx * o.c + nz * o.s;
  pos.z = o.z - nx * o.s + nz * o.c;
  return true;
}

/** Keep a point free of every obstacle and inside the walls. */
export function resolvePosition(pos, obstacles, r = WALKER_RADIUS) {
  const out = { x: pos.x, z: pos.z };
  for (let it = 0; it < 4; it++) {
    let moved = false;
    for (const o of obstacles.list) moved = pushOut(out, o, r) || moved;
    const b = obstacles.bounds;
    out.x = Math.max(b.minX, Math.min(b.maxX, out.x));
    out.z = Math.max(b.minZ, Math.min(b.maxZ, out.z));
    if (!moved) break;
  }
  return out;
}

/** One step (dx, dz in metres): slides along tables and walls instead of stopping dead. */
export function moveWalker(pos, dx, dz, obstacles, r = WALKER_RADIUS) {
  const len = Math.hypot(dx, dz);
  const steps = Math.max(1, Math.ceil(len / 0.1)); // never jump through a thin obstacle
  let p = { x: pos.x, z: pos.z };
  for (let i = 0; i < steps; i++) p = resolvePosition({ x: p.x + dx / steps, z: p.z + dz / steps }, obstacles, r);
  return p;
}

/** Look direction (yaw: 0 = towards -z, the DJ) from a point towards a target. */
export function yawTowards(from, to) {
  return Math.atan2(-(to.x - from.x), -(to.z - from.z));
}

/**
 * Named spots to start from: the dance floor (facing the DJ), the head table (from the guests'
 * side), a guest table, the entrance (front of the room, looking at the DJ). The first is the default.
 */
export function walkSpots(props, room) {
  const obstacles = walkObstacles(props, room);
  const booth = (props || []).find((p) => p.type === 'booth');
  const dj = booth ? booth.position : { x: 0, z: -num(room && room.depth, 20) / 2 };
  const spots = [];
  const add = (id, x, z, look) => {
    const pos = resolvePosition({ x, z }, obstacles);
    spots.push({ id, x: pos.x, z: pos.z, yaw: yawTowards(pos, look) });
  };
  const floor = (props || []).find((p) => p.type === 'dancefloor');
  if (floor) add('dancefloor', floor.position.x, floor.position.z + num(floor.params && floor.params.depth, 7) * 0.15, dj);
  const head = (props || []).find((p) => p.type === 'headtable');
  if (head) {
    const rot = deg(head.rotation && head.rotation.y);
    const [x, z] = local(head.position, rot, 0, num(head.params && head.params.depth, 0.9) / 2 + 2.2);
    add('headtable', x, z, head.position);
  }
  const table = (props || []).find((p) => p.type === 'table');
  if (table) {
    const r = num(table.params && table.params.diameter, 1.6) / 2 + CHAIR_OFFSET;
    // A seat on the side of the table that faces the DJ.
    const a = Math.atan2(dj.z - table.position.z, dj.x - table.position.x) + Math.PI;
    add('table', table.position.x + Math.cos(a) * r, table.position.z + Math.sin(a) * r, dj);
  }
  add('entrance', 0, num(room && room.depth, 20) / 2 - 1.2, dj);
  if (!floor) spots.unshift(spots.pop());
  return spots;
}
