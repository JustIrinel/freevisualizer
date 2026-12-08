// 360° panorama: image ↔ directions and the room fitted from 4 floor corners.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dirToUv, uvToDir, floorPointFromUv, fitRoomFromCorners, heightFromWallTop, normalizePanorama, orientMatrix, worldToImageColumnMajor } from '../public/js/pano-math.js';

const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);

test('image ↔ direction round trip, with yaw, pitch and roll', () => {
  for (const o of [{}, { yaw: 25 }, { yaw: -140, pitch: 4, roll: -3 }]) {
    for (const [u, v] of [[0.1, 0.5], [0.5, 0.2], [0.77, 0.81], [0.33, 0.05]]) {
      const d = uvToDir(u, v, o);
      near(Math.hypot(...d), 1, 1e-9, 'unit');
      const back = dirToUv(d, o);
      near(back.u, u, 1e-9, 'u'); near(back.v, v, 1e-9, 'v');
    }
  }
  // three.js equirectUv: +X at the middle of the image, straight up at the top.
  assert.deepEqual(dirToUv([1, 0, 0]), { u: 0.5, v: 0.5 });
  near(dirToUv([0, 1, 0]).v, 1, 1e-12, 'up');
  // The column-major uniform is the inverse (transpose) of the orientation.
  const m = orientMatrix({ yaw: 30, pitch: 5 });
  const c = worldToImageColumnMajor({ yaw: 30, pitch: 5 });
  for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) near(c[k * 3 + r], m[k * 3 + r], 1e-12, 'transpose');
});

test('a floor point seen at the horizon or above has no floor hit', () => {
  assert.equal(floorPointFromUv(0.5, 0.6, 1.6), null);
  const p = floorPointFromUv(0.5, 0.25, 1.6); // 45° down, looking along +X
  near(p.x, 1.6, 1e-9, 'x'); near(p.z, 0, 1e-9, 'z');
});

function cornersOf({ W, D, cam, camH, o }) {
  const pts = [[-W / 2, -D / 2], [W / 2, -D / 2], [W / 2, D / 2], [-W / 2, D / 2]];
  return pts.map(([x, z]) => dirToUv([x - cam.x, -camH, z - cam.z], o));
}

test('the room, the camera spot and the yaw come back from 4 clicked corners', () => {
  for (const yaw of [25, -110, 170, 0]) {
    const corners = cornersOf({ W: 12, D: 8, cam: { x: 2, z: -1 }, camH: 1.6, o: { yaw } });
    const fit = fitRoomFromCorners(corners, 1.6);
    assert.ok(fit.ok, JSON.stringify(fit));
    near(fit.width, 12, 0.02, 'width'); near(fit.depth, 8, 0.02, 'depth');
    const dy = ((fit.yaw - yaw + 540) % 360) - 180;
    near(dy, 0, 0.5, `yaw ${yaw}`);
    near(fit.capture.x, 2, 0.02, 'capture x'); near(fit.capture.z, -1, 0.02, 'capture z');
    assert.ok(fit.error < 0.1);
  }
  // Levelling is taken into account (a tilted camera).
  const o = { yaw: 40, pitch: 3, roll: -2 };
  const fit = fitRoomFromCorners(cornersOf({ W: 20, D: 14, cam: { x: -3, z: 2 }, camH: 1.5, o }), 1.5, o);
  near(fit.width, 20, 0.02, 'tilted width'); near(fit.capture.x, -3, 0.02, 'tilted x');
  // Wrong order (mirrored) or a corner above the horizon is refused with a reason.
  const c = cornersOf({ W: 12, D: 8, cam: { x: 0, z: 0 }, camH: 1.6, o: {} });
  assert.equal(fitRoomFromCorners([c[1], c[0], c[3], c[2]], 1.6).reason, 'order');
  assert.equal(fitRoomFromCorners([c[0], c[1], c[2], { u: 0.3, v: 0.7 }], 1.6).reason, 'horizon');
});

test('height from the top of a wall, and stored panoramas are cleaned', () => {
  near(heightFromWallTop(0.5 + Math.atan(2.4 / 6) / Math.PI, 6, 1.6), 4, 0.01, 'height');
  assert.equal(normalizePanorama({ asset: 'x.png' }), null);
  assert.equal(normalizePanorama(null), null);
  const p = normalizePanorama({ asset: `${'b'.repeat(40)}.jpg`, pitch: 90, camHeight: -1, corners: [{ u: 2, v: -1 }, {}, {}, {}], hideProps: undefined });
  assert.equal(p.pitch, 20);
  assert.equal(p.camHeight, 0.3);
  assert.deepEqual(p.corners[0], { u: 1, v: 0 });
  assert.equal(p.hideProps, true);
  assert.equal(p.source, 'photo');
});
