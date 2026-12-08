// Tileable 3D noise for the haze: drifting wisps in the beams.
// generateHazeNoise() is pure (unit-tested in Node); hazeNoiseTexture() wraps it
// once in a THREE.Data3DTexture (32³ bytes = 32 KB, built in a few ms).
import * as THREE from 'three';

/** Small deterministic PRNG (mulberry32). */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);

/**
 * Fractal value noise on a size³ grid that wraps on every axis (tiles seamlessly).
 * Octaves have lattice periods of size / 8, size / 4 and size / 2 cells, so
 * every octave repeats exactly over the tile. Values are equalised over
 * 0..255 (flat histogram, mean 127.5).
 * @returns Uint8Array of size³ (x fastest, then y, then z)
 */
export function generateHazeNoise(size = 32, { seed = 7, octaves = [[4, 0.55], [8, 0.3], [16, 0.15]] } = {}) {
  const n = size * size * size;
  const acc = new Float32Array(n);
  const rand = rng(seed);
  for (const [cells, weight] of octaves) {
    const lattice = new Float32Array(cells * cells * cells);
    for (let i = 0; i < lattice.length; i++) lattice[i] = rand();
    const L = (x, y, z) => lattice[((z % cells) * cells + (y % cells)) * cells + (x % cells)];
    const step = cells / size;
    // Per-axis lattice cell and weight, computed once.
    const i0 = new Int32Array(size);
    const w = new Float32Array(size);
    for (let k = 0; k < size; k++) {
      const p = k * step;
      i0[k] = Math.floor(p);
      w[k] = fade(p - i0[k]);
    }
    let idx = 0;
    for (let z = 0; z < size; z++) {
      const z0 = i0[z]; const z1 = z0 + 1; const wz = w[z];
      for (let y = 0; y < size; y++) {
        const y0 = i0[y]; const y1 = y0 + 1; const wy = w[y];
        for (let x = 0; x < size; x++, idx++) {
          const x0 = i0[x]; const x1 = x0 + 1; const wx = w[x];
          const a = L(x0, y0, z0) + (L(x1, y0, z0) - L(x0, y0, z0)) * wx;
          const b = L(x0, y1, z0) + (L(x1, y1, z0) - L(x0, y1, z0)) * wx;
          const c = L(x0, y0, z1) + (L(x1, y0, z1) - L(x0, y0, z1)) * wx;
          const d = L(x0, y1, z1) + (L(x1, y1, z1) - L(x0, y1, z1)) * wx;
          const e = a + (b - a) * wy;
          const f = c + (d - c) * wy;
          acc[idx] += (e + (f - e) * wz) * weight;
        }
      }
    }
  }
  // Equalise: every grey level equally often, so the wisps use the whole range
  // (thick and clear patches) and the mean stays at 127.5 whatever the seed.
  const order = new Uint32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((x, y) => acc[x] - acc[y]);
  const out = new Uint8Array(n);
  for (let r = 0; r < n; r++) out[order[r]] = Math.floor((r * 256) / n);
  return out;
}

let texture = null;
/** The shared haze noise texture (built on first use). */
export function hazeNoiseTexture(size = 32) {
  if (texture) return texture;
  texture = new THREE.Data3DTexture(generateHazeNoise(size), size, size, size);
  texture.format = THREE.RedFormat;
  texture.type = THREE.UnsignedByteType;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Haze density from a noise value (0..1): `uniformity` 0 = wisps (0..2× the
 * average), 1 = even haze. The mean stays ~1, so the overall brightness does not
 * depend on the setting. Mirrors the GLSL in the beam shader.
 */
export function hazeDensity(noise, uniformity) {
  const t = Math.max(0, Math.min(1, (noise - 0.15) / 0.7));
  const wisp = 2 * t * t * (3 - 2 * t);
  return wisp + (1 - wisp) * Math.max(0, Math.min(1, uniformity));
}

/** Drift of the haze (m/s) at "air movement" 1: mostly sideways, slowly rising. */
export const AIR_VELOCITY = [0.55, 0.08, 0.22];
