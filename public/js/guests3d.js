// Animated wedding guests drawn as one InstancedMesh per body: realistic people (Microsoft
// Rocketbox avatars, MIT, baked by tools/bake-people.mjs into people.bin + people.webp) and,
// as the fallback, Quaternius' CC0 mannequins (tools/bake-guests.mjs → guests.bin), whose baked
// animation both use. The vertex shader does the skinning from a texture of baked bone matrices,
// so a crowd costs a few draw calls and no per-guest CPU work; each guest picks its clip, loop
// offset and clothes colours.
import * as THREE from 'three';
import { REGION_COUNT, loopOffset, avatarPool, personLook } from './guest-layout.js';

const ASSET_URL = new URL('../models/guests.bin', import.meta.url);
const PEOPLE_URL = new URL('../models/people.bin', import.meta.url);
let assetPromise = null;
let asset = null;

/**
 * Load (once) and parse the baked guests: the mannequins (guests.bin) and, when present, the
 * realistic Rocketbox people (people.bin + people.webp) that borrow their animation.
 * Resolves to null when unavailable (Node tests, missing file).
 */
export function loadGuests() {
  if (asset) return Promise.resolve(asset);
  if (!assetPromise) {
    const browser = typeof fetch === 'function' && typeof location !== 'undefined';
    assetPromise = (browser
      ? fetch(ASSET_URL).then((r) => (r.ok ? r.arrayBuffer() : null)).then(async (buf) => {
        if (!buf) return null;
        const a = parseGuests(buf);
        a.people = await loadPeople(a).catch((e) => { console.warn('people:', e); return null; });
        return (asset = a);
      })
      : Promise.resolve(null)).catch((e) => { console.warn('guests:', e); return null; });
  }
  return assetPromise;
}

async function loadPeople(guests) {
  const r = await fetch(PEOPLE_URL);
  if (!r.ok) return null;
  const people = parsePeople(await r.arrayBuffer(), guests);
  if (!people) return null;
  const tex = await new THREE.TextureLoader().loadAsync(new URL(people.header.atlas, PEOPLE_URL).href);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.premultiplyAlpha = false;
  people.atlas = tex;
  return people;
}

/** The parsed asset if it is already loaded (sync). */
export function guestsReady() { return asset; }

/** Parse guests.bin: { bodies: { male, female: { geometry, bones (DataTexture), clips } } }. */
export function parseGuests(buf) {
  const u8 = new Uint8Array(buf);
  if (String.fromCharCode(...u8.subarray(0, 4)) !== 'FVG1') throw new Error('guests.bin: bad magic');
  const len = new DataView(buf).getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(u8.subarray(8, 8 + len)));
  const base = 8 + len;
  const view = (T, [off, n]) => new T(buf, base + off, n);
  const bodies = {};
  for (const [name, b] of Object.entries(header.bodies)) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(view(Float32Array, b.position), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(view(Int8Array, b.normal), 3, true));
    g.setAttribute('fvJoint', new THREE.BufferAttribute(view(Uint8Array, b.skinIndex), 4));
    g.setAttribute('fvWeight', new THREE.BufferAttribute(view(Uint8Array, b.skinWeight), 4, true));
    g.setAttribute('fvRegion', new THREE.BufferAttribute(view(Uint8Array, b.region), 1));
    g.setIndex(new THREE.BufferAttribute(view(Uint16Array, b.index), 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    let tex = null; let clips = null;
    if (b.bones) {
      tex = new THREE.DataTexture(view(Uint16Array, b.bones), header.bones * 3, b.rows, THREE.RGBAFormat, THREE.HalfFloatType);
      tex.minFilter = tex.magFilter = THREE.NearestFilter;
      tex.generateMipmaps = false;
      tex.needsUpdate = true;
      clips = {};
      for (const c of b.clips) clips[c.name] = c;
    }
    bodies[name] = { geometry: g, bones: tex, clips, height: b.height, triangles: b.triangles, bonesFrom: b.bonesFrom };
  }
  // Low-detail bodies share the skeleton animation of their detailed body.
  for (const b of Object.values(bodies)) if (b.bonesFrom) { b.bones = bodies[b.bonesFrom].bones; b.clips = bodies[b.bonesFrom].clips; }
  return { header, bodies };
}

/**
 * Parse people.bin (realistic guests). Each body borrows the bone texture and clips of the
 * mannequin body named in `bonesFrom`, plus its own fit matrices (see tools/bake-people.mjs).
 * Returns { header, bodies, ids: { male: [...], female: [...] } } or null if it does not match.
 */
export function parsePeople(buf, guests) {
  const u8 = new Uint8Array(buf);
  if (String.fromCharCode(...u8.subarray(0, 4)) !== 'FVP1') throw new Error('people.bin: bad magic');
  const len = new DataView(buf).getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(u8.subarray(8, 8 + len)));
  if (!guests || header.bones !== guests.header.bones) return null;
  const base = 8 + len;
  const view = (T, [off, n]) => new T(buf, base + off, n);
  const bodies = {};
  const ids = { male: [], female: [] };
  for (const [id, b] of Object.entries(header.bodies)) {
    const src = guests.bodies[b.bonesFrom];
    if (!src || !src.bones) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(view(Float32Array, b.position), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(view(Int8Array, b.normal), 3, true));
    g.setAttribute('uv', new THREE.BufferAttribute(view(Uint16Array, b.uv), 2, true));
    g.setAttribute('fvJoint', new THREE.BufferAttribute(view(Uint8Array, b.skinIndex), 4));
    g.setAttribute('fvWeight', new THREE.BufferAttribute(view(Uint8Array, b.skinWeight), 4, true));
    g.setAttribute('fvPart', new THREE.BufferAttribute(view(Uint8Array, b.part), 1));
    g.setIndex(new THREE.BufferAttribute(view(Uint16Array, b.index), 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    const fit = new THREE.DataTexture(view(Float32Array, b.fit), header.bones * 3, 1, THREE.RGBAFormat, THREE.FloatType);
    fit.minFilter = fit.magFilter = THREE.NearestFilter;
    fit.generateMipmaps = false;
    fit.needsUpdate = true;
    bodies[id] = {
      geometry: g, bones: src.bones, clips: src.clips, fit, textured: true, height: b.height, triangles: b.triangles,
      gain: b.gain, sex: b.sex, skirt: b.skirt, lod: b.lod || null, role: b.role || null,
    };
    if (!b.lod && !b.role && ids[b.sex]) ids[b.sex].push(id);
  }
  return { header, bodies, ids, fabricGain: header.fabricGain || 1, hairV: header.hairV || 0.125, atlas: null };
}

// ------------------------------------------------------------------ shader
const HEAD = /* glsl */`
uniform highp sampler2D fvBones;
uniform float fvBeat;
uniform float fvTime;
attribute vec4 fvAnim;   // first row, frames, loop offset, beats per loop (>0) or -seconds
attribute vec4 fvJoint;
attribute vec4 fvWeight;
mat4 fvBone(int row, int b) {
  int x = b * 3;
  vec4 r0 = texelFetch(fvBones, ivec2(x, row), 0);
  vec4 r1 = texelFetch(fvBones, ivec2(x + 1, row), 0);
  vec4 r2 = texelFetch(fvBones, ivec2(x + 2, row), 0);
  return mat4(r0.x, r1.x, r2.x, 0.0, r0.y, r1.y, r2.y, 0.0, r0.z, r1.z, r2.z, 0.0, r0.w, r1.w, r2.w, 1.0);
}
#ifdef FV_FIT
uniform highp sampler2D fvFit;
mat4 fvFitM(int b) {
  int x = b * 3;
  vec4 r0 = texelFetch(fvFit, ivec2(x, 0), 0);
  vec4 r1 = texelFetch(fvFit, ivec2(x + 1, 0), 0);
  vec4 r2 = texelFetch(fvFit, ivec2(x + 2, 0), 0);
  return mat4(r0.x, r1.x, r2.x, 0.0, r0.y, r1.y, r2.y, 0.0, r0.z, r1.z, r2.z, 0.0, r0.w, r1.w, r2.w, 1.0);
}
#endif
mat4 fvSkin() {
  float u = fvAnim.w > 0.0 ? fract(fvAnim.z + fvBeat / fvAnim.w) : fract(fvAnim.z + fvTime / -fvAnim.w);
  float f = u * fvAnim.y;
  float f0 = floor(f);
  float w = f - f0;
  int r0 = int(fvAnim.x + f0);
  int r1 = int(fvAnim.x + mod(f0 + 1.0, fvAnim.y));
  mat4 m = mat4(0.0);
  for (int i = 0; i < 4; i++) {
    float wt = fvWeight[i];
    if (wt > 0.0) {
      int b = int(fvJoint[i] + 0.5);
#ifdef FV_FIT
      m += ((wt * (1.0 - w)) * fvBone(r0, b) + (wt * w) * fvBone(r1, b)) * fvFitM(b);
#else
      m += (wt * (1.0 - w)) * fvBone(r0, b) + (wt * w) * fvBone(r1, b);
#endif
    }
  }
  return m;
}
`;
const MANNEQUIN_HEAD = /* glsl */`
uniform highp sampler2D fvPal;
attribute float fvRegion;
`;
const PAL = 'vec4 fvP = texelFetch(fvPal, ivec2(int(fvRegion + 0.5), gl_InstanceID), 0);';
// Hidden parts (negative roughness) collapse to a point: no triangles drawn.
const POS = 'transformed = fvP.a < 0.0 ? vec3(0.0) : (fvM * vec4(transformed, 1.0)).xyz;';

function hook(material, uniforms, withColor) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    let vs = shader.vertexShader.replace('#include <common>', `#include <common>\n${HEAD}${MANNEQUIN_HEAD}${withColor ? 'varying vec3 fvColor;\nvarying float fvRough;\n' : ''}`);
    if (withColor) {
      vs = vs.replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\nmat4 fvM = fvSkin();\n${PAL}\nobjectNormal = mat3(fvM) * objectNormal;\nfvColor = fvP.rgb;\nfvRough = fvP.a;`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>\n${POS}`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 fvColor;\nvarying float fvRough;')
        .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( diffuse * fvColor, opacity );')
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp( fvRough, 0.04, 1.0 );');
    } else {
      vs = vs.replace('#include <begin_vertex>', `#include <begin_vertex>\nmat4 fvM = fvSkin();\n${PAL}\n${POS}`);
    }
    shader.vertexShader = vs;
  };
  material.customProgramCacheKey = () => (withColor ? 'fv-guests' : 'fv-guests-depth');
}

// Realistic people: textured, fitted skeleton, per-guest garment colours (fvLook: main colour +
// flags 1 = recolour the main garment, 2 = the second one, 4 = long skirt; fvLook2: second colour
// + the main garment's roughness).
const PEOPLE_VS = /* glsl */`
attribute float fvPart;
attribute vec4 fvLook;
attribute vec4 fvLook2;
`;
const PEOPLE_POS = /* glsl */`
bool fvSkirt = mod(floor(fvLook.w / 4.0 + 0.01), 2.0) > 0.5;
bool fvHide = fvPart > 1.5 ? fvSkirt : (fvPart > 0.5 && !fvSkirt);
transformed = fvHide ? vec3(0.0) : (fvM * vec4(transformed, 1.0)).xyz;`;
const PEOPLE_FS = /* glsl */`
uniform vec2 fvGain;
uniform float fvFabric;
uniform float fvHairV;
varying vec4 fvL1;
varying vec4 fvL2;
vec3 fvDye(vec3 tint, float l, float gain) { return tint * clamp(pow(l * gain, 0.5), 0.22, 1.7); }
`;
const PEOPLE_MAP = /* glsl */`
#ifdef USE_MAP
vec4 fvTex = texture2D( map, vMapUv );
bool fvHair = vMapUv.y < fvHairV;
if ( fvHair && fvTex.a < 0.5 ) discard;
vec3 fvC = fvTex.rgb;
float fvGarment = 0.0;
if ( !fvHair && fvTex.a < 0.97 ) {
  float fvLum = dot( fvTex.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
  int fvFlags = int( fvL1.w + 0.5 );
  if ( fvTex.a > 0.81 ) { fvC = fvDye( fvL1.rgb, fvLum, fvFabric ); fvGarment = 1.0; }
  else if ( fvTex.a > 0.5 ) { if ( ( fvFlags & 1 ) != 0 ) { fvC = fvDye( fvL1.rgb, fvLum, fvGain.x ); fvGarment = 1.0; } }
  else if ( ( fvFlags & 2 ) != 0 ) fvC = fvDye( fvL2.rgb, fvLum, fvGain.y );
}
diffuseColor.rgb *= fvC;
#endif
`;
const PEOPLE_DEPTH_MAP = /* glsl */`
#ifdef USE_MAP
vec4 fvTex = texture2D( map, vMapUv );
if ( vMapUv.y < fvHairV && fvTex.a < 0.5 ) discard;
#endif
`;

function hookPeople(material, uniforms, withColor) {
  material.defines = { ...(material.defines || {}), FV_FIT: '' };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    let vs = shader.vertexShader.replace('#include <common>', `#include <common>\n${HEAD}${PEOPLE_VS}${withColor ? 'varying vec4 fvL1;\nvarying vec4 fvL2;\n' : ''}`);
    if (withColor) {
      vs = vs.replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nmat4 fvM = fvSkin();\nobjectNormal = mat3(fvM) * objectNormal;\nfvL1 = fvLook;\nfvL2 = fvLook2;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>\n${PEOPLE_POS}`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${PEOPLE_FS}`)
        .replace('#include <map_fragment>', PEOPLE_MAP)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nif ( fvGarment > 0.5 && fvL2.w > 0.0 ) roughnessFactor = clamp( fvL2.w, 0.04, 1.0 );');
    } else {
      vs = vs.replace('#include <begin_vertex>', `#include <begin_vertex>\nmat4 fvM = fvSkin();\n${PEOPLE_POS}`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float fvHairV;')
        .replace('#include <map_fragment>', PEOPLE_DEPTH_MAP);
    }
    shader.vertexShader = vs;
  };
  material.customProgramCacheKey = () => (withColor ? 'fv-people' : `fv-people-depth-${material.type}`);
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();
const _c2 = new THREE.Color();

/** Own attribute objects over a body's arrays (no copy in memory): each crowd has its own GPU buffers. */
function ownGeometry(src) {
  const geo = new THREE.BufferGeometry();
  for (const [k, a] of Object.entries(src.geometry.attributes)) geo.setAttribute(k, new THREE.BufferAttribute(a.array, a.itemSize, a.normalized));
  geo.setIndex(new THREE.BufferAttribute(src.geometry.index.array, 1));
  geo.boundingBox = src.geometry.boundingBox;
  geo.boundingSphere = src.geometry.boundingSphere;
  return geo;
}

/**
 * Animated crowd. `people` from crowdLayout(), `dressed` from dressCrowd() (same order).
 * lowDetail: the ~2–3k-triangle bodies (seated guests, Medie quality).
 * realistic: use the Rocketbox people when loaded (guests.people); `avatarsPerSex` limits how
 * many different avatars one crowd uses (each is a draw call); `seed` picks them.
 * Returns { group, update(time, beat, dancing), dispose() }.
 */
export function createAnimatedCrowd(people, dressed, guests, { lowDetail = false, realistic = true, avatarsPerSex = 0, seed = 1 } = {}) {
  const group = new THREE.Group();
  const parts = [];
  const real = realistic && guests.people && guests.people.atlas ? guests.people : null;
  // Which body each guest uses (and, for the realistic ones, what it wears).
  const looks = dressed.map(() => null);
  const groups = new Map();
  if (real) {
    const pool = avatarPool(real.ids, seed, avatarsPerSex);
    pool.bride = !!real.bodies.bride;
    pool.groom = real.bodies.m1 ? 'm1' : null;
    pool.djMale = real.bodies.m6 ? 'm6' : null;
    pool.djFemale = real.bodies.f4 ? 'f4' : null;
    dressed.forEach((d, i) => {
      const look = personLook(d, i, seed, pool);
      if (d.avatar && real.bodies[d.avatar]) look.avatar = d.avatar; // a fixed avatar (tests, the DJ's choice)
      let id = look.avatar;
      if (lowDetail && real.bodies[`${id}Lo`]) id = `${id}Lo`;
      if (!real.bodies[id]) return;
      looks[i] = look;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(i);
    });
  }
  for (const body of ['male', 'female']) {
    const idx = [];
    dressed.forEach((d, i) => { if (!looks[i] && d.body === body) idx.push(i); });
    if (idx.length) groups.set(`~${body}`, idx);
  }

  for (const [key, idx] of groups) {
    const mannequin = key.startsWith('~');
    const body = mannequin ? key.slice(1) : key;
    const src = mannequin ? ((lowDetail && guests.bodies[`${body}Lo`]) || guests.bodies[body]) : real.bodies[body];
    const geo = ownGeometry(src);
    const anim = new THREE.InstancedBufferAttribute(new Float32Array(idx.length * 4), 4);
    anim.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('fvAnim', anim);
    let uniforms; let mat; let depth; let dist; let palTex = null;
    if (mannequin) {
      // Palette texture: one row per guest, one texel per region (linear RGB + roughness).
      const pal = new Float32Array(idx.length * REGION_COUNT * 4);
      idx.forEach((pi, k) => {
        dressed[pi].palette.forEach(([hex, rough], r) => {
          _c.setHex(hex); // sRGB hex → linear working colour
          pal.set([_c.r, _c.g, _c.b, rough], (k * REGION_COUNT + r) * 4);
        });
      });
      palTex = new THREE.DataTexture(pal, REGION_COUNT, idx.length, THREE.RGBAFormat, THREE.FloatType);
      palTex.minFilter = palTex.magFilter = THREE.NearestFilter;
      palTex.needsUpdate = true;
      uniforms = { fvBones: { value: src.bones }, fvPal: { value: palTex }, fvBeat: { value: 0 }, fvTime: { value: 0 } };
      mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7, metalness: 0 });
      hook(mat, uniforms, true);
      depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
      hook(depth, uniforms, false);
      dist = new THREE.MeshDistanceMaterial();
      hook(dist, uniforms, false);
    } else {
      const look1 = new Float32Array(idx.length * 4);
      const look2 = new Float32Array(idx.length * 4);
      idx.forEach((pi, k) => {
        const l = looks[pi];
        const flags = (l.main != null ? 1 : 0) + (l.second != null ? 2 : 0) + (l.skirt && src.skirt && l.main != null ? 4 : 0);
        _c.setHex(l.main ?? 0xffffff);
        _c2.setHex(l.second ?? 0xffffff);
        const rough = dressed[pi].body === 'female' ? (dressed[pi].palette[1] ? dressed[pi].palette[1][1] : 0.6) : 0.72;
        look1.set([_c.r, _c.g, _c.b, flags], k * 4);
        look2.set([_c2.r, _c2.g, _c2.b, l.main != null ? Math.max(0.3, rough) : 0], k * 4);
      });
      geo.setAttribute('fvLook', new THREE.InstancedBufferAttribute(look1, 4));
      geo.setAttribute('fvLook2', new THREE.InstancedBufferAttribute(look2, 4));
      uniforms = {
        fvBones: { value: src.bones }, fvFit: { value: src.fit }, fvBeat: { value: 0 }, fvTime: { value: 0 },
        fvGain: { value: new THREE.Vector2(src.gain[0], src.gain[1]) }, fvFabric: { value: real.fabricGain }, fvHairV: { value: real.hairV },
      };
      mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.72, metalness: 0, map: real.atlas });
      hookPeople(mat, uniforms, true);
      depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: real.atlas });
      hookPeople(depth, uniforms, false);
      dist = new THREE.MeshDistanceMaterial({ map: real.atlas });
      hookPeople(dist, uniforms, false);
    }
    const mesh = new THREE.InstancedMesh(geo, mat, idx.length);
    mesh.customDepthMaterial = depth;
    mesh.customDistanceMaterial = dist;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.guests = true;
    // Passes that draw the scene with one override material (the ambient-occlusion normal
    // pass) cannot skin the guests: they would show up in the bind pose, so skip them there.
    const own = new Set([mat, depth, dist]);
    mesh.onBeforeRender = (r, s, c, g, material) => {
      if (!own.has(material)) { mesh.userData.count = mesh.count; mesh.count = 0; }
    };
    mesh.onAfterRender = () => {
      if (mesh.userData.count !== undefined) { mesh.count = mesh.userData.count; mesh.userData.count = undefined; }
    };
    const base = idx.map((pi) => {
      const g = people[pi];
      const d = dressed[pi];
      const s = d.height / src.height * 1.02;
      // Realistic people have their own build: only a hint of the layout's girth.
      const girth = mannequin ? g.girth * 0.3 + 0.7 : (g.girth ?? 1) * 0.1 + 0.9;
      return { x: g.x, z: g.z, heading: g.heading, sx: s * girth, sy: s };
    });
    // Cheap picking: a box per guest instead of thousands of triangles each.
    mesh.raycast = (raycaster, hits) => raycastBoxes(mesh, base, raycaster, hits);
    group.add(mesh);
    parts.push({ body, mesh, idx, anim, base, uniforms, palTex, mats: [mat, depth, dist], clips: src.clips, state: null });
  }

  const setClips = (part, dancing) => {
    const { idx, anim, clips } = part;
    idx.forEach((pi, k) => {
      const d = dressed[pi];
      const c = clips[dancing ? d.clip : d.rest] || clips.idle;
      anim.setXYZW(k, c.row, c.frames, loopOffset(c, d.beatOffset, d.phase), c.beats > 0 ? c.beats : -c.seconds);
    });
    anim.needsUpdate = true;
    part.state = dancing;
  };

  const place = (part, time, dancing) => {
    const { mesh, base, idx } = part;
    for (let k = 0; k < base.length; k++) {
      const b = base[k];
      const d = dressed[idx[k]];
      // Dancers turn a little now and then; the couple face each other.
      const turn = dancing && d.clip !== 'sway' ? d.turn * 0.45 * Math.sin(time * 0.23 + d.phase * 6.28) : 0;
      _q.setFromAxisAngle(_up, b.heading + turn);
      const off = hidden.has(idx[k]) ? 0 : 1;
      mesh.setMatrixAt(k, _m.compose(_p.set(b.x, 0, b.z), _q, _s.set(b.sx * off, b.sy * off, b.sx * off)));
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    // Animated limbs reach a bit outside the bind pose bounds.
    if (mesh.boundingSphere) mesh.boundingSphere.radius += 1;
  };

  let lastTurn = -1;
  const hidden = new Set();
  return {
    group,
    meshes: parts.map((p) => p.mesh),
    /** Realistic people in this crowd (false: all mannequins). */
    realistic: !!real && parts.some((p) => !p.palTex),
    /** time: seconds, beat: beats since start (time·BPM/60), dancing: the show is on. */
    update(time, beat, dancing) {
      for (const part of parts) {
        if (part.state !== dancing) { setClips(part, dancing); place(part, time, dancing); }
        part.uniforms.fvBeat.value = beat;
        part.uniforms.fvTime.value = time;
      }
      // Turning is slow: refresh the matrices ~10× a second.
      if (dancing && time - lastTurn > 0.1) {
        lastTurn = time;
        for (const part of parts) place(part, time, dancing);
      }
    },
    /** Hide / show one person (index into `people`), e.g. the couple while they sit at their table. */
    setHidden(i, on) {
      if (hidden.has(i) === !!on) return;
      if (on) hidden.add(i); else hidden.delete(i);
      for (const part of parts) if (part.idx.includes(i)) part.state = null;
    },
    /** Switch one person (index into `people`) to another clip, e.g. the DJ's routine. */
    setClip(i, name) {
      const d = dressed[i];
      if (!d || (d.clip === name && d.rest === name)) return;
      d.clip = name; d.rest = name;
      for (const part of parts) if (part.idx.includes(i)) part.state = null;
    },
    dispose() {
      for (const p of parts) {
        p.mesh.geometry.dispose();
        if (p.palTex) p.palTex.dispose();
        for (const m of p.mats) m.dispose();
        p.mesh.dispose();
      }
    },
  };
}

const _box = new THREE.Box3();
const _ray = new THREE.Ray();
const _inv = new THREE.Matrix4();
const _hit = new THREE.Vector3();
function raycastBoxes(mesh, base, raycaster, hits) {
  _inv.copy(mesh.matrixWorld).invert();
  _ray.copy(raycaster.ray).applyMatrix4(_inv);
  for (let k = 0; k < base.length; k++) {
    const b = base[k];
    const h = 1.75 * b.sy; const r = 0.24 * b.sx;
    _box.min.set(b.x - r, 0, b.z - r); _box.max.set(b.x + r, h, b.z + r);
    if (!_ray.intersectBox(_box, _hit)) continue;
    _hit.applyMatrix4(mesh.matrixWorld);
    const distance = raycaster.ray.origin.distanceTo(_hit);
    if (distance < raycaster.near || distance > raycaster.far) continue;
    hits.push({ distance, point: _hit.clone(), object: mesh, instanceId: k });
  }
}
