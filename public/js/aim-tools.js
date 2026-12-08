// Aim tools: where a beam lands, said in words ("35° în jos, spre public, atinge podeaua la 4,2 m"),
// and quick aiming presets for a group (dance floor, fan, crossed).
// Pure module (no Three.js, no DOM). Room: centred on the origin, floor at y = 0,
// stage / back wall at -Z, guests towards +Z.
import { tr } from './i18n.js';

const R2D = 180 / Math.PI;
const fmt = (v) => (Math.round(v * 10) / 10).toLocaleString('ro-RO', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** First room surface hit by a ray: { surface, point, distance } or null. */
export function beamHit(origin, dir, room) {
  const W = (room && room.width) || 24; const D = (room && room.depth) || 20; const H = (room && room.height) || 6;
  const planes = [
    ['floor', 'y', 0], ['ceiling', 'y', H],
    ['left', 'x', -W / 2], ['right', 'x', W / 2],
    ['back', 'z', -D / 2], ['front', 'z', D / 2],
  ];
  let best = null;
  for (const [surface, axis, value] of planes) {
    const d = dir[axis];
    if (Math.abs(d) < 1e-9) continue;
    const t = (value - origin[axis]) / d;
    if (!(t > 1e-4) || (best && t >= best.distance)) continue;
    const point = { x: origin.x + dir.x * t, y: origin.y + dir.y * t, z: origin.z + dir.z * t };
    // Inside the room's other bounds.
    if (point.x < -W / 2 - 1e-6 || point.x > W / 2 + 1e-6 || point.z < -D / 2 - 1e-6 || point.z > D / 2 + 1e-6 || point.y < -1e-6 || point.y > H + 1e-6) continue;
    best = { surface, point, distance: t };
  }
  return best;
}

/**
 * Beam in words. dir must be a unit vector.
 * @returns {{ downDeg, towards, hit, spot, text }} spot = diameter (m) of the light circle
 *   across the beam where it lands, and its length on the surface for oblique beams.
 */
export function describeBeam(origin, dir, beamAngleDeg, room) {
  const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
  const d = { x: dir.x / len, y: dir.y / len, z: dir.z / len };
  const downDeg = Math.asin(Math.max(-1, Math.min(1, -d.y))) * R2D;
  const horiz = Math.hypot(d.x, d.z);
  let towards = '';
  if (horiz > 0.17) {
    const a = Math.atan2(d.x, d.z) * R2D; // 0 = towards the guests (+Z), 90 = right (+X)
    towards = Math.abs(a) <= 30 ? tr('spre public') : Math.abs(a) >= 150 ? tr('spre scenă') : a > 0
      ? (Math.abs(a) < 60 ? tr('spre public, în dreapta') : Math.abs(a) > 120 ? tr('spre scenă, în dreapta') : tr('spre dreapta'))
      : (Math.abs(a) < 60 ? tr('spre public, în stânga') : Math.abs(a) > 120 ? tr('spre scenă, în stânga') : tr('spre stânga'));
  }
  const vert = downDeg > 80 ? tr('drept în jos') : downDeg < -80 ? tr('drept în sus')
    : downDeg >= 0 ? tr('{deg}° în jos', { deg: Math.round(downDeg) }) : tr('{deg}° în sus', { deg: Math.round(-downDeg) });
  const hit = beamHit(origin, d, room);
  const half = Math.min(85, Math.max(0.1, beamAngleDeg / 2)) / R2D;
  let spot = null;
  const parts = [towards ? `${vert}, ${towards}` : vert];
  if (hit) {
    const across = 2 * hit.distance * Math.tan(half);
    // Angle between the beam and the surface normal stretches the circle into an ellipse.
    const normal = { floor: [0, 1, 0], ceiling: [0, -1, 0], left: [1, 0, 0], right: [-1, 0, 0], back: [0, 0, 1], front: [0, 0, -1] }[hit.surface];
    const cos = Math.abs(d.x * normal[0] + d.y * normal[1] + d.z * normal[2]);
    const along = cos > 0.05 ? across / cos : null;
    spot = { across, along };
    if (hit.surface === 'floor') {
      const run = Math.hypot(hit.point.x - origin.x, hit.point.z - origin.z);
      parts.push(run < 0.3 ? tr('atinge podeaua chiar dedesubt') : tr('atinge podeaua la {m} m', { m: fmt(run) }));
    } else {
      const names = { ceiling: tr('tavanul'), left: tr('peretele din stânga'), right: tr('peretele din dreapta'), back: tr('peretele din spate'), front: tr('peretele din fața sălii') };
      parts.push(tr('atinge {surface} la {m} m', { surface: names[hit.surface], m: fmt(hit.distance) }));
    }
    parts.push(along && along > across * 1.25
      ? tr('cerc de lumină ⌀ {a} m (alungit {b} m)', { a: fmt(across), b: fmt(along) })
      : tr('cerc de lumină ⌀ {a} m', { a: fmt(across) }));
  }
  return { downDeg, towards, hit, spot, text: parts.join(' · ') };
}

/**
 * Aiming presets for several fixtures (positions), on a target area { x, z, width, depth } of the floor.
 * 'floor' = all on the middle of the area; 'fan' = spread evenly left → right across it;
 * 'cross' = like the fan, but the left fixtures light the right side and vice versa.
 * @returns target points, same order as `positions`.
 */
export function presetTargets(preset, positions, area) {
  const order = positions.map((p, i) => [p.x, i]).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
  const n = positions.length;
  const out = new Array(n);
  order.forEach((idx, rank) => {
    if (preset === 'floor' || n === 1) { out[idx] = { x: area.x, y: 0, z: area.z }; return; }
    const k = rank / (n - 1); // 0 = leftmost
    const span = area.width * 0.8;
    const pos = preset === 'cross' ? 1 - k : k;
    out[idx] = { x: area.x - span / 2 + span * pos, y: 0, z: area.z };
  });
  return out;
}
