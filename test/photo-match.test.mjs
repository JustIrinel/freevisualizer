import test from 'node:test';
import assert from 'node:assert/strict';
import {
  solvePhotoCamera, rectWorldCorners, homography, applyHomography, coverFit, normalizePhotoMatch, projectPoint,
} from '../public/js/photo-match.js';

const D2R = Math.PI / 180;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Independent pinhole camera: eye, look-at target, roll, vertical fov, image size. */
function syntheticCamera({ eye, target, roll = 0, fovY, W, H }) {
  const fwd = unit(sub(target, eye));
  let right = unit(cross(fwd, [0, 1, 0]));
  let up = cross(right, fwd);
  // Roll about the view axis.
  const c = Math.cos(roll * D2R); const s = Math.sin(roll * D2R);
  [right, up] = [right.map((v, i) => v * c + up[i] * s), up.map((v, i) => v * c - right[i] * s)];
  const f = H / 2 / Math.tan((fovY * D2R) / 2);
  return {
    project: (p) => {
      const d = sub([p.x, p.y, p.z], eye);
      const z = dot(d, fwd);
      return { x: W / 2 + (f * dot(d, right)) / z, y: H / 2 - (f * dot(d, up)) / z };
    },
    fwd, up,
  };
}

function check({ eye, target, roll, fovY, W, H, rect }) {
  const cam = syntheticCamera({ eye, target, roll, fovY, W, H });
  const points = rectWorldCorners(rect).map((c) => cam.project({ x: c.x, y: 0, z: c.z }));
  const pose = solvePhotoCamera({ points, imageWidth: W, imageHeight: H, ...rect });
  assert.equal(pose.ok, true, `solver failed: ${pose.reason}`);
  const dPos = Math.hypot(pose.position.x - eye[0], pose.position.y - eye[1], pose.position.z - eye[2]);
  assert.ok(dPos < 0.02, `position off by ${dPos} m: ${JSON.stringify(pose.position)}`);
  assert.ok(Math.abs(pose.fovY - fovY) < 0.5, `fov ${pose.fovY} vs ${fovY}`);
  assert.ok(pose.error < 0.5, `reprojection ${pose.error}px`);
  // Viewing direction from the quaternion (−Z of the Three camera) matches the real one.
  const { x, y, z, w } = pose.quaternion;
  const back = [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
  assert.ok(dot(back.map((v) => -v), cam.fwd) > 0.9999, 'view direction');
  assert.ok(dot([pose.up.x, pose.up.y, pose.up.z], cam.up) > 0.9999, 'up vector (roll)');
  // Any other floor point projects where the real camera sees it.
  const p = projectPoint(pose, { x: 1.3, y: 0, z: -2.2 });
  const q = cam.project({ x: 1.3, y: 0, z: -2.2 });
  assert.ok(Math.hypot(p.x - q.x, p.y - q.y) < 0.5);
  return pose;
}

test('homography maps the 4 points exactly', () => {
  const src = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }, { x: 0, y: 3 }];
  const dst = [{ x: 100, y: 120 }, { x: 900, y: 80 }, { x: 1000, y: 700 }, { x: 50, y: 650 }];
  const H = homography(src, dst);
  src.forEach((p, i) => { const q = applyHomography(H, p); assert.ok(Math.hypot(q.x - dst[i].x, q.y - dst[i].y) < 1e-6); });
  assert.equal(homography([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }], dst), null);
});

test('rectangle corners: A back-left, B back-right, C front-right, D front-left; rotation like an object', () => {
  const c = rectWorldCorners({ width: 8, depth: 6 });
  assert.deepEqual(c.map((p) => [p.x, p.z]), [[-4, -3], [4, -3], [4, 3], [-4, 3]]);
  const r = rectWorldCorners({ width: 2, depth: 2, x: 10, z: 1, rotation: 90 });
  // +90° about Y turns +X into −Z.
  assert.ok(Math.abs(r[1].x - 9) < 1e-9 && Math.abs(r[1].z - 0) < 1e-9, JSON.stringify(r[1]));
});

test('recovers a synthetic camera (guest at a table, looking at the dance floor)', () => {
  check({ eye: [2.5, 1.65, 8.5], target: [0, 0.8, -3], roll: 0, fovY: 48, W: 1600, H: 1067, rect: { width: 8, depth: 7, x: 0, z: -3.5 } });
});

test('recovers a high, tilted, rolled camera with an offset and rotated rectangle, portrait photo', () => {
  check({ eye: [-6, 4.2, 5], target: [1, 0, -4], roll: 4, fovY: 63, W: 1080, H: 1440, rect: { width: 12, depth: 9, x: 1, z: -2, rotation: 15 } });
});

test('recovers a wide lens from a low position', () => {
  check({ eye: [0.4, 1.1, 6], target: [0, 1.2, -6], roll: -2, fovY: 75, W: 4000, H: 3000, rect: { width: 20, depth: 10, z: -4 } });
});

test('mirrored click order and degenerate points are reported', () => {
  const cam = syntheticCamera({ eye: [2, 1.7, 9], target: [0, 0.5, -3], fovY: 50, W: 1600, H: 1000 });
  const rect = { width: 8, depth: 6 };
  const pts = rectWorldCorners(rect).map((c) => cam.project({ x: c.x, y: 0, z: c.z }));
  const mirrored = [pts[0], pts[3], pts[2], pts[1]];
  assert.equal(solvePhotoCamera({ points: mirrored, imageWidth: 1600, imageHeight: 1000, ...rect }).ok, false);
  const line = [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 20 }, { x: 30, y: 30 }];
  assert.equal(solvePhotoCamera({ points: line, imageWidth: 1600, imageHeight: 1000, ...rect }).ok, false);
});

test('cover fit keeps the photo aspect in any viewport', () => {
  const wide = coverFit(50, 1.5, 2);
  assert.deepEqual(wide.repeat, [1, 0.75]);
  assert.ok(wide.fov < 50);
  const tall = coverFit(50, 1.5, 1);
  assert.equal(tall.fov, 50);
  assert.ok(Math.abs(tall.repeat[0] - 2 / 3) < 1e-9 && Math.abs(tall.offset[0] - 1 / 6) < 1e-9);
});

test('photo match in a project: kept when valid, dropped when broken', () => {
  assert.equal(normalizePhotoMatch(null), null);
  assert.equal(normalizePhotoMatch({ image: 'http://x', points: [] }), null);
  const p = normalizePhotoMatch({ image: 'data:image/jpeg;base64,AAAA', imageWidth: 800, imageHeight: 600, points: [{ x: 1, y: 2 }, { x: 3 }, {}, { x: '4', y: 5 }], width: '9', depth: 7 });
  assert.equal(p.width, 9);
  assert.deepEqual(p.points[1], { x: 3, y: 0 });
  assert.equal(p.hideRoom, true);
});
