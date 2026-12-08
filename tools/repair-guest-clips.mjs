// Repairs the baked guest clips in public/models/guests.bin (in place).
//
//   node tools/repair-guest-clips.mjs [public/models/guests.bin]
//
// Up to v1.11.0 the baker reset the skeleton to the bind pose before every frame, but three's
// AnimationMixer only writes a bone when its value changed since the frame before. Bones that
// hold still (the pelvis and legs of a seated guest, the DJ's stance) fell back to the bind pose
// on most frames: seated guests popped between standing height and the chair several times a
// second. bake-guests.mjs is fixed; this repairs the shipped file without the source models.
//
// How: for every bone, its pose relative to its parent is Rel = S_parent⁻¹ · S_bone (S = the
// baked skinning matrix). A bone left in the bind pose has Rel = I; its real pose is the one of
// the frame before (the mixer skipped it because nothing changed), so Rel is carried forward and
// the skinning matrices are rebuilt from the pelvis down.
import fs from 'node:fs';

const PARENT = {
  pelvis: null, spine_01: 'pelvis', spine_02: 'spine_01', spine_03: 'spine_02', neck_01: 'spine_03', Head: 'neck_01',
  clavicle_l: 'spine_03', upperarm_l: 'clavicle_l', lowerarm_l: 'upperarm_l', hand_l: 'lowerarm_l',
  clavicle_r: 'spine_03', upperarm_r: 'clavicle_r', lowerarm_r: 'upperarm_r', hand_r: 'lowerarm_r',
  thigh_l: 'pelvis', calf_l: 'thigh_l', foot_l: 'calf_l', ball_l: 'foot_l',
  thigh_r: 'pelvis', calf_r: 'thigh_r', foot_r: 'calf_r', ball_r: 'foot_r',
};
const parentOf = (name) => {
  if (name in PARENT) return PARENT[name];
  const m = /^(index|middle|pinky|ring|thumb)_0(\d)(_leaf)?_([lr])$/.exec(name);
  if (!m) throw new Error(`unknown bone ${name}`);
  const n = Number(m[2]);
  return n === 1 ? `hand_${m[4]}` : `${m[1]}_0${n - 1}_${m[4]}`;
};

// ------------------------------------------------------------------ half floats
const f32 = new Float32Array(1); const u32 = new Uint32Array(f32.buffer);
export function toHalf(v) {
  f32[0] = v; const x = u32[0];
  const sign = (x >>> 16) & 0x8000; let exp = ((x >>> 23) & 0xff) - 127 + 15; let mant = x & 0x7fffff;
  if (exp <= 0) { if (exp < -10) return sign; mant |= 0x800000; const shift = 14 - exp; let hm = mant >> shift; if ((mant >> (shift - 1)) & 1) hm++; return sign | hm; }
  if (exp >= 31) return sign | 0x7c00;
  let h = sign | (exp << 10) | (mant >> 13);
  if (mant & 0x1000) h++; // round to nearest
  return h;
}
export function fromHalf(u) {
  const s = u >> 15 ? -1 : 1; const e = (u >> 10) & 31; const f = u & 1023;
  return e === 0 ? s * f * 2 ** -24 : e === 31 ? NaN : s * (1 + f / 1024) * 2 ** (e - 15);
}

// ------------------------------------------------------------------ 3×4 affine (rows)
const mul = (a, b) => {
  const o = new Array(12);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      o[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + (c === 3 ? a[r * 4 + 3] : 0);
    }
  }
  return o;
};
const inv = (m) => {
  const [a, b, c, , d, e, f, , g, h, i] = m;
  const A = e * i - f * h; const B = -(d * i - f * g); const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  const r = [A, -(b * i - c * h), b * f - c * e, d * 0, B, a * i - c * g, -(a * f - c * d), 0, C, -(a * h - b * g), a * e - b * d, 0].map((v) => v / det);
  r[3] = r[7] = r[11] = 0;
  const t = [m[3], m[7], m[11]];
  for (let k = 0; k < 3; k++) r[k * 4 + 3] = -(r[k * 4] * t[0] + r[k * 4 + 1] * t[1] + r[k * 4 + 2] * t[2]);
  return r;
};
const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const isIdentity = (m, tol) => m.every((v, k) => Math.abs(v - I[k]) < tol);

/** Repair one body's bone rows in place. Returns how many bone poses were restored. */
export function repairRows(rows, names, clips, tol = 4e-3) {
  const parents = names.map((n) => { const p = parentOf(n); return p === null ? -1 : names.indexOf(p); });
  const order = [...names.keys()].sort((a, b) => depth(a) - depth(b));
  function depth(i) { let d = 0; for (let p = parents[i]; p >= 0; p = parents[p]) d++; return d; }
  let fixed = 0;
  for (const c of clips) {
    // Relative poses as baked, then carried over the frames where a bone was left in bind pose.
    const rel = [];
    for (let f = 0; f < c.frames; f++) {
      const S = rows[c.row + f];
      rel.push(names.map((_, b) => (parents[b] < 0 ? S[b] : mul(inv(S[parents[b]]), S[b]))));
    }
    const dropped = rel.map((fr) => fr.map((m) => isIdentity(m, tol)));
    // Two passes round the loop: frame 0 may itself have been skipped.
    const keep = names.map(() => null);
    for (let pass = 0; pass < 2; pass++) {
      for (let f = 0; f < c.frames; f++) {
        for (let b = 0; b < names.length; b++) {
          if (dropped[f][b] && keep[b]) { if (pass === 1 || f > 0) rel[f][b] = keep[b]; } else keep[b] = rel[f][b];
        }
      }
    }
    for (let f = 0; f < c.frames; f++) {
      const out = rows[c.row + f];
      const S = new Array(names.length);
      for (const b of order) {
        S[b] = parents[b] < 0 ? rel[f][b] : mul(S[parents[b]], rel[f][b]);
        if (dropped[f][b] && !isIdentity(rel[f][b], tol)) fixed++;
      }
      for (let b = 0; b < names.length; b++) out[b] = S[b];
    }
  }
  return fixed;
}

// ------------------------------------------------------------------ file
function main(path) {
  const buf = fs.readFileSync(path);
  const len = buf.readUInt32LE(4);
  const header = JSON.parse(buf.subarray(8, 8 + len).toString());
  const base = 8 + len;
  const B = header.bones;
  for (const [name, body] of Object.entries(header.bodies)) {
    if (!body.bones) continue;
    const [off, n] = body.bones;
    const u16 = new Uint16Array(buf.buffer, buf.byteOffset + base + off, n);
    const W = B * 12;
    const rowsCount = n / W;
    const rows = [];
    for (let r = 0; r < rowsCount; r++) {
      const all = Array.from(u16.subarray(r * W, (r + 1) * W), fromHalf);
      rows.push(Array.from({ length: B }, (_, b) => all.slice(b * 12, b * 12 + 12)));
    }
    const fixed = repairRows(rows, header.boneNames, body.clips);
    rows.forEach((row, r) => row.forEach((m, b) => m.forEach((v, k) => { u16[r * W + b * 12 + k] = toHalf(v); })));
    console.log(`${name}: ${fixed} bone poses restored`);
  }
  fs.writeFileSync(path, buf);
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv[2] || 'public/models/guests.bin');
