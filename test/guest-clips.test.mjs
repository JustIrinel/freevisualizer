// The baked guest animations (public/models/guests.bin): seated guests must stay on their chairs.
// Up to v1.11.0 the baker dropped the bones that hold still, so the pelvis and legs of a seated
// guest jumped back to the standing bind pose on most frames (tools/repair-guest-clips.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fromHalf, repairRows } from '../tools/repair-guest-clips.mjs';

const buf = fs.readFileSync(new URL('../public/models/guests.bin', import.meta.url));
const len = buf.readUInt32LE(4);
const header = JSON.parse(buf.subarray(8, 8 + len).toString());
const base = 8 + len;
const B = header.bones;
const W = B * 12;
const bodies = Object.entries(header.bodies).filter(([, b]) => b.bones);
const BODY_BONES = ['pelvis', 'spine_01', 'spine_03', 'Head', 'thigh_l', 'calf_l', 'foot_l', 'thigh_r', 'calf_r', 'foot_r'].map((n) => header.boneNames.indexOf(n));

function rowsOf(body) {
  const [off, n] = body.bones;
  const u16 = new Uint16Array(buf.buffer.slice(buf.byteOffset + base + off, buf.byteOffset + base + off + n * 2));
  return (r) => Array.from(u16.subarray(r * W, (r + 1) * W), fromHalf);
}
/** Largest change of a body bone's skinning matrix from one frame to the next (loop included). */
function maxStep(row, clip) {
  let worst = 0;
  for (let f = 0; f < clip.frames; f++) {
    const a = row(clip.row + f); const b = row(clip.row + ((f + 1) % clip.frames));
    for (const bi of BODY_BONES) for (let k = bi * 12; k < bi * 12 + 12; k++) worst = Math.max(worst, Math.abs(a[k] - b[k]));
  }
  return worst;
}

test('seated guests stay seated: no frame of sit / sitTalk falls back to the standing pose', () => {
  assert.ok(bodies.length >= 2);
  for (const [name, body] of bodies) {
    const row = rowsOf(body);
    for (const clipName of ['sit', 'sitTalk']) {
      const clip = body.clips.find((c) => c.name === clipName);
      assert.ok(clip, `${name} ${clipName}`);
      const pelvisY = [];
      for (let f = 0; f < clip.frames; f++) pelvisY.push(row(clip.row + f)[7]); // pelvis translation y
      // Sitting lowers the pelvis on every frame (the bind pose is standing: translation 0).
      assert.ok(pelvisY.every((y) => y < -0.2), `${name} ${clipName} pelvis ${pelvisY.map((y) => y.toFixed(2)).join(' ')}`);
      assert.ok(maxStep(row, clip) < 0.08, `${name} ${clipName} body step ${maxStep(row, clip)}`);
    }
  }
});

test('no clip makes the body jump between frames', () => {
  for (const [name, body] of bodies) {
    const row = rowsOf(body);
    for (const clip of body.clips) assert.ok(maxStep(row, clip) < 0.35, `${name} ${clip.name} body step ${maxStep(row, clip).toFixed(3)}`);
  }
});

test('repairRows carries a bone that the mixer left in bind pose', () => {
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  const T = (y) => [1, 0, 0, 0, 0, 1, 0, y, 0, 0, 1, 0];
  const names = ['pelvis', 'spine_01'];
  // Pelvis lowered on frame 0 only (then "dropped"); the spine bends on every frame.
  const rows = [[T(-0.5), T(-0.45)], [I, T(0.1)], [I, T(0.2)]];
  const fixed = repairRows(rows, names, [{ row: 0, frames: 3 }]);
  assert.equal(fixed, 2);
  assert.deepEqual(rows.map((r) => r[0][7]), [-0.5, -0.5, -0.5]);
  // The spine's own motion is kept, on top of the restored pelvis.
  assert.deepEqual(rows.map((r) => +r[1][7].toFixed(6)), [-0.45, -0.4, -0.3]);
});
