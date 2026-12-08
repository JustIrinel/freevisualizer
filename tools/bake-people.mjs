// Bakes the realistic wedding guests (public/models/people.bin + people.webp) from Microsoft
// Rocketbox avatars (MIT, https://github.com/microsoft/Microsoft-Rocketbox): men in suits,
// women in dresses and suits, and the bride (one of them in an ivory ball gown).
//
//   node --import ./test/helpers/three-loader.mjs tools/bake-people.mjs <rocketbox checkout> [public/models]
//
// Only the avatars' Export/<name>.fbx and Textures/*_color.tga are read (a sparse checkout of
// those paths is enough). Python 3 with Pillow + NumPy builds the texture atlas (people-atlas.py).
//
// How the avatars move: they borrow the animation already baked for the mannequins in
// guests.bin (same 60-bone skeleton, same clips), so the realistic guests cost no extra
// animation data. The mannequin's bind-pose joints are recovered from those skinning matrices
// (where a child bone turns relative to its parent, the joint is the point both agree on), and
// each Rocketbox bone gets a fixed "fit" matrix from its own bind pose to the mannequin's
// (A-pose arms → T-pose, its joints onto the mannequin's joints, bones stretched to length).
// The vertex shader applies skin = Σ w · S(frame, bone) · fit(bone), which is the clip retargeted
// onto the avatar's skeleton.
//
// Clothes: the atlas alpha marks the main garment (suit / dress, alpha 160) and the second one
// (shirt, alpha 96) so each guest can wear its own colours (guest-layout.js outfit()); hair keeps
// its coverage in the strip at the bottom of the atlas. Women also get a long A-line skirt
// (hidden per guest) and the bride a floor-length gown, both in a fabric patch of the atlas.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshoptSimplifier } from './vendor/meshoptimizer/meshopt_simplifier.module.js';
import { FBXLoader } from './vendor/three/loaders/FBXLoader.js';
import { fromHalf } from './repair-guest-clips.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const [rbRoot, outDir = path.join(here, '../public/models')] = process.argv.slice(2);
if (!rbRoot) { console.error('usage: bake-people.mjs <rocketbox checkout> [out dir]'); process.exit(1); }
const AV = path.join(rbRoot, 'Assets/Avatars');
const LO_TRIS = 2600;

// The cast. `sex` picks the mannequin animation (and the guests who can wear it).
export const CAST = [
  { id: 'm1', dir: 'Professions/Business_Male_01', sex: 'male' }, // black suit (the groom)
  { id: 'm2', dir: 'Professions/Business_Male_02', sex: 'male' },
  { id: 'm3', dir: 'Professions/Business_Male_03', sex: 'male' },
  { id: 'm4', dir: 'Professions/Business_Male_04', sex: 'male' },
  { id: 'm5', dir: 'Professions/Business_Male_05', sex: 'male' },
  { id: 'm6', dir: 'Professions/Business_Male_06', sex: 'male' },
  // `legs: 'bare'`: a dress or skirt, the lower legs are skin / tights (not dyed with the dress).
  { id: 'f1', dir: 'Professions/Business_Female_01', sex: 'female' },
  { id: 'f2', dir: 'Professions/Business_Female_02', sex: 'female' },
  { id: 'f3', dir: 'Professions/Business_Female_03', sex: 'female', legs: 'bare' },
  { id: 'f4', dir: 'Professions/Business_Female_04', sex: 'female' },
  { id: 'f5', dir: 'Adults/Female_Party_01', sex: 'female', legs: 'bare' },
  { id: 'f6', dir: 'Adults/Female_Party_02', sex: 'female', legs: 'bare' },
  { id: 'f7', dir: 'Adults/Female_Adult_11', sex: 'female', legs: 'bare' }, // hair up: the bride
];
const BRIDE_FROM = 'f7';

// ------------------------------------------------------------------ the mannequin skeleton
const guestsBuf = fs.readFileSync(path.join(here, '../public/models/guests.bin'));
const gab = guestsBuf.buffer.slice(guestsBuf.byteOffset, guestsBuf.byteOffset + guestsBuf.byteLength);
const gLen = new DataView(gab).getUint32(4, true);
const G = JSON.parse(new TextDecoder().decode(new Uint8Array(gab, 8, gLen)));
const gBase = 8 + gLen;
const NAMES = G.boneNames;
const BI = Object.fromEntries(NAMES.map((n, i) => [n, i]));

const PARENT = (() => {
  const out = { pelvis: null, spine_01: 'pelvis', spine_02: 'spine_01', spine_03: 'spine_02', neck_01: 'spine_03', Head: 'neck_01' };
  for (const s of ['_l', '_r']) {
    out[`clavicle${s}`] = 'spine_03'; out[`upperarm${s}`] = `clavicle${s}`; out[`lowerarm${s}`] = `upperarm${s}`; out[`hand${s}`] = `lowerarm${s}`;
    out[`thigh${s}`] = 'pelvis'; out[`calf${s}`] = `thigh${s}`; out[`foot${s}`] = `calf${s}`; out[`ball${s}`] = `foot${s}`;
    for (const f of ['index', 'middle', 'pinky', 'ring', 'thumb']) {
      for (let k = 1; k <= 4; k++) {
        const n = k === 4 ? `${f}_04_leaf${s}` : `${f}_0${k}${s}`;
        if (BI[n] === undefined) continue;
        out[n] = k === 1 ? `hand${s}` : `${f}_0${k - 1}${s}`;
      }
    }
  }
  return out;
})();

/** Bind-pose joint positions of a mannequin body, solved from its baked skinning matrices. */
function mannequinJoints(bodyName) {
  const b = G.bodies[bodyName];
  const halfs = new Uint16Array(gab, gBase + b.bones[0], b.bones[1] / 2);
  const NB = G.bones;
  const S = (row, bone) => { const o = (row * NB + bone) * 12; const m = new Float64Array(12); for (let i = 0; i < 12; i++) m[i] = fromHalf(halfs[o + i]); return m; };
  const joints = {};
  const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  for (const n of NAMES) {
    const p = PARENT[n];
    if (!p) continue;
    const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]; const r = [0, 0, 0];
    for (let row = 0; row < b.rows; row++) {
      const c = S(row, BI[n]); const q = S(row, BI[p]);
      for (let i = 0; i < 3; i++) {
        const a = [c[i * 4] - q[i * 4], c[i * 4 + 1] - q[i * 4 + 1], c[i * 4 + 2] - q[i * 4 + 2]];
        const rhs = -(c[i * 4 + 3] - q[i * 4 + 3]);
        for (let x = 0; x < 3; x++) { r[x] += a[x] * rhs; for (let y = 0; y < 3; y++) A[x][y] += a[x] * a[y]; }
      }
    }
    const tr = A[0][0] + A[1][1] + A[2][2];
    const D = det(A);
    // A bone that never turns against its parent has no defined joint: it moves rigidly with it.
    if (!(tr > 0) || D / ((tr / 3) ** 3) < 1e-5) { joints[n] = null; continue; }
    const sol = [0, 1, 2].map((k) => det(A.map((row, i) => row.map((v, j) => (j === k ? r[i] : v)))) / D);
    joints[n] = new THREE.Vector3(...sol);
  }
  joints.pelvis = joints.thigh_l.clone().add(joints.thigh_r).multiplyScalar(0.5);
  return joints;
}

// ------------------------------------------------------------------ Rocketbox → mannequin bones
const RB_MAP = (() => {
  const m = { Bip01: 'pelvis', Bip01_Pelvis: 'pelvis', Bip01_Spine: 'spine_01', Bip01_Spine1: 'spine_02', Bip01_Spine2: 'spine_03', Bip01_Neck: 'neck_01', Bip01_Head: 'Head' };
  for (const [S, s] of [['L', '_l'], ['R', '_r']]) {
    m[`Bip01_${S}_Clavicle`] = `clavicle${s}`; m[`Bip01_${S}_UpperArm`] = `upperarm${s}`; m[`Bip01_${S}_Forearm`] = `lowerarm${s}`;
    // Fingers ride with the hand: the mannequin's hands are bigger, and its clips hardly curl them.
    m[`Bip01_${S}_Hand`] = `hand${s}`;
    m[`Bip01_${S}_Thigh`] = `thigh${s}`; m[`Bip01_${S}_Calf`] = `calf${s}`; m[`Bip01_${S}_Foot`] = `foot${s}`; m[`Bip01_${S}_Toe0`] = `foot${s}`;
  }
  return m;
})();
/** Mannequin bone for a Rocketbox bone (unmapped ones — face, fingers — follow their nearest mapped ancestor). */
function mapBone(bone) {
  for (let b = bone; b; b = b.parent) if (b.isBone && RB_MAP[b.name]) return RB_MAP[b.name];
  return 'pelvis';
}

const v3 = () => new THREE.Vector3();
/** Rotation taking unit vector a onto b (shortest arc). */
const arc = (a, b) => new THREE.Quaternion().setFromUnitVectors(a.clone().normalize(), b.clone().normalize());
/** Rotation taking frame (a1, a2) onto (b1, b2): a1 → b1 exactly, a2 as close as possible. */
function frameRot(a1, a2, b1, b2) {
  const F = (x, y) => {
    const ex = x.clone().normalize();
    const ez = y.clone().sub(ex.clone().multiplyScalar(y.dot(ex))).normalize();
    const ey = ez.clone().cross(ex);
    return new THREE.Matrix4().makeBasis(ex, ey, ez);
  };
  const m = F(b1, b2).multiply(F(a1, a2).transpose());
  return new THREE.Quaternion().setFromRotationMatrix(m);
}

/**
 * Fit matrices: avatar bind space → mannequin bind space, one per mannequin bone.
 * jt: avatar joints (mannequin bone name → position), js: mannequin joints.
 */
function fitMatrices(jt, js, rbHand) {
  const fit = {};
  const make = (name, q, anchorT, anchorS, axis = null, scale = 1) => {
    const m = new THREE.Matrix4().makeTranslation(-anchorT.x, -anchorT.y, -anchorT.z);
    if (axis && Math.abs(scale - 1) > 1e-3) {
      // Stretch along the bone: I + (s − 1) u uᵀ
      const u = axis.clone().normalize(); const k = scale - 1;
      const S = new THREE.Matrix4().set(
        1 + k * u.x * u.x, k * u.x * u.y, k * u.x * u.z, 0,
        k * u.y * u.x, 1 + k * u.y * u.y, k * u.y * u.z, 0,
        k * u.z * u.x, k * u.z * u.y, 1 + k * u.z * u.z, 0,
        0, 0, 0, 1);
      m.premultiply(S);
    }
    m.premultiply(new THREE.Matrix4().makeRotationFromQuaternion(q));
    m.premultiply(new THREE.Matrix4().makeTranslation(anchorS.x, anchorS.y, anchorS.z));
    fit[name] = m;
  };
  const I = new THREE.Quaternion();
  const seg = (name, child) => {
    const dt = jt[child].clone().sub(jt[name]); const ds = js[child].clone().sub(js[name]);
    const s = THREE.MathUtils.clamp(ds.length() / dt.length(), 0.75, 1.33);
    make(name, arc(dt, ds), jt[name], js[name], dt, s);
  };
  make('pelvis', I, jt.pelvis, js.pelvis);
  seg('spine_02', 'spine_03');
  seg('spine_03', 'neck_01');
  seg('neck_01', 'Head');
  make('Head', I, jt.Head, js.Head);
  for (const s of ['_l', '_r']) {
    // The shoulder stays on the arm: no turn, anchored where the arm starts.
    make(`clavicle${s}`, I, jt[`upperarm${s}`], js[`upperarm${s}`]);
    seg(`upperarm${s}`, `lowerarm${s}`);
    seg(`lowerarm${s}`, `hand${s}`);
    // Hand: wrist → middle knuckle, then pinky → middle knuckle across the palm.
    const h = rbHand[s];
    const q = frameRot(h.middle.clone().sub(jt[`hand${s}`]), h.middle.clone().sub(h.pinky),
      js[`middle_01${s}`].clone().sub(js[`hand${s}`]), js[`middle_01${s}`].clone().sub(js[`pinky_01${s}`]));
    make(`hand${s}`, q, jt[`hand${s}`], js[`hand${s}`]);
    seg(`thigh${s}`, `calf${s}`);
    seg(`calf${s}`, `foot${s}`);
    make(`foot${s}`, I, jt[`foot${s}`], js[`foot${s}`]);
  }
  // Bones that never move against their parent (spine_01, fingers, balls) share its fit.
  for (const n of NAMES) {
    if (fit[n]) continue;
    let p = PARENT[n];
    while (p && !fit[p]) p = PARENT[p];
    fit[n] = (p ? fit[p] : fit.pelvis).clone();
  }
  return fit;
}

// ------------------------------------------------------------------ loading an avatar
function silence(fn) {
  const w = console.warn; const l = console.log;
  console.warn = () => {}; console.log = () => {};
  try { return fn(); } finally { console.warn = w; console.log = l; }
}
globalThis.self ??= globalThis;

const KIND = { body: 0, head: 1, hair: 2 };
const CLS = { torso: 0, arms: 1, hands: 2, legs: 3, feet: 4, head: 5, calves: 6 };
const clsOf = (bone) => {
  if (/^(pelvis|spine)/.test(bone)) return CLS.torso;
  if (/^(clavicle|upperarm|lowerarm)/.test(bone)) return CLS.arms;
  if (/^hand/.test(bone)) return CLS.hands;
  if (/^thigh/.test(bone)) return CLS.legs;
  if (/^calf/.test(bone)) return CLS.calves;
  if (/^(foot|ball)/.test(bone)) return CLS.feet;
  return CLS.head;
};

function loadAvatar(entry, js) {
  const name = path.basename(entry.dir);
  const file = path.join(AV, entry.dir, 'Export', `${name}.fbx`);
  const b = fs.readFileSync(file);
  const mgr = new THREE.LoadingManager();
  mgr.setURLModifier(() => 'data:,');
  const root = silence(() => new FBXLoader(mgr).parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), ''));
  root.updateMatrixWorld(true);
  let mesh = null;
  root.traverse((o) => { if (o.isSkinnedMesh && !mesh) mesh = o; });
  const bones = mesh.skeleton.bones;
  const byName = Object.fromEntries(bones.map((bo) => [bo.name, bo]));
  const wp = (n) => byName[n].getWorldPosition(v3()).multiplyScalar(0.01);
  // Uniform scale: the head joint at the mannequin's head height.
  const k = js.Head.y / wp('Bip01_Head').y;
  const J = (n) => wp(n).multiplyScalar(k);
  const jt = {
    pelvis: J('Bip01_Pelvis'), spine_02: J('Bip01_Spine1'), spine_03: J('Bip01_Spine2'), neck_01: J('Bip01_Neck'), Head: J('Bip01_Head'),
  };
  const rbHand = {};
  for (const [S, s] of [['L', '_l'], ['R', '_r']]) {
    jt[`upperarm${s}`] = J(`Bip01_${S}_UpperArm`); jt[`lowerarm${s}`] = J(`Bip01_${S}_Forearm`); jt[`hand${s}`] = J(`Bip01_${S}_Hand`);
    jt[`thigh${s}`] = J(`Bip01_${S}_Thigh`); jt[`calf${s}`] = J(`Bip01_${S}_Calf`); jt[`foot${s}`] = J(`Bip01_${S}_Foot`);
    rbHand[s] = { middle: J(`Bip01_${S}_Finger2`), pinky: J(`Bip01_${S}_Finger4`) };
  }
  const fit = fitMatrices(jt, js, rbHand);

  // Textures (body / head / hair) by material name.
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  const tex = {};
  const kindOfMat = mats.map((m) => {
    const n = m.name.toLowerCase();
    if (n.includes('glasses')) return -1; // drop: no texture slot for them
    if (n.includes('opacity')) return KIND.hair;
    if (n.includes('head')) return KIND.head;
    return KIND.body;
  });
  const texDir = path.join(AV, entry.dir, 'Textures');
  for (const f of fs.readdirSync(texDir)) {
    if (!f.endsWith('_color.tga') || f.includes('glasses')) continue;
    if (f.includes('_opacity_')) tex.hair = path.join(texDir, f);
    else if (f.includes('_head_')) tex.head = path.join(texDir, f);
    else if (f.includes('_body_')) tex.body = path.join(texDir, f);
  }

  // Triangles in bind pose (meters, mannequin scale), with the material kind per vertex.
  const g = mesh.geometry;
  const P = g.attributes.position; const N = g.attributes.normal; const UV = g.attributes.uv;
  const SI = g.attributes.skinIndex; const SW = g.attributes.skinWeight;
  const mw = mesh.matrixWorld; const nm = new THREE.Matrix3().getNormalMatrix(mw);
  const count = P.count;
  const matOf = new Int8Array(count).fill(0);
  for (const gr of g.groups) for (let i = gr.start; i < gr.start + gr.count; i++) matOf[g.index ? g.index.getX(i) : i] = kindOfMat[gr.materialIndex];
  const vtx = [];
  const p = v3(); const n = v3();
  for (let i = 0; i < count; i++) {
    p.fromBufferAttribute(P, i).applyMatrix4(mw).multiplyScalar(0.01 * k);
    n.fromBufferAttribute(N, i).applyMatrix3(nm).normalize();
    const w = {};
    for (let c = 0; c < 4; c++) {
      const wt = SW.getComponent(i, c);
      if (wt <= 0) continue;
      const bn = mapBone(bones[SI.getComponent(i, c)]);
      w[bn] = (w[bn] || 0) + wt;
    }
    vtx.push({ p: p.clone(), n: n.clone(), uv: [UV.getX(i), UV.getY(i)], kind: matOf[i], w });
  }
  const tris = [];
  const idx = g.index ? g.index.array : null;
  const T = idx ? idx.length / 3 : count / 3;
  for (let t = 0; t < T; t++) {
    const a = idx ? idx[t * 3] : t * 3; const b2 = idx ? idx[t * 3 + 1] : t * 3 + 1; const c = idx ? idx[t * 3 + 2] : t * 3 + 2;
    if (vtx[a].kind < 0) continue;
    tris.push([a, b2, c]);
  }
  return { entry, name, k, jt, fit, vtx, tris, tex };
}

/** Dominant mannequin bone of a vertex. */
const domBone = (w) => Object.entries(w).sort((a, b) => b[1] - a[1])[0][0];

// ------------------------------------------------------------------ skirts
/**
 * A long skirt / gown around the avatar's hips (vertices in its bind space): rings from the
 * waist to the hem, each as wide as the body there plus a margin, never narrowing downwards.
 * Weighted to the pelvis, the lower rings a little to the thighs so it sways with the steps.
 */
function makeSkirt(av, { hemY, flare, segs = 40, rings = 14, margin = 0.018, legsW = 0.62 }) {
  const body = av.vtx.filter((v) => v.kind !== KIND.hair && /^(pelvis|spine_0[12]|thigh|calf)/.test(domBone(v.w)));
  const waistY = av.jt.spine_02.y - 0.02;
  let cx = 0; let cz = 0; let nC = 0;
  for (const v of body) if (Math.abs(v.p.y - waistY) < 0.03) { cx += v.p.x; cz += v.p.z; nC++; }
  cx /= nC; cz /= nC;
  const hipY = av.jt.thigh_l.y;
  // The flare starts below the fingertips, so hanging hands stay outside the skirt.
  const flareY = Math.min(hipY, 0.68);
  const radiusAt = (y, a, band) => {
    let r = 0;
    for (const v of body) {
      if (Math.abs(v.p.y - y) > band) continue;
      const dx = v.p.x - cx; const dz = v.p.z - cz;
      const ang = Math.atan2(dz, dx);
      let d = Math.abs(ang - a); if (d > Math.PI) d = 2 * Math.PI - d;
      if (d > Math.PI / segs * 2.2) continue;
      r = Math.max(r, Math.hypot(dx, dz));
    }
    return r;
  };
  const pos = []; const nor = []; const uv = []; const wts = [];
  const prev = new Array(segs).fill(0);
  const ringR = [];
  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    const y = waistY + (hemY - waistY) * t;
    const row = [];
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      // Body width here (only down to the knees: the legs swing, the skirt does not follow them).
      const fit = y > av.jt.calf_l.y + 0.05 ? radiusAt(y, a, 0.035) + margin : 0;
      const base = Math.max(prev[s], fit, r === 0 ? 0 : prev[s]);
      // A-line: grows below the hips.
      const below = Math.max(0, (flareY - y) / Math.max(0.01, flareY - hemY));
      const want = Math.max(base, (ringR[0] ? ringR[0][s] : base) + flare * below ** 1.35);
      row.push(want); prev[s] = want;
    }
    ringR.push(row);
  }
  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    const y = waistY + (hemY - waistY) * t;
    for (let s = 0; s <= segs; s++) {
      const a = ((s % segs) / segs) * Math.PI * 2;
      const rad = ringR[r][s % segs];
      const x = cx + Math.cos(a) * rad; const z = cz + Math.sin(a) * rad;
      pos.push(x, y, z);
      // Soft folds (12 around) in the normal only.
      const fold = Math.sin(a * 12) * 0.25 * t;
      const nx = Math.cos(a + fold * 0.3); const nz = Math.sin(a + fold * 0.3);
      const slope = r > 0 ? (ringR[r][s % segs] - ringR[r - 1][s % segs]) / Math.max(1e-3, Math.abs(y - (waistY + (hemY - waistY) * (r - 1) / rings))) : 0;
      const nv = new THREE.Vector3(nx, slope * 0.6, nz).normalize();
      nor.push(nv.x, nv.y, nv.z);
      uv.push(s / segs, 1 - t);
      // The hem follows the legs (the middle hangs between them), the waist the hips.
      const side = Math.tanh(((x - cx) / Math.max(0.05, rad)) * 2.2);
      const legs = legsW * Math.min(1, t * 1.25) ** 1.5;
      wts.push({ pelvis: 1 - legs, thigh_l: legs * (0.5 + 0.5 * side), thigh_r: legs * (0.5 - 0.5 * side) });
    }
  }
  const W = segs + 1;
  const index = [];
  for (let r = 0; r < rings; r++) for (let s = 0; s < segs; s++) {
    const a = r * W + s; const b = a + 1; const c = a + W; const d = c + 1;
    index.push(a, b, c, b, d, c);
  }
  return { pos, nor, uv, wts, index };
}

// ------------------------------------------------------------------ geometry out
/**
 * Pack an avatar into flat arrays (+ the inside of hair cards and skirts, so they show from both
 * sides). Parts: 0 body, 1 long skirt (shown on request), 2 legs and short hems under it (hidden
 * while the long skirt is on, so a stepping leg never pokes through).
 */
function pack(av, skirt, slot) {
  const hipY = av.jt.thigh_l.y;
  const under = (v) => !!skirt && v.kind !== KIND.hair && v.p.y < hipY - 0.06 && /^(pelvis|spine_01|thigh|calf)/.test(domBone(v.w));
  const P = []; const Nn = []; const U = []; const J = []; const Wt = []; const part = []; const index = [];
  const push = (p, n, uv, w, pa) => {
    const e = Object.entries(w).filter(([, x]) => x > 0).sort((a, b) => b[1] - a[1]).slice(0, 4);
    const sum = e.reduce((s, [, x]) => s + x, 0) || 1;
    const q = e.map(([bn, x]) => [BI[bn], Math.round((x / sum) * 255)]);
    let rest = 255 - q.reduce((s, [, x]) => s + x, 0); q[0][1] += rest; rest = 0;
    while (q.length < 4) q.push([0, 0]);
    P.push(p.x, p.y, p.z); Nn.push(n.x, n.y, n.z); U.push(uv[0], uv[1]);
    for (const [j, x] of q) { J.push(j); Wt.push(x); }
    part.push(pa);
    return part.length - 1;
  };
  // Atlas placement of each texture kind.
  const place = (kind, [u, v]) => {
    const r = kind === KIND.hair ? slot.hair : kind === KIND.head ? slot.head : slot.body;
    return [r[0] + u * r[2], r[1] + v * r[3]];
  };
  const map = new Map();
  for (const t of av.tris) {
    const ids = t.map((i) => {
      if (!map.has(i)) { const v = av.vtx[i]; map.set(i, push(v.p, v.n, place(v.kind, v.uv), v.w, under(v) ? 2 : 0)); }
      return map.get(i);
    });
    index.push(...ids);
    if (av.vtx[t[0]].kind === KIND.hair) {
      const back = t.map((i) => { const v = av.vtx[i]; return push(v.p.clone().addScaledVector(v.n, -0.002), v.n.clone().negate(), place(v.kind, v.uv), v.w, 0); });
      index.push(back[0], back[2], back[1]);
    }
  }
  if (skirt) {
    const f = slot.fabric;
    for (const pass of [0, 1]) {
      const base = part.length;
      const n = skirt.pos.length / 3;
      for (let i = 0; i < n; i++) {
        const p = new THREE.Vector3(skirt.pos[i * 3], skirt.pos[i * 3 + 1], skirt.pos[i * 3 + 2]);
        const nn = new THREE.Vector3(skirt.nor[i * 3], skirt.nor[i * 3 + 1], skirt.nor[i * 3 + 2]);
        // The inside sits a little in, so it never fights the outside in the shadow map.
        if (pass) { p.addScaledVector(nn, -0.012); nn.negate(); }
        push(p, nn, [f[0] + skirt.uv[i * 2] * f[2], f[1] + skirt.uv[i * 2 + 1] * f[3]], skirt.wts[i], 1);
      }
      for (let i = 0; i < skirt.index.length; i += 3) {
        const [a, b, c] = [skirt.index[i] + base, skirt.index[i + 1] + base, skirt.index[i + 2] + base];
        if (pass) index.push(a, c, b); else index.push(a, b, c);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(Nn, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  g.setAttribute('fvJoint', new THREE.Float32BufferAttribute(J, 4));
  g.setAttribute('fvWeight', new THREE.Float32BufferAttribute(Wt, 4));
  g.setAttribute('fvPart', new THREE.Float32BufferAttribute(part, 1));
  g.setIndex(index);
  return mergeVertices(g, 1e-5);
}

/** Edge-collapse simplification keeping every attribute of the surviving vertices (hair cards kept as they are). */
function simplify(geo, targetTris, keep, isHead = () => false) {
  const tris = geo.index.count / 3;
  if (tris <= targetTris) return geo;
  const idx = geo.index.array;
  const keepTris = []; const work = [];
  for (let t = 0; t < tris; t++) (keep(idx[t * 3]) ? keepTris : work).push(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]);
  // meshoptimizer only rewrites the index, so uvs, skinning and parts stay those of the original
  // vertices; texture seams (same position, other uv) stay closed, and open borders (where the
  // head, hands or skirt meet the body) are locked so no gap opens between the parts.
  // The face gets its own share, so it keeps its features while the clothes go lighter.
  // Long hair (kept whole) must not eat the budget of the face and body.
  const goal = Math.max(Math.round(targetTris * 0.65), targetTris - keepTris.length / 3);
  const pos = Float32Array.from(geo.attributes.position.array);
  const face = []; const body = [];
  for (let t = 0; t < work.length; t += 3) (isHead(work[t]) ? face : body).push(work[t], work[t + 1], work[t + 2]);
  const faceGoal = Math.min(face.length / 3, Math.max(700, Math.round(goal * 0.35)));
  const run = (list, n) => (list.length / 3 <= n ? list : Array.from(MeshoptSimplifier.simplify(Uint32Array.from(list), pos, 3, n * 3, 0.03, ['LockBorder'])[0]));
  const index = [...run(face, faceGoal), ...run(body, goal - faceGoal), ...keepTris];
  // Compact to the vertices still used.
  const used = [...new Set(index)];
  const at = new Map(used.map((v, i) => [v, i]));
  const out = new THREE.BufferGeometry();
  for (const name of Object.keys(geo.attributes)) {
    const src = geo.attributes[name];
    const arr = new src.array.constructor(used.length * src.itemSize);
    used.forEach((o, i) => { for (let c = 0; c < src.itemSize; c++) arr[i * src.itemSize + c] = src.array[o * src.itemSize + c]; });
    out.setAttribute(name, new THREE.BufferAttribute(arr, src.itemSize, src.normalized));
  }
  out.setIndex(index.map((v) => at.get(v)));
  return out;
}

// ------------------------------------------------------------------ main
await MeshoptSimplifier.ready;
const joints = { male: mannequinJoints('male'), female: mannequinJoints('female') };
for (const [sx, j] of Object.entries(joints)) {
  for (const need of ['spine_02', 'spine_03', 'neck_01', 'Head', 'upperarm_l', 'lowerarm_l', 'hand_l', 'middle_01_l', 'pinky_01_l', 'thigh_l', 'calf_l', 'foot_l']) {
    if (!j[need]) throw new Error(`${sx}: joint ${need} not recoverable from guests.bin`);
  }
}
const avatars = CAST.map((c) => loadAvatar(c, joints[c.sex]));

// Atlas layout (2048 × 4096): a 1024 × 512 slot per avatar (body | head), the fabric in the
// free slot, the hair (256²) in the strip at the bottom (v < 1/8).
const AW = 2048; const AH = 4096; const HAIR_V = 512 / AH;
const rect = (x, y, w, h) => [x / AW, 1 - (y + h) / AH, w / AW, h / AH]; // image px (top-left) → uv rect
const slots = avatars.map((av, i) => {
  const x = (i % 2) * 1024; const y = Math.floor(i / 2) * 512;
  const hx = (i % 8) * 256; const hy = 3584 + Math.floor(i / 8) * 256;
  return { body: rect(x, y, 512, 512), head: rect(x + 512, y, 512, 512), hair: rect(hx, hy, 256, 256) };
});
const fabricPx = [(avatars.length % 2) * 1024, Math.floor(avatars.length / 2) * 512, 512, 512];
const fabric = rect(...fabricPx);
// Inset the uv rects a little so bilinear filtering never reaches the neighbour.
const inset = (r, px = 2) => [r[0] + px / AW, r[1] + px / AH, r[2] - (2 * px) / AW, r[3] - (2 * px) / AH];
slots.forEach((s) => { s.body = inset(s.body); s.head = inset(s.head); s.hair = inset(s.hair); s.fabric = inset(fabric, 8); });

// Masks need to know which body part each texel belongs to: the triangles in texture space.
const job = {
  size: [AW, AH], hairV: HAIR_V, fabric: fabricPx,
  avatars: avatars.map((av, i) => {
    const tris = { body: [], head: [], hair: [] };
    for (const t of av.tris) {
      const kind = av.vtx[t[0]].kind;
      const cls = clsOf(domBone(av.vtx[t[0]].w));
      const key = kind === KIND.hair ? 'hair' : kind === KIND.head ? 'head' : 'body';
      tris[key].push([...t.flatMap((v) => av.vtx[v].uv), cls]);
    }
    const x = (i % 2) * 1024; const y = Math.floor(i / 2) * 512;
    return {
      id: av.entry.id, sex: av.entry.sex, legs: av.entry.legs || 'covered', tex: av.tex, tris,
      px: { body: [x, y, 512, 512], head: [x + 512, y, 512, 512], hair: [(i % 8) * 256, 3584 + Math.floor(i / 8) * 256, 256, 256] },
    };
  }),
};
const jobFile = path.join(outDir, '.people-atlas-job.json');
fs.writeFileSync(jobFile, JSON.stringify(job));
const atlasOut = JSON.parse(execFileSync('python3', ['-I', path.join(here, 'people-atlas.py'), jobFile, path.join(outDir, 'people.webp')], { maxBuffer: 1 << 26 }).toString());
fs.unlinkSync(jobFile);

const bodies = {};
const blobs = [];
let offset = 0;
const add = (typed) => {
  const b = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
  const pad = (4 - (offset % 4)) % 4;
  if (pad) { blobs.push(Buffer.alloc(pad)); offset += pad; }
  const at = offset; blobs.push(b); offset += b.length;
  return [at, typed.length];
};
function emit(id, geo, extra) {
  const n = geo.attributes.position.count;
  const pos = new Float32Array(geo.attributes.position.array);
  const nor = new Int8Array(n * 3);
  const nv = geo.attributes.normal.array;
  for (let i = 0; i < n; i++) {
    const l = Math.hypot(nv[i * 3], nv[i * 3 + 1], nv[i * 3 + 2]) || 1;
    for (let c = 0; c < 3; c++) nor[i * 3 + c] = Math.round((nv[i * 3 + c] / l) * 127);
  }
  const uv = new Uint16Array(n * 2);
  for (let i = 0; i < n * 2; i++) uv[i] = Math.round(THREE.MathUtils.clamp(geo.attributes.uv.array[i], 0, 1) * 65535);
  const j = Uint8Array.from(geo.attributes.fvJoint.array, Math.round);
  const w = Uint8Array.from(geo.attributes.fvWeight.array, Math.round);
  const part = Uint8Array.from(geo.attributes.fvPart.array, Math.round);
  const index = Uint16Array.from(geo.index.array);
  let top = 0;
  for (let i = 0; i < n; i++) if (part[i] === 0) top = Math.max(top, pos[i * 3 + 1]);
  bodies[id] = {
    ...extra, vertices: n, triangles: index.length / 3,
    position: add(pos), normal: add(nor), uv: add(uv), skinIndex: add(j), skinWeight: add(w), part: add(part), index: add(index),
  };
  return top;
}
const fitArray = (fit) => {
  const out = new Float32Array(NAMES.length * 12);
  NAMES.forEach((n, i) => {
    const e = fit[n].elements; // column-major
    for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) out[i * 12 + r * 4 + c] = e[c * 4 + r];
  });
  return out;
};

avatars.forEach((av, i) => {
  const { id, sex } = av.entry;
  const gains = atlasOut[id];
  const fit = add(fitArray(av.fit));
  const skirt = sex === 'female' ? makeSkirt(av, { hemY: 0.07, flare: 0.12 }) : null;
  const hi = pack(av, skirt, slots[i]);
  // Height of the person (without the skirt): the top of the head in the fitted pose.
  const fitM = av.fit;
  let height = 0;
  for (const v of av.vtx) {
    if (v.kind < 0) continue;
    const q = v3();
    for (const [bn, x] of Object.entries(v.w)) q.add(v.p.clone().applyMatrix4(fitM[bn]).multiplyScalar(x));
    height = Math.max(height, q.y / Object.values(v.w).reduce((s, x) => s + x, 0));
  }
  const common = { sex, bonesFrom: sex, fit, height, gain: gains.gain, skirt: !!skirt };
  emit(id, hi, common);
  const loSrc = pack(av, null, slots[i]);
  // Hair cards stay as they are (a simplified card loses its shape and its alpha).
  const lo = simplify(loSrc, LO_TRIS, (v) => loSrc.attributes.uv.getY(v) < HAIR_V, (v) => (loSrc.attributes.uv.getX(v) * 2) % 1 >= 0.5);
  emit(`${id}Lo`, lo, { ...common, skirt: false, lod: id });
  console.log(id, av.name, 'tris', bodies[id].triangles, 'lo', bodies[`${id}Lo`].triangles, 'height', height.toFixed(3), 'gain', gains.gain.map((g) => g.toFixed(2)).join('/'));
  if (id === BRIDE_FROM) {
    const gown = makeSkirt(av, { hemY: 0.0, flare: 0.36, rings: 18, segs: 48, margin: 0.03, legsW: 0.35 });
    const b = pack(av, gown, slots[i]);
    emit('bride', b, { ...common, skirt: true, role: 'bride' });
    console.log('bride tris', bodies.bride.triangles);
  }
});

const header = {
  version: 1, atlas: 'people.webp', atlasSize: [AW, AH], hairV: HAIR_V, bones: NAMES.length,
  guestsBytes: guestsBuf.length, fabricGain: atlasOut.fabric, bodies,
  credits: 'Microsoft Rocketbox avatars, MIT License, Copyright (c) 2020 Microsoft',
};
const hj = Buffer.from(JSON.stringify(header));
const head = Buffer.alloc(8);
head.write('FVP1', 0, 'ascii');
head.writeUInt32LE(hj.length, 4);
const pad = Buffer.alloc((4 - ((8 + hj.length) % 4)) % 4, 0x20);
// The JSON is padded with spaces so the binary part starts 4-byte aligned.
const hjPadded = Buffer.concat([hj, pad]);
head.writeUInt32LE(hjPadded.length, 4);
fs.writeFileSync(path.join(outDir, 'people.bin'), Buffer.concat([head, hjPadded, ...blobs]));
console.log('people.bin', (8 + hjPadded.length + offset) / 1e6, 'MB');
