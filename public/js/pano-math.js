// 360° panorama of the real venue: equirectangular image ↔ directions, and the room fitted from
// 4 floor corners clicked on the unrolled image. Pure math (no DOM, no Three.js), tested in Node.
//
// Convention of three.js `equirectUv`: u = atan2(z, x) / 2π + 0.5, v = asin(y) / π + 0.5
// (v = 1 at the top of the image). World axes are the app's: metres, Y up, floor at y = 0, DJ towards −Z.
// The panorama's orientation { yaw, pitch, roll } (degrees) turns a direction of the image into
// the world: world = Ry(yaw) · Rx(pitch) · Rz(roll) · image.
// Corners, in click order (same as "Potrivește cu o poză"): A back-left (towards the DJ, −X),
// B back-right, C front-right, D front-left.

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

const mul = (a, b) => {
  const o = new Array(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
};
const apply = (m, [x, y, z]) => [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z];
const transpose = (m) => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];

/** Row-major 3×3: image direction → world direction. */
export function orientMatrix({ yaw = 0, pitch = 0, roll = 0 } = {}) {
  const cy = Math.cos(yaw * D2R); const sy = Math.sin(yaw * D2R);
  const cp = Math.cos(pitch * D2R); const sp = Math.sin(pitch * D2R);
  const cr = Math.cos(roll * D2R); const sr = Math.sin(roll * D2R);
  const Ry = [cy, 0, sy, 0, 1, 0, -sy, 0, cy];
  const Rx = [1, 0, 0, 0, cp, -sp, 0, sp, cp];
  const Rz = [cr, -sr, 0, sr, cr, 0, 0, 0, 1];
  return mul(Ry, mul(Rx, Rz));
}

/** World → image matrix (the transpose), as a column-major array for a three.js Matrix3 uniform. */
export function worldToImageColumnMajor(o) {
  const m = transpose(orientMatrix(o));
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

/** Direction (any length) in the world → { u, v } on the image. */
export function dirToUv(dir, o) {
  const [x, y, z] = apply(transpose(orientMatrix(o)), dir);
  const len = Math.hypot(x, y, z) || 1;
  let u = Math.atan2(z, x) / (2 * Math.PI) + 0.5;
  if (u >= 1) u -= 1;
  return { u, v: Math.asin(Math.max(-1, Math.min(1, y / len))) / Math.PI + 0.5 };
}

/** { u, v } on the image → unit direction in the world. */
export function uvToDir(u, v, o) {
  const th = (u - 0.5) * 2 * Math.PI;
  const ph = (v - 0.5) * Math.PI;
  return apply(orientMatrix(o), [Math.cos(ph) * Math.cos(th), Math.sin(ph), Math.cos(ph) * Math.sin(th)]);
}

/** Where the ray of an image point hits the floor, relative to the point under the camera (null above the horizon). */
export function floorPointFromUv(u, v, camHeight, o) {
  const d = uvToDir(u, v, o);
  if (d[1] > -1e-4) return null;
  const t = camHeight / -d[1];
  return { x: d[0] * t, z: d[2] * t };
}

/**
 * Room from the 4 floor corners clicked on the image (A, B, C, D as { u, v }), the camera height and
 * the levelling (pitch / roll; the yaw is what this finds).
 * Returns { ok, width, depth, yaw, capture: { x, z }, error } or { ok: false, reason }:
 * the yaw that puts the DJ wall (A–B) at −Z, and where the camera stood (room centre = 0).
 */
export function fitRoomFromCorners(corners, camHeight = 1.6, { pitch = 0, roll = 0 } = {}) {
  if (!Array.isArray(corners) || corners.length !== 4) return { ok: false, reason: 'corners' };
  const P = corners.map((c) => floorPointFromUv(c.u, c.v, camHeight, { pitch, roll }));
  if (P.some((p) => !p)) return { ok: false, reason: 'horizon' };
  const [A, B, C, D] = P;
  // Room X along A→B and D→C, room Z along A→D and B→C: four estimates of the room's angle.
  const ang = [];
  const along = (p, q) => Math.atan2(-(q.z - p.z), q.x - p.x); // angle of a +X edge
  const across = (p, q) => Math.atan2(q.x - p.x, q.z - p.z); // angle of a +Z edge
  ang.push(along(A, B), along(D, C), across(A, D), across(B, C));
  // Circular mean (all four should agree; a mirrored click order makes them disagree).
  const sx = ang.reduce((s, a) => s + Math.cos(a), 0);
  const sz = ang.reduce((s, a) => s + Math.sin(a), 0);
  const alpha = Math.atan2(sz, sx);
  const spread = Math.max(...ang.map((a) => Math.abs(Math.atan2(Math.sin(a - alpha), Math.cos(a - alpha)))));
  // Image frame → room frame: turn by −alpha about Y.
  const c = Math.cos(alpha); const s = Math.sin(alpha);
  const Q = P.map((p) => ({ x: c * p.x - s * p.z, z: s * p.x + c * p.z }));
  const width = ((Q[1].x - Q[0].x) + (Q[2].x - Q[3].x)) / 2;
  const depth = ((Q[3].z - Q[0].z) + (Q[2].z - Q[1].z)) / 2;
  if (!(width > 0.5) || !(depth > 0.5) || spread > 0.6) return { ok: false, reason: 'order' };
  const cx = Q.reduce((t, q) => t + q.x, 0) / 4;
  const cz = Q.reduce((t, q) => t + q.z, 0) / 4;
  const r = (v, k = 1000) => Math.round(v * k) / k;
  return {
    ok: true,
    width: r(width, 100), depth: r(depth, 100),
    yaw: r(-alpha * R2D, 100),
    capture: { x: r(-cx), z: r(-cz) },
    error: r(spread * R2D, 10), // degrees the edges disagree (how carefully the corners were clicked)
  };
}

/** Room height from a click on the top of a wall straight above a floor point at `dist` metres from the camera. */
export function heightFromWallTop(v, dist, camHeight = 1.6) {
  const el = (v - 0.5) * Math.PI;
  return Math.round((camHeight + dist * Math.tan(el)) * 100) / 100;
}

// ------------------------------------------------------------------ project data
export const PANO_FILE = /^[a-f0-9]{40}\.jpg$/;

/** project.panorama as stored (null when unusable). */
export function normalizePanorama(raw) {
  if (!raw || typeof raw !== 'object' || !PANO_FILE.test(String(raw.asset || ''))) return null;
  const num = (v, lo, hi, d) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
  const corners = Array.isArray(raw.corners) && raw.corners.length === 4
    ? raw.corners.map((p) => ({ u: num(p && p.u, 0, 1, 0.5), v: num(p && p.v, 0, 1, 0.3) }))
    : null;
  const room = raw.room || {};
  const cap = raw.capture || {};
  return {
    asset: raw.asset,
    imageWidth: Math.round(num(raw.imageWidth, 2, 16384, 4096)),
    imageHeight: Math.round(num(raw.imageHeight, 1, 8192, 2048)),
    corners,
    yaw: num(raw.yaw, -360, 360, 0),
    pitch: num(raw.pitch, -20, 20, 0),
    roll: num(raw.roll, -20, 20, 0),
    camHeight: num(raw.camHeight, 0.3, 5, 1.6),
    room: { width: num(room.width, 2, 200, 20), depth: num(room.depth, 2, 200, 16), height: num(room.height, 2, 40, 5) },
    capture: { x: num(cap.x, -200, 200, 0), z: num(cap.z, -200, 200, 0) },
    exposure: num(raw.exposure, 0.3, 2, 1),
    useScan: !!raw.useScan,
    hideProps: raw.hideProps !== false,
    source: raw.source === 'video' ? 'video' : 'photo',
    videoTime: num(raw.videoTime, 0, 86400, 0),
    name: String(raw.name || '').slice(0, 120),
  };
}
