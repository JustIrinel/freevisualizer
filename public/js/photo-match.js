// "Match a photo": recover the camera of a real venue photo from 4 clicked corners of a
// floor rectangle of known size. Pure math (no DOM, no Three.js) so it is tested in Node.
//
// World axes are the app's: metres, Y up, floor at y = 0, the DJ / stage towards −Z.
// The rectangle's corners, in click order:
//   A = back-left (towards the DJ, −X), B = back-right, C = front-right, D = front-left.
// Its placement: centre (x, z) on the floor and a turn `rotation` (degrees about Y, like an object's Y rotation).
//
// Method: homography floor → image (DLT on the 4 points), then the focal length from the
// constraint that the first two columns of K⁻¹H are orthogonal and of equal length (square
// pixels, principal point at the image centre), then R, t (orthonormalised by polar
// decomposition) and the camera position C = −Rᵀt.

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

/** Floor corners A, B, C, D of the placed rectangle → [{ x, z }]. */
export function rectWorldCorners({ width, depth, x = 0, z = 0, rotation = 0 }) {
  const hw = width / 2; const hd = depth / 2;
  const c = Math.cos(rotation * D2R); const s = Math.sin(rotation * D2R);
  return [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].map(([lx, lz]) => ({ x: x + lx * c + lz * s, z: z - lx * s + lz * c }));
}

/** Solve A·x = b (n×n, Gaussian elimination with partial pivoting). Returns null when singular. */
function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    if (Math.abs(M[piv][col]) < 1e-12) return null;
    [M[col], M[piv]] = [M[piv], M[col]];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const k = M[r][col] / M[col][col];
      if (k) for (let c = col; c <= n; c++) M[r][c] -= k * M[col][c];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/**
 * Homography (row-major 3×3, h33 = 1) mapping the 4 `src` points to the 4 `dst` points.
 * Returns null when 3 of the points are on one line.
 */
export function homography(src, dst) {
  const A = []; const b = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i]; const u = dst[i].x; const v = dst[i].y;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solveLinear(A, b);
  return h ? [...h, 1] : null;
}

export function applyHomography(H, p) {
  const w = H[6] * p.x + H[7] * p.y + H[8];
  return { x: (H[0] * p.x + H[1] * p.y + H[2]) / w, y: (H[3] * p.x + H[4] * p.y + H[5]) / w };
}

// --- tiny 3×3 helpers (row-major arrays of 9)
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const scale = (a, k) => a.map((v) => v * k);
function det3(m) {
  return m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
}
function invT3(m) { // (m⁻¹)ᵀ = cofactor matrix / det
  const d = det3(m);
  return [
    (m[4] * m[8] - m[5] * m[7]) / d, -(m[3] * m[8] - m[5] * m[6]) / d, (m[3] * m[7] - m[4] * m[6]) / d,
    -(m[1] * m[8] - m[2] * m[7]) / d, (m[0] * m[8] - m[2] * m[6]) / d, -(m[0] * m[7] - m[1] * m[6]) / d,
    (m[1] * m[5] - m[2] * m[4]) / d, -(m[0] * m[5] - m[2] * m[3]) / d, (m[0] * m[4] - m[1] * m[3]) / d,
  ];
}
/** Closest rotation to m (polar decomposition by Newton iteration). */
function orthonormalize(m) {
  let r = m.slice();
  for (let i = 0; i < 30; i++) {
    const it = invT3(r);
    const next = r.map((v, k) => (v + it[k]) / 2);
    const diff = next.reduce((s, v, k) => s + Math.abs(v - r[k]), 0);
    r = next;
    if (diff < 1e-14) break;
  }
  return r;
}

/** Quaternion {x, y, z, w} of a rotation matrix (row-major 3×3). */
export function quaternionFromMatrix(m) {
  const [m11, m12, m13, m21, m22, m23, m31, m32, m33] = m;
  const tr = m11 + m22 + m33;
  let x; let y; let z; let w;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    w = 0.25 / s; x = (m32 - m23) * s; y = (m13 - m31) * s; z = (m21 - m12) * s;
  } else if (m11 > m22 && m11 > m33) {
    const s = 2 * Math.sqrt(1 + m11 - m22 - m33);
    w = (m32 - m23) / s; x = 0.25 * s; y = (m12 + m21) / s; z = (m13 + m31) / s;
  } else if (m22 > m33) {
    const s = 2 * Math.sqrt(1 + m22 - m11 - m33);
    w = (m13 - m31) / s; x = (m12 + m21) / s; y = 0.25 * s; z = (m23 + m32) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m33 - m11 - m22);
    w = (m21 - m12) / s; x = (m13 + m31) / s; y = (m23 + m32) / s; z = 0.25 * s;
  }
  return { x, y, z, w };
}

/**
 * Project a world point with a solved pose → image pixel { x, y } (or null behind the camera).
 * Uses the computer-vision camera: x right, y down, z forward.
 */
export function projectPoint(pose, p) {
  const R = pose.R; const t = pose.t;
  const cx = R[0] * p.x + R[1] * p.y + R[2] * p.z + t[0];
  const cy = R[3] * p.x + R[4] * p.y + R[5] * p.z + t[1];
  const cz = R[6] * p.x + R[7] * p.y + R[8] * p.z + t[2];
  if (cz <= 1e-6) return null;
  return { x: pose.cx + (pose.focal * cx) / cz, y: pose.cy + (pose.focal * cy) / cz };
}

/**
 * Camera of the photo.
 * @param o { points: [{x, y}] ×4 in image pixels (A, B, C, D), imageWidth, imageHeight,
 *            width, depth (m), x, z (m), rotation (°) }
 * @returns { ok: true, fovY, focal, position, quaternion, target, up, R, t, cx, cy, error }
 *          or { ok: false, reason: 'points' | 'focal' | 'order' }
 */
export function solvePhotoCamera(o) {
  const W = o.imageWidth; const H = o.imageHeight;
  const S = Math.max(W, H);
  const cx = W / 2; const cy = H / 2;
  if (!(o.width > 0 && o.depth > 0) || !Array.isArray(o.points) || o.points.length !== 4) return { ok: false, reason: 'points' };
  // Normalised image coordinates (centre 0, longest side 1) keep the system well conditioned.
  const img = o.points.map((p) => ({ x: (p.x - cx) / S, y: (p.y - cy) / S }));
  const corners = rectWorldCorners(o);
  const Hm = homography(corners.map((c) => ({ x: c.x, y: c.z })), img);
  if (!Hm || Hm.some((v) => !Number.isFinite(v))) return { ok: false, reason: 'points' };
  const a = [Hm[0], Hm[3], Hm[6]]; // column for world X
  const b = [Hm[1], Hm[4], Hm[7]]; // column for world Z
  const c = [Hm[2], Hm[5], Hm[8]]; // translation column
  // With w = 1/f²: r1·r3 = 0 and |r1| = |r3| give p·w + q = 0 (least squares over both).
  const eqs = [
    [a[0] * b[0] + a[1] * b[1], a[2] * b[2]],
    [a[0] * a[0] + a[1] * a[1] - b[0] * b[0] - b[1] * b[1], a[2] * a[2] - b[2] * b[2]],
  ];
  const pp = eqs.reduce((s, [p]) => s + p * p, 0);
  const pq = eqs.reduce((s, [p, q]) => s + p * q, 0);
  const w = -pq / pp;
  if (!(pp > 1e-18) || !(w > 0) || !Number.isFinite(w)) return { ok: false, reason: 'focal' };
  const fn = 1 / Math.sqrt(w); // focal length in normalised units
  const m1 = [a[0] / fn, a[1] / fn, a[2]];
  const m2 = [b[0] / fn, b[1] / fn, b[2]];
  const m3 = [c[0] / fn, c[1] / fn, c[2]];
  let lambda = 2 / (norm(m1) + norm(m2));
  // The rectangle is in front of the camera (positive depth).
  const A0 = corners[0];
  if (lambda * (m1[2] * A0.x + m2[2] * A0.z + m3[2]) < 0) lambda = -lambda;
  const r1 = scale(m1, lambda); const r3 = scale(m2, lambda); const t0 = scale(m3, lambda);
  const r2 = cross(r3, r1);
  // Columns r1 r2 r3 → row-major matrix, then the closest true rotation.
  const R = orthonormalize([r1[0], r2[0], r3[0], r1[1], r2[1], r3[1], r1[2], r2[2], r3[2]]);
  const t = t0;
  // Camera centre in the world: C = −Rᵀ t.
  const pos = {
    x: -(R[0] * t[0] + R[3] * t[1] + R[6] * t[2]),
    y: -(R[1] * t[0] + R[4] * t[1] + R[7] * t[2]),
    z: -(R[2] * t[0] + R[5] * t[1] + R[8] * t[2]),
  };
  // Below the floor = the corners were clicked in mirrored order (A-D-C-B).
  if (!(pos.y > 0)) return { ok: false, reason: 'order' };
  const focal = fn * S;
  const fovY = 2 * Math.atan(H / 2 / focal) * R2D;
  // Three.js camera axes in the world: right = row 0, up = −row 1, back = −row 2.
  const right = [R[0], R[1], R[2]]; const up = [-R[3], -R[4], -R[5]]; const back = [-R[6], -R[7], -R[8]];
  const quaternion = quaternionFromMatrix([right[0], up[0], back[0], right[1], up[1], back[1], right[2], up[2], back[2]]);
  // Orbit target: where the view axis meets the floor (or 10 m ahead when looking up).
  const fwd = { x: R[6], y: R[7], z: R[8] };
  const dist = fwd.y < -0.05 ? Math.min(60, pos.y / -fwd.y) : 10;
  const target = { x: pos.x + fwd.x * dist, y: pos.y + fwd.y * dist, z: pos.z + fwd.z * dist };
  const pose = {
    ok: true, fovY, focal, cx, cy, R, t, position: pos, quaternion, target, up: { x: up[0], y: up[1], z: up[2] }, imageWidth: W, imageHeight: H,
  };
  // Mean reprojection error of the 4 corners (px): 0 for 4 exact points, a check for the UI.
  let err = 0;
  corners.forEach((cw, i) => {
    const p = projectPoint(pose, { x: cw.x, y: 0, z: cw.z });
    err += p ? Math.hypot(p.x - o.points[i].x, p.y - o.points[i].y) : 1e6;
  });
  pose.error = err / 4;
  return pose;
}

/**
 * Field of view and background crop for showing a photo of aspect `imageAspect` "cover"-style
 * in a viewport of aspect `viewAspect` (principal point stays at the centre).
 * @returns { fov (vertical, °), repeat: [x, y], offset: [x, y] } for the texture
 */
export function coverFit(fovY, imageAspect, viewAspect) {
  if (viewAspect >= imageAspect) {
    // Wider viewport: full photo width, top and bottom cropped.
    const k = imageAspect / viewAspect;
    return { fov: 2 * Math.atan(Math.tan((fovY * D2R) / 2) * k) * R2D, repeat: [1, k], offset: [0, (1 - k) / 2] };
  }
  const k = viewAspect / imageAspect;
  return { fov: fovY, repeat: [k, 1], offset: [(1 - k) / 2, 0] };
}

/** Upgrade / repair the photo match stored in a project (null when unusable). */
export function normalizePhotoMatch(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.image !== 'string' || !raw.image.startsWith('data:image/')) return null;
  const n = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const points = Array.isArray(raw.points) && raw.points.length === 4 ? raw.points.map((p) => ({ x: n(p && p.x, 0), y: n(p && p.y, 0) })) : null;
  if (!points) return null;
  return {
    image: raw.image,
    imageWidth: Math.max(1, n(raw.imageWidth, 1)),
    imageHeight: Math.max(1, n(raw.imageHeight, 1)),
    points,
    width: Math.max(0.1, n(raw.width, 8)),
    depth: Math.max(0.1, n(raw.depth, 6)),
    x: n(raw.x, 0),
    z: n(raw.z, 0),
    rotation: n(raw.rotation, 0),
    hideRoom: raw.hideRoom !== false,
  };
}
