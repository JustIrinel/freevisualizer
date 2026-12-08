// "Sala ta reală": the maths for a scanned venue (iPhone LiDAR / Polycam / Scaniverse GLB,
// Matterport MatterPak OBJ). Pure, no three.js: works on flat vertex arrays so it is
// unit-tested in Node (test/real-room.test.mjs).
//
// A scan comes in any unit (m, cm, mm…), with any axis up (glTF: +Y, Matterport: +Z), turned
// at any angle and placed anywhere. autoAlign() finds the transform that puts it in the
// project's frame: metres, +Y up, walls along the X / Z axes, floor at y = 0, centred on x = z = 0.
// World point = Yaw · Flip · Up · (scale · p) + offset.

export const UP_AXES = ['+y', '-y', '+z', '-z', '+x', '-x'];
export const UNITS = { m: 1, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048 };

// ------------------------------------------------------------------ small linear algebra (row-major 3×3)
const I3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
export function mul3(a, b) {
  const o = new Array(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
}
export function apply3(m, x, y, z) {
  return [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z];
}

/** Rotation that turns the given axis into +Y. */
export function upMatrix(up) {
  switch (up) {
    case '-y': return [1, 0, 0, 0, -1, 0, 0, 0, -1]; // 180° about X
    case '+z': return [1, 0, 0, 0, 0, 1, 0, -1, 0]; // −90° about X: z → y
    case '-z': return [1, 0, 0, 0, 0, -1, 0, 1, 0]; // +90° about X
    case '+x': return [0, -1, 0, 1, 0, 0, 0, 0, 1]; // +90° about Z: x → y
    case '-x': return [0, 1, 0, -1, 0, 0, 0, 0, 1]; // −90° about Z: −x → y
    default: return I3.slice();
  }
}

/** Rotation about +Y by `deg` (turns a direction at angle θ in the XZ plane to θ − deg). */
export function yawMatrix(deg) {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a); const s = Math.sin(a);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
}

/** The 3×3 part (rotation · flip · scale) of an alignment. */
export function alignRotation({ up = '+y', yaw = 0, flip = false } = {}) {
  const f = flip ? [-1, 0, 0, 0, 1, 0, 0, 0, 1] : I3;
  return mul3(yawMatrix(yaw), mul3(f, upMatrix(up)));
}

/** Column-major 4×4 (three.js Matrix4.fromArray) for an alignment. */
export function alignMatrix4(a) {
  const s = a.scale || 1;
  const m = alignRotation(a).map((v) => v * s);
  const o = a.offset || { x: 0, y: 0, z: 0 };
  return [m[0], m[3], m[6], 0, m[1], m[4], m[7], 0, m[2], m[5], m[8], 0, o.x, o.y, o.z, 1];
}

/** Scan point (file units) → project point (metres). */
export function alignPoint(a, x, y, z) {
  const s = a.scale || 1;
  const p = apply3(alignRotation(a), x * s, y * s, z * s);
  const o = a.offset || { x: 0, y: 0, z: 0 };
  return [p[0] + o.x, p[1] + o.y, p[2] + o.z];
}

// ------------------------------------------------------------------ triangle statistics
/**
 * Centroid, unit normal and area of (at most maxTris, evenly sampled) triangles.
 * positions: flat xyz array; index: optional flat index array.
 */
export function triangleStats(positions, index = null, { maxTris = 250000 } = {}) {
  const total = index ? Math.floor(index.length / 3) : Math.floor(positions.length / 9);
  const step = Math.max(1, Math.ceil(total / maxTris));
  const n = Math.ceil(total / step);
  const out = { count: 0, c: new Float64Array(n * 3), n: new Float64Array(n * 3), area: new Float64Array(n), totalTriangles: total };
  const P = (k) => (index ? index[k] : k) * 3;
  let j = 0;
  for (let t = 0; t < total; t += step) {
    const a = P(t * 3); const b = P(t * 3 + 1); const c = P(t * 3 + 2);
    const ax = positions[a]; const ay = positions[a + 1]; const az = positions[a + 2];
    const ux = positions[b] - ax; const uy = positions[b + 1] - ay; const uz = positions[b + 2] - az;
    const vx = positions[c] - ax; const vy = positions[c + 1] - ay; const vz = positions[c + 2] - az;
    const nx = uy * vz - uz * vy; const ny = uz * vx - ux * vz; const nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (!(len > 0)) continue;
    out.c[j * 3] = ax + (ux + vx) / 3; out.c[j * 3 + 1] = ay + (uy + vy) / 3; out.c[j * 3 + 2] = az + (uz + vz) / 3;
    out.n[j * 3] = nx / len; out.n[j * 3 + 1] = ny / len; out.n[j * 3 + 2] = nz / len;
    out.area[j] = (len / 2) * step;
    j++;
  }
  out.count = j;
  return out;
}

export function rawBounds(positions) {
  const min = [Infinity, Infinity, Infinity]; const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = positions[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min, max, size: max.map((v, k) => v - min[k]) };
}

/** Area-weighted percentile of values (p in 0..1). */
export function weightedPercentile(values, weights, p) {
  const order = Array.from(values.keys()).sort((a, b) => values[a] - values[b]);
  let total = 0;
  for (const i of order) total += weights[i];
  if (!(total > 0)) return values.length ? values[order[0]] : 0;
  let acc = 0;
  for (const i of order) {
    acc += weights[i];
    if (acc >= p * total) return values[i];
  }
  return values[order[order.length - 1]];
}

// ------------------------------------------------------------------ guesses
/**
 * File unit from the scan's largest extent: a venue is a few metres to ~150 m across.
 * Returns { unit, scale } (metres per file unit).
 */
export function guessUnitScale(extent) {
  for (const unit of ['m', 'cm', 'mm']) {
    const m = extent * UNITS[unit];
    if (m >= 2 && m <= 200) return { unit, scale: UNITS[unit] };
  }
  return { unit: 'm', scale: 1 };
}

/**
 * Which axis is up. Per axis: the area of surfaces facing along it, how lopsided it is between
 * the two ends (a floor without a ceiling is at one end only, walls come in facing pairs) and
 * the extent (a hall is lower than it is wide). The floor is the big slab at one end; with a
 * ceiling as big as the floor, the side the surfaces' normals face decides (scans face into the room).
 */
export function detectUpAxis(stats) {
  const { c, n, area, count } = stats;
  const ends = [];
  for (let ax = 0; ax < 3; ax++) {
    let lo = Infinity; let hi = -Infinity;
    for (let i = 0; i < count; i++) { const v = c[i * 3 + ax]; if (v < lo) lo = v; if (v > hi) hi = v; }
    const span = hi - lo || 1;
    let bottom = 0; let top = 0; let facing = 0;
    for (let i = 0; i < count; i++) {
      const nv = n[i * 3 + ax];
      if (Math.abs(nv) <= 0.9) continue;
      const u = (c[i * 3 + ax] - lo) / span;
      // Surfaces near an end face into the room: +1 when they agree with "this end is the floor".
      if (u < 0.3) { bottom += area[i]; facing += area[i] * Math.sign(nv); } else if (u > 0.7) { top += area[i]; facing -= area[i] * Math.sign(nv); }
    }
    const sum = bottom + top;
    const asym = sum > 0 ? Math.abs(bottom - top) / sum : 0;
    ends.push({ ax, bottom, top, facing, score: (sum * (1 + 2 * asym)) / span });
  }
  const best = ends.reduce((a, b) => (b.score > a.score ? b : a));
  let sign;
  if (best.bottom > best.top * 1.5) sign = 1;
  else if (best.top > best.bottom * 1.5) sign = -1;
  else sign = best.facing >= 0 ? 1 : -1; // floor and ceiling alike: trust the normals
  return `${sign > 0 ? '+' : '-'}${'xyz'[best.ax]}`;
}

/** Rotation about +Y (degrees, −45..45) that lines the walls up with the X / Z axes. */
export function dominantYaw(stats, rot = I3) {
  const { n, area, count } = stats;
  let C = 0; let S = 0;
  for (let i = 0; i < count; i++) {
    const [x, y, z] = apply3(rot, n[i * 3], n[i * 3 + 1], n[i * 3 + 2]);
    if (Math.abs(y) > 0.2) continue;
    const h = Math.hypot(x, z);
    if (h < 1e-6) continue;
    const t = Math.atan2(z, x) * 4;
    const w = area[i] * h;
    C += w * Math.cos(t); S += w * Math.sin(t);
  }
  if (Math.hypot(C, S) < 1e-12) return 0;
  let deg = (Math.atan2(S, C) / 4) * (180 / Math.PI);
  if (deg <= -45) deg += 90;
  if (deg > 45) deg -= 90;
  return Math.round(deg * 100) / 100;
}

/**
 * Floor height: the horizontal slab with the most area in the lowest 35% of the scan
 * (table tops and a stage are smaller), refined to its area-weighted mean.
 * heights / horizontal / areas: per triangle, already in metres with +Y up.
 */
export function floorLevel(heights, horizontal, areas) {
  let lo = Infinity; let hi = -Infinity;
  for (let i = 0; i < heights.length; i++) { if (heights[i] < lo) lo = heights[i]; if (heights[i] > hi) hi = heights[i]; }
  if (!Number.isFinite(lo)) return 0;
  const limit = lo + (hi - lo) * 0.35;
  const BIN = 0.02;
  const bins = new Map();
  for (let i = 0; i < heights.length; i++) {
    if (!horizontal[i] || heights[i] > limit) continue;
    const k = Math.round(heights[i] / BIN);
    bins.set(k, (bins.get(k) || 0) + areas[i]);
  }
  if (!bins.size) return lo;
  let bestK = 0; let bestA = -1;
  for (const [k, a] of bins) {
    // Neighbouring bins count too (a slightly tilted or noisy floor spreads over a few).
    const s = a + 0.5 * ((bins.get(k - 1) || 0) + (bins.get(k + 1) || 0));
    if (s > bestA) { bestA = s; bestK = k; }
  }
  const centre = bestK * BIN;
  let sw = 0; let sh = 0;
  for (let i = 0; i < heights.length; i++) {
    if (!horizontal[i] || Math.abs(heights[i] - centre) > 0.04) continue;
    sw += areas[i]; sh += areas[i] * heights[i];
  }
  return sw > 0 ? sh / sw : centre;
}

/** Room box of aligned points without the stray bits (through windows, doors): area percentiles 2–98. */
export function robustBounds(xs, ys, zs, areas, floorY = 0) {
  const pct = (v, p) => weightedPercentile(v, areas, p);
  const minX = pct(xs, 0.02); const maxX = pct(xs, 0.98);
  const minZ = pct(zs, 0.02); const maxZ = pct(zs, 0.98);
  const top = pct(ys, 0.985);
  const r = (v) => Math.round(v * 100) / 100;
  return { minX: r(minX), maxX: r(maxX), minZ: r(minZ), maxZ: r(maxZ), width: r(maxX - minX), depth: r(maxZ - minZ), height: r(Math.max(2, top - floorY)) };
}

// ------------------------------------------------------------------ everything together
/**
 * Automatic alignment of a scan. `fixed` keeps any of up / scale / yaw / flip the user chose.
 * Returns { up, unit, scale, yaw, flip, offset, bounds, triangles }.
 */
export function autoAlign(positions, index = null, fixed = {}) {
  const stats = triangleStats(positions, index);
  const raw = rawBounds(positions);
  const unitGuess = guessUnitScale(Math.max(...raw.size));
  const unit = fixed.unit || unitGuess.unit;
  const scale = fixed.scale || UNITS[unit] || unitGuess.scale;
  const up = fixed.up || detectUpAxis(stats);
  const flip = !!fixed.flip;
  const upRot = mul3(flip ? [-1, 0, 0, 0, 1, 0, 0, 0, 1] : I3, upMatrix(up));
  const autoYaw = dominantYaw(stats, upRot);
  const yaw = fixed.yaw ?? autoYaw;
  const rot = mul3(yawMatrix(yaw), upRot);
  const N = stats.count;
  const xs = new Float64Array(N); const ys = new Float64Array(N); const zs = new Float64Array(N);
  const horizontal = new Uint8Array(N); const areas = new Float64Array(N);
  const s2 = scale * scale;
  for (let i = 0; i < N; i++) {
    const p = apply3(rot, stats.c[i * 3] * scale, stats.c[i * 3 + 1] * scale, stats.c[i * 3 + 2] * scale);
    xs[i] = p[0]; ys[i] = p[1]; zs[i] = p[2];
    horizontal[i] = Math.abs(apply3(rot, stats.n[i * 3], stats.n[i * 3 + 1], stats.n[i * 3 + 2])[1]) > 0.9 ? 1 : 0;
    areas[i] = stats.area[i] * s2;
  }
  const floorY = floorLevel(ys, horizontal, areas);
  const b = robustBounds(xs, ys, zs, areas, floorY);
  // Height from the vertices (triangle centres stop short of the top of the walls): 99.5th percentile.
  const vStep = Math.max(1, Math.ceil(positions.length / 3 / 200000));
  const vy = [];
  for (let i = 0; i + 2 < positions.length; i += 3 * vStep) vy.push(apply3(rot, positions[i] * scale, positions[i + 1] * scale, positions[i + 2] * scale)[1]);
  vy.sort((p1, p2) => p1 - p2);
  if (vy.length) b.height = Math.round(Math.max(2, vy[Math.min(vy.length - 1, Math.floor(vy.length * 0.995))] - floorY) * 100) / 100;
  const r = (v) => Math.round(v * 1000) / 1000;
  const offset = { x: r(-(b.minX + b.maxX) / 2), y: r(-floorY), z: r(-(b.minZ + b.maxZ) / 2) };
  return {
    up, unit, scale, yaw, autoYaw, flip, offset,
    bounds: { width: b.width, depth: b.depth, height: b.height },
    triangles: stats.totalTriangles,
  };
}

/** Turn an alignment by a multiple of 90° about the room centre (e.g. "the DJ wall goes to the back"). */
export function turnAlignment(a, quarterTurns) {
  const q = ((quarterTurns % 4) + 4) % 4;
  if (!q) return { ...a };
  // Rotating the centred room swaps width / depth on odd turns; the offset rotates with it.
  const R = yawMatrix(90 * q);
  const o = a.offset || { x: 0, y: 0, z: 0 };
  const [ox, , oz] = apply3(R, o.x, 0, o.z);
  const r = (v) => Math.round(v * 1000) / 1000;
  const bounds = a.bounds && q % 2 ? { ...a.bounds, width: a.bounds.depth, depth: a.bounds.width } : a.bounds;
  let yaw = (a.yaw || 0) + 90 * q;
  if (yaw > 180) yaw -= 360;
  return { ...a, yaw, offset: { x: r(ox), y: o.y, z: r(oz) }, bounds };
}

/** Quarter turns (for turnAlignment) that bring a point of the room to the back wall (−z), where the DJ stands. */
export function turnsToBack(x, z) {
  let best = 0;
  let bestZ = Infinity;
  for (let q = 0; q < 4; q++) {
    const pz = apply3(yawMatrix(90 * q), x, 0, z)[2];
    if (pz < bestZ - 1e-9) { bestZ = pz; best = q; }
  }
  return best;
}

// ------------------------------------------------------------------ baked light
/**
 * How bright the scan's own (photographed) light shows: follows the house-light slider,
 * almost black at 0 so the show lights read like at the party, and darker in Night show.
 * brightness: the user's correction for a dark / bright capture (0.3–2).
 */
export function bakedExposure(house, night = false, brightness = 1) {
  const h = Math.max(0, Math.min(1, Number(house) || 0));
  const b = Math.max(0.3, Math.min(2, Number(brightness) || 1));
  return (0.02 + 0.98 * Math.sqrt(h)) * (night ? 0.35 : 1) * b;
}

// ------------------------------------------------------------------ project data
export const SCAN_FILE = /^[a-f0-9]{40}\.glb$/;
export const SCAN_FORMATS = ['glb', 'obj', 'matterpak'];

/**
 * room.scan as stored in a project (null when unusable):
 * { asset, format, name, triangles, up, unit, scale, yaw, flip, offset {x,y,z}, brightness, bounds {width,depth,height} }
 */
export function normalizeScan(s) {
  if (!s || typeof s !== 'object' || !SCAN_FILE.test(String(s.asset || ''))) return null;
  const num = (v, lo, hi, d) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
  const o = s.offset || {};
  const b = s.bounds || {};
  return {
    asset: s.asset,
    format: SCAN_FORMATS.includes(s.format) ? s.format : 'glb',
    name: String(s.name || '').slice(0, 120),
    triangles: Math.max(0, Math.round(Number(s.triangles) || 0)),
    up: UP_AXES.includes(s.up) ? s.up : '+y',
    unit: Object.prototype.hasOwnProperty.call(UNITS, s.unit) ? s.unit : 'm',
    scale: num(s.scale, 1e-4, 100, 1),
    yaw: num(s.yaw, -360, 360, 0),
    flip: !!s.flip,
    offset: { x: num(o.x, -1000, 1000, 0), y: num(o.y, -1000, 1000, 0), z: num(o.z, -1000, 1000, 0) },
    brightness: num(s.brightness, 0.3, 2, 1),
    bounds: { width: num(b.width, 1, 500, 20), depth: num(b.depth, 1, 500, 20), height: num(b.height, 2, 60, 5) },
  };
}

/** Room size (metres, rounded to 10 cm) that the rest of the app uses for a scan. */
export function scanRoomSize(scan) {
  const r = (v) => Math.round(v * 10) / 10;
  return { width: r(scan.bounds.width), depth: r(scan.bounds.depth), height: r(scan.bounds.height) };
}
