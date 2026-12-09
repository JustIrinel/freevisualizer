import test from 'node:test';
import assert from 'node:assert';
import { beadLayout, beyeImages, beyeKey, foldAngle, lensShares, MAX_IMAGES } from '../public/js/beye-optics.js';
import { hex7Layout } from '../public/js/fixtures3d.js';

const D = Math.PI / 180;
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg || ''} ${a} ≈ ${b}`);
const byBead = (r, bead) => r.images.filter((im) => im.bead === bead);

test('bead layout: 7 / 19 / 37 beads, same order as the 3D model', () => {
  assert.strictEqual(beadLayout(7).length, 7);
  assert.strictEqual(beadLayout(19).length, 19);
  assert.strictEqual(beadLayout(37).length, 37);
  const p = 0.074;
  beadLayout(7).forEach(([x, z], i) => {
    near(x * p, hex7Layout(p)[i][0], 1e-9, `x${i}`);
    near(z * p, hex7Layout(p)[i][1], 1e-9, `z${i}`);
  });
});

test('lenses centred (0°): one straight image per bead, nothing else', () => {
  const r = beyeImages({ lensRot: 0, zoom: 0, beamAngle: 4 });
  assert.strictEqual(r.images.length, 7);
  for (const im of r.images) { near(im.x, 0, 1e-9); near(im.y, 0, 1e-9); assert.ok(im.w > 0.8); }
  near(r.blur, 0, 1e-6, 'sharp chip at the narrow end');
  near(r.radius, Math.tan(2 * D), 1e-9);
  assert.strictEqual(beyeImages({ count: 19, lensRot: 0 }).images.length, 19);
});

test('the centre bead never moves; the pattern repeats every 60°', () => {
  for (const deg of [0, 10, 25, 30, 47, 59]) {
    const r = beyeImages({ lensRot: deg * D });
    const c = byBead(r, 3);
    assert.strictEqual(c.length, 1, `${deg}°`);
    near(c[0].x, 0, 1e-9); near(c[0].y, 0, 1e-9);
  }
  near(foldAngle(-10 * D), 50 * D, 1e-9);
  const a = beyeImages({ lensRot: 17 * D, zoom: 0.4, beamAngle: 18 });
  const b = beyeImages({ lensRot: 77 * D, zoom: 0.4, beamAngle: 18 });
  assert.strictEqual(beyeKey(a), beyeKey(b));
});

test('halfway between two lenses an outer bead splits in two equal, mirrored copies', () => {
  const r = beyeImages({ lensRot: 30 * D });
  for (const bead of [0, 1, 2, 4, 5, 6]) {
    const main = byBead(r, bead).filter((im) => im.w > 0.2);
    assert.strictEqual(main.length, 2, `bead ${bead}`);
    near(main[0].w, main[1].w, 1e-6);
    near(Math.hypot(main[0].x, main[0].y), Math.hypot(main[1].x, main[1].y), 1e-6);
    assert.ok(Math.hypot(main[0].x, main[0].y) > 0.3, 'deflected well off the axis');
  }
  // Turning further sweeps the copies outwards.
  const d = (deg) => Math.max(...byBead(beyeImages({ lensRot: deg * D }), 4).map((im) => Math.hypot(im.x, im.y) * (im.w > 0.2)));
  assert.ok(d(5) < d(15) && d(15) < d(25));
  assert.ok(r.images.length <= MAX_IMAGES);
});

test('zoom: wide end = bigger, softer images, deflected further', () => {
  const n = beyeImages({ lensRot: 15 * D, zoom: 0, beamAngle: 4 });
  const w = beyeImages({ lensRot: 15 * D, zoom: 1, beamAngle: 40 });
  assert.ok(w.radius > n.radius * 5);
  assert.ok(w.blur > 0.6 && n.blur < 0.05);
  const far = (r) => Math.max(...r.images.filter((im) => im.w > 0.2).map((im) => Math.hypot(im.x, im.y)));
  assert.ok(far(w) > far(n));
  assert.ok(w.fieldTan >= w.radius && n.fieldTan >= far(n) + n.radius);
});

test('lens shares and key', () => {
  const r = beyeImages({ lensRot: 30 * D });
  const shares = lensShares(r, 7);
  // At 30° the centre lens only carries the centre bead.
  assert.deepStrictEqual(shares[3].map(([b]) => b), [3]);
  const total = shares.flat().reduce((a, [, w]) => a + w, 0);
  near(total, r.images.reduce((a, im) => a + im.w, 0), 1e-9);
  const dies = [[1, 0, 1, 0]];
  assert.strictEqual(beyeKey(r, dies), beyeKey(beyeImages({ lensRot: 30 * D }), [[1, 0, 1, 0]]));
  assert.notStrictEqual(beyeKey(r, dies), beyeKey(r, [[1, 0, 0, 0]]));
});
