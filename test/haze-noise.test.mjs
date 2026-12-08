// Haze noise: tileable, deterministic, fast, flat histogram; density mapping.
import test from 'node:test';
import assert from 'node:assert/strict';

const { generateHazeNoise, hazeDensity, AIR_VELOCITY } = await import('../public/js/haze-noise.js');

const SIZE = 32;
const at = (a, x, y, z, n = SIZE) => a[(((z + n) % n) * n + ((y + n) % n)) * n + ((x + n) % n)];

test('32³ noise is built quickly and deterministically', () => {
  const t0 = performance.now();
  const a = generateHazeNoise(SIZE);
  const ms = performance.now() - t0;
  assert.equal(a.length, SIZE ** 3);
  assert.ok(a instanceof Uint8Array);
  assert.ok(ms < 500, `took ${ms} ms`);
  assert.deepEqual(generateHazeNoise(SIZE), a);
  assert.notDeepEqual(generateHazeNoise(SIZE, { seed: 99 }), a);
});

test('values use the whole range evenly (mean ≈ 128)', () => {
  const a = generateHazeNoise(SIZE);
  const hist = new Array(8).fill(0);
  let sum = 0;
  for (const v of a) { sum += v; hist[v >> 5]++; }
  assert.ok(Math.abs(sum / a.length - 127.5) < 1);
  for (const h of hist) assert.ok(Math.abs(h - a.length / 8) < a.length * 0.01, `histogram ${hist}`);
});

test('noise tiles seamlessly: the wrap is as smooth as the inside', () => {
  const a = generateHazeNoise(SIZE);
  let inner = 0; let seam = 0; let count = 0;
  for (let z = 0; z < SIZE; z++) {
    for (let y = 0; y < SIZE; y++) {
      inner += Math.abs(at(a, 15, y, z) - at(a, 16, y, z));
      seam += Math.abs(at(a, SIZE - 1, y, z) - at(a, 0, y, z));
      seam += Math.abs(at(a, y, SIZE - 1, z) - at(a, y, 0, z)) + Math.abs(at(a, y, z, SIZE - 1) - at(a, y, z, 0));
      count++;
    }
  }
  inner /= count;
  seam /= count * 3;
  assert.ok(seam < inner * 2.5 + 2, `seam ${seam} vs inner ${inner}`);
  // Smooth: neighbours are close compared to random pairs.
  let far = 0;
  for (let i = 0; i < 1000; i++) far += Math.abs(a[(i * 7919) % a.length] - a[(i * 104729 + 17) % a.length]);
  assert.ok(inner < (far / 1000) * 0.5, `neighbour step ${inner} vs random ${far / 1000}`);
});

test('density: 0 = wisps from clear to thick, 1 = even; average stays ~1', () => {
  assert.equal(hazeDensity(0, 0), 0);
  assert.equal(hazeDensity(1, 0), 2);
  assert.equal(hazeDensity(0.5, 0), 1);
  for (const n of [0, 0.2, 0.5, 0.9, 1]) assert.equal(hazeDensity(n, 1), 1);
  const a = generateHazeNoise(SIZE);
  for (const u of [0, 0.5, 1]) {
    let mean = 0;
    for (const v of a) mean += hazeDensity(v / 255, u);
    mean /= a.length;
    assert.ok(Math.abs(mean - 1) < 0.03, `uniformity ${u}: mean ${mean}`);
  }
  assert.equal(AIR_VELOCITY.length, 3);
});
