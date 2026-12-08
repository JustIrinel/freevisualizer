import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneAnchors, shotCamera, cinematicSequence, cutLength, SHOTS } from '../public/js/camera-moves.js';
import { weddingProject } from '../public/js/project.js';

const project = weddingProject();
project.fixtures = [
  { position: { x: -3, y: 3.3, z: -8 } },
  { position: { x: 3, y: 3.3, z: -8 } },
];
const a = sceneAnchors(project);

test('anchors come from the fixtures, dance floor and booth', () => {
  assert.deepEqual(a.rig, [0, 3.3, -8]);
  const floor = project.props.find((p) => p.type === 'dancefloor');
  if (floor) assert.equal(a.floor[2], floor.position.z);
  assert.ok(a.booth[2] < a.floor[2], 'booth is behind the floor');
});

test('cuts land on whole beats: 16 beats at 128 BPM = 7.5 s', () => {
  assert.equal(cutLength(128, 16), 7.5);
  const seq = cinematicSequence(a, { duration: 30, bpm: 128, beatsPerCut: 16 });
  assert.equal(seq(7.49).index, 0);
  assert.equal(seq(7.5).index, 1);
  assert.equal(seq(29.99).index, 3);
  assert.equal(seq(30).index, 3);
  assert.deepEqual([0, 8, 16, 23].map((t) => seq(t).shot), SHOTS.slice(0, 4));
});

test('every shot stays inside the room and looks somewhere else than where it stands', () => {
  const { width, depth, height } = a.room;
  for (const shot of [...SHOTS, { position: [2, 2, 6], target: [0, 2, -6] }]) {
    for (const u of [0, 0.25, 0.5, 1]) {
      for (const variant of [0, 1]) {
        const c = shotCamera(shot, a, u, u * 7, variant);
        assert.ok(Math.abs(c.position[0]) <= width / 2 && Math.abs(c.position[2]) <= depth / 2, `${shot} x/z`);
        assert.ok(c.position[1] > 0.3 && c.position[1] < height, `${shot} y`);
        assert.ok(Math.hypot(...c.position.map((v, i) => v - c.target[i])) > 1, `${shot} target`);
      }
    }
  }
});

test('the camera moves smoothly inside a shot (no jumps between frames)', () => {
  const seq = cinematicSequence(a, { duration: 30, bpm: 124, beatsPerCut: 16 });
  const len = cutLength(124, 16);
  let prev = seq(0);
  for (let t = 1 / 30; t < 30; t += 1 / 30) {
    const c = seq(t);
    if (c.index === prev.index) {
      const step = Math.hypot(...c.position.map((v, i) => v - prev.position[i]));
      assert.ok(step < 0.15, `jump of ${step.toFixed(3)} m at ${t.toFixed(2)} s (cut every ${len.toFixed(2)} s)`);
    }
    prev = c;
  }
});

test('beatsPerCut 0 keeps one shot for the whole clip; saved views can be shots', () => {
  const view = { position: [4, 2, 5], target: [0, 2.5, -7] };
  const seq = cinematicSequence(a, { duration: 20, bpm: 124, beatsPerCut: 0, shots: [view] });
  assert.equal(seq(0).index, 0);
  assert.equal(seq(19.9).index, 0);
  assert.deepEqual(seq(0).position.map((v) => +v.toFixed(1)), [4, 2, 5]);
  assert.deepEqual(seq(20).target, view.target);
});
