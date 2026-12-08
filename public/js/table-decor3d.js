// 3D table decor: round guest tables and the head table, dressed as at a real wedding.
// Chiavari or covered chairs with a bow, a tablecloth with folds down to the floor, an optional
// overlay, place settings (charger, plate, napkin, cutlery, two glasses) and a centerpiece.
//
// Every table is a handful of draw calls: the unit geometries are built once and shared, chairs and
// place settings are InstancedMeshes. On low quality the place settings are hidden.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { pbrSet, PBR_TILE } from './textures.js';
import { seeded } from './prop-layout.js';
import { chairCount, CHAIR_OFFSET } from './guest-layout.js';
import { resolveDecor, placeSettingSpots, headTableSeats } from './table-decor.js';

export const TABLE_HEIGHT = 0.76;
/** Geometries shared by every table (never disposed with a table). */
export const decorSharedGeos = new Set();

const cache = new Map();
function shared(key, build) {
  if (!cache.has(key)) {
    const g = build();
    if (g.isBufferGeometry) decorSharedGeos.add(g);
    else for (const x of Object.values(g)) if (x && x.isBufferGeometry) decorSharedGeos.add(x);
    cache.set(key, g);
  }
  return cache.get(key);
}

// ------------------------------------------------------------------ helpers
const _a = new THREE.Vector3(); const _b = new THREE.Vector3(); const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4(); const _up = new THREE.Vector3(0, 1, 0); const _one = new THREE.Vector3(1, 1, 1);

/** A round rod from a to b ([x, y, z]). */
function rod(a, b, r, seg = 8) {
  _a.set(...a); _b.set(...b);
  const len = _a.distanceTo(_b);
  const g = new THREE.CylinderGeometry(r, r, len, seg, 1, false);
  _q.setFromUnitVectors(_up, _b.clone().sub(_a).normalize());
  g.applyMatrix4(_m.compose(_a.clone().add(_b).multiplyScalar(0.5), _q, _one));
  return g;
}
const lathe = (pts, seg = 24) => new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), seg);
const at = (g, x, y, z, rx = 0, ry = 0, rz = 0) => g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz))).translate(x, y, z);
/** Merge geometries that may differ in attributes (keeps position / normal / uv only). */
function merge(geos) {
  const clean = geos.map((g) => {
    const n = g.index ? g.toNonIndexed() : g.clone();
    for (const k of Object.keys(n.attributes)) if (!['position', 'normal', 'uv'].includes(k)) n.deleteAttribute(k);
    if (!n.attributes.uv) n.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((n.attributes.position.count) * 2), 2));
    return n;
  });
  const out = mergeGeometries(clean, false);
  for (const g of geos) g.dispose();
  for (const g of clean) g.dispose();
  return out;
}

// ------------------------------------------------------------------ chairs (seat centre at the origin, back towards +z)
function chiavariGeometry() {
  return shared('chiavari', () => {
    const r = 0.011; const parts = [];
    const fx = 0.19; const fz = -0.18; const bz = 0.19;
    for (const s of [-1, 1]) {
      parts.push(rod([s * fx, 0, fz], [s * fx, 0.45, fz], r));
      parts.push(rod([s * (fx + 0.005), 0, bz + 0.03], [s * fx, 0.45, bz], r));
      parts.push(rod([s * fx, 0.45, bz], [s * 0.18, 0.93, bz + 0.05], r));
      parts.push(rod([s * fx, 0.16, fz], [s * fx, 0.16, bz + 0.015], r * 0.7)); // side stretcher
      parts.push(rod([s * fx, 0.43, fz], [s * fx, 0.43, bz], r)); // seat rail
    }
    parts.push(rod([-fx, 0.16, fz], [fx, 0.16, fz], r * 0.7));
    parts.push(rod([-fx, 0.43, fz], [fx, 0.43, fz], r));
    parts.push(rod([-fx, 0.43, bz], [fx, 0.43, bz], r));
    // The back: three rails and the slim spindles of a Chiavari.
    for (const [y, rr] of [[0.56, r * 0.8], [0.74, r * 0.8], [0.92, r * 1.2]]) {
      const z = bz + 0.05 * ((y - 0.45) / 0.48);
      parts.push(rod([-0.185, y, z], [0.185, y, z], rr));
    }
    for (const x of [-0.11, -0.055, 0, 0.055, 0.11]) parts.push(rod([x, 0.45, bz + 0.005], [x, 0.92, bz + 0.05], r * 0.6, 6));
    return merge(parts);
  });
}
function cushionGeometry() {
  return shared('cushion', () => at(new RoundedBoxGeometry(0.4, 0.05, 0.4, 2, 0.02), 0, 0.475, 0));
}
/** Chair with a fabric cover: seat block, back and the sash with a bow behind. */
function coverGeometry() {
  return shared('cover', () => {
    const seat = new THREE.BoxGeometry(0.46, 0.48, 0.46, 1, 4, 1);
    const p = seat.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i); const k = 1 + ((0.24 - y) / 0.48) * 0.08; // flares to the floor
      p.setXYZ(i, p.getX(i) * k, y + 0.24, p.getZ(i) * k);
    }
    seat.computeVertexNormals();
    const back = at(new RoundedBoxGeometry(0.44, 0.5, 0.07, 3, 0.03), 0, 0.72, 0.205, -0.08);
    return merge([seat, back]);
  });
}
function sashGeometry() {
  return shared('sash', () => {
    const band = at(new RoundedBoxGeometry(0.47, 0.11, 0.095, 2, 0.02), 0, 0.68, 0.205, -0.08);
    const parts = [band];
    for (const s of [-1, 1]) {
      const loop = new THREE.TorusGeometry(0.055, 0.017, 6, 14);
      loop.scale(1, 0.65, 0.45);
      parts.push(at(loop, s * 0.055, 0.69, 0.265, 0, 0, s * 0.35));
      parts.push(at(new THREE.BoxGeometry(0.05, 0.28, 0.008), s * 0.035, 0.53, 0.262, -0.05, 0, s * 0.16));
    }
    parts.push(at(new THREE.SphereGeometry(0.024, 10, 8), 0, 0.685, 0.262));
    return merge(parts);
  });
}

// ------------------------------------------------------------------ cloth
/**
 * A round tablecloth: top disc and a skirt with soft folds that open towards the hem.
 * `drop` = how far it hangs (0.75 = to the floor), `lift` raises it (overlay on top of the cloth).
 */
function clothGeometry(radius, drop, lift = 0, scallop = 0) {
  const key = `cloth:${radius.toFixed(3)}:${drop}:${lift}:${scallop}`;
  return shared(key, () => {
    const top = TABLE_HEIGHT + lift;
    const folds = Math.max(10, Math.round((Math.PI * 2 * radius) / 0.2));
    const nu = folds * 8; const nv = 12;
    const pos = []; const uv = []; const idx = [];
    for (let j = 0; j <= nv; j++) {
      const t = j / nv;
      const y = top - 0.025 - t * (drop - 0.025);
      for (let i = 0; i <= nu; i++) {
        const a = (i / nu) * Math.PI * 2;
        const f = Math.sin(a * folds);
        const hem = scallop ? scallop * t * t * (0.5 + 0.5 * Math.cos(a * folds * 2)) : 0;
        const rr = radius + 0.012 + Math.pow(t, 1.4) * (0.04 + 0.028 * f) + 0.006 * (1 - t);
        pos.push(Math.cos(a) * rr, y + hem, Math.sin(a) * rr);
        uv.push((a * radius) / PBR_TILE.linen, ((top - y) / PBR_TILE.linen));
      }
    }
    const row = nu + 1;
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const a = j * row + i; const b = a + 1; const c = a + row; const d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
    // Rounded edge from the top disc into the skirt.
    const skirt = new THREE.BufferGeometry();
    skirt.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    skirt.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    skirt.setIndex(idx);
    skirt.computeVertexNormals(); // the index winds counter-clockwise seen from outside
    const edge = lathe([[radius - 0.01, top], [radius + 0.008, top - 0.006], [radius + 0.018, top - 0.025]], nu);
    const disc = new THREE.CircleGeometry(radius - 0.01, 64).rotateX(-Math.PI / 2).translate(0, top, 0);
    const uvd = disc.attributes.uv;
    for (let i = 0; i < uvd.count; i++) uvd.setXY(i, (disc.attributes.position.getX(i)) / PBR_TILE.linen, (disc.attributes.position.getZ(i)) / PBR_TILE.linen);
    return merge([skirt, edge, disc]);
  });
}

// ------------------------------------------------------------------ place setting (guest towards +z, on the cloth)
function settingGeometries() {
  return shared('setting', () => {
    const y = TABLE_HEIGHT + 0.002;
    const charger = new THREE.CylinderGeometry(0.155, 0.155, 0.008, 40).translate(0, y + 0.004, 0.02);
    const plate = lathe([[0, 0], [0.095, 0], [0.12, 0.007], [0.133, 0.016], [0.134, 0.018]], 32).translate(0, y + 0.0105, 0.02);
    // Napkin folded in a standing triangle on the plate.
    const napkin = new THREE.ConeGeometry(0.06, 0.11, 3, 1).scale(1, 1, 0.35).translate(0, y + 0.083, 0.02);
    const silver = merge([
      at(new THREE.BoxGeometry(0.022, 0.004, 0.19), -0.165, y + 0.002, 0.02),
      at(new THREE.BoxGeometry(0.022, 0.004, 0.18), -0.195, y + 0.002, 0.03),
      at(new THREE.BoxGeometry(0.018, 0.004, 0.21), 0.165, y + 0.002, 0.02),
      at(new THREE.BoxGeometry(0.026, 0.004, 0.18), 0.195, y + 0.002, 0.03),
      at(new THREE.BoxGeometry(0.11, 0.004, 0.016), 0, y + 0.002, -0.17),
    ]);
    const glass = merge([
      lathe([[0, 0], [0.034, 0], [0.034, 0.003], [0.004, 0.007], [0.004, 0.1], [0.022, 0.112], [0.037, 0.145], [0.039, 0.18], [0.036, 0.205]], 18).translate(0.07, y, -0.19),
      lathe([[0, 0], [0.03, 0], [0.031, 0.004], [0.004, 0.009], [0.004, 0.11], [0.02, 0.125], [0.03, 0.17], [0.028, 0.215]], 18).translate(0.135, y, -0.145),
      lathe([[0, 0], [0.031, 0], [0.035, 0.115]], 18).translate(0.2, y, -0.095),
    ]);
    return { charger, plate, napkin, silver, glass };
  });
}

// ------------------------------------------------------------------ flowers
/** A mound of roses (and leaves) on a sphere cap: radius, height of the cap, how many blooms. */
function bloomGeometry(key, radius, cap, count, seed) {
  return shared(`bloom:${key}`, () => {
    const rnd = seeded(seed);
    const roses = []; const leaves = []; const accent = [];
    for (let i = 0; i < count; i++) {
      // Fibonacci points on the cap.
      const k = (i + 0.5) / count;
      const yy = 1 - k * cap; const rr = Math.sqrt(Math.max(0, 1 - yy * yy));
      const a = i * 2.39996;
      const s = 0.028 + rnd() * 0.016;
      const g = new THREE.IcosahedronGeometry(s, 1);
      const p = g.attributes.position;
      for (let v = 0; v < p.count; v++) { const f = 1 + (rnd() - 0.5) * 0.25; p.setXYZ(v, p.getX(v) * f, p.getY(v) * f * 0.8, p.getZ(v) * f); }
      g.computeVertexNormals();
      at(g, Math.cos(a) * rr * radius, yy * radius, Math.sin(a) * rr * radius);
      (rnd() < 0.22 ? accent : roses).push(g);
      if (rnd() < 0.35) {
        const l = new THREE.IcosahedronGeometry(0.03, 0).scale(1.6, 0.35, 0.8);
        leaves.push(at(l, Math.cos(a) * rr * radius * 1.12, yy * radius - 0.02, Math.sin(a) * rr * radius * 1.12, rnd() - 0.5, a, rnd() - 0.5));
      }
    }
    return { roses: merge(roses), accent: merge(accent), leaves: merge(leaves) };
  });
}

function flowerMeshes(bloom, d) {
  const g = new THREE.Group();
  const col = new THREE.Color(d.flowers);
  g.add(new THREE.Mesh(bloom.roses, new THREE.MeshStandardMaterial({ color: col, roughness: 0.75 })));
  g.add(new THREE.Mesh(bloom.accent, new THREE.MeshStandardMaterial({ color: col.clone().lerp(new THREE.Color(0xfff8f0), 0.65), roughness: 0.75 })));
  g.add(new THREE.Mesh(bloom.leaves, new THREE.MeshStandardMaterial({ color: 0x4f6b45, roughness: 0.7 })));
  return g;
}

// ------------------------------------------------------------------ candles
/** Candle flames (one InstancedMesh) that flicker; returns the mesh. */
function flames(spots, animated, seed) {
  const geo = shared('flame', () => new THREE.SphereGeometry(0.011, 8, 6).scale(1, 2.2, 1).translate(0, 0.018, 0));
  const mat = new THREE.MeshBasicMaterial({ color: 0xffb060, toneMapped: false });
  const mesh = new THREE.InstancedMesh(geo, mat, spots.length);
  spots.forEach((p, i) => mesh.setMatrixAt(i, _m.makeTranslation(p[0], p[1], p[2])));
  mesh.userData.noCast = true;
  const ph = seed % 10;
  animated.push((t) => {
    const f = 1.5 + 0.45 * Math.sin(t * 13 + ph) * Math.sin(t * 7.3 + ph * 2);
    mat.color.setRGB(f, f * 0.6, f * 0.22);
  });
  return mesh;
}
function candleWax(spots) {
  // spots: [x, y, z, height, radius]
  const parts = spots.map(([x, y, z, h, r]) => new THREE.CylinderGeometry(r, r, h, 14).translate(x, y + h / 2, z));
  return merge(parts);
}

// ------------------------------------------------------------------ centerpieces (table centre, on the cloth)
function centerpiece(d, animated, seed, mats) {
  const g = new THREE.Group();
  const y0 = TABLE_HEIGHT + 0.002;
  const lights = [];
  if (d.centerpiece === 'tall') {
    const stand = shared('trumpet', () => lathe([[0, 0], [0.12, 0], [0.12, 0.01], [0.05, 0.03], [0.022, 0.12], [0.015, 0.42], [0.03, 0.56], [0.09, 0.6], [0.1, 0.612]], 32));
    const m = new THREE.Mesh(stand, mats.gold); m.position.y = y0; g.add(m);
    const ball = flowerMeshes(bloomGeometry('tall', 0.2, 1.45, 90, 11), d);
    ball.position.y = y0 + 0.6 + 0.12;
    g.add(ball);
    for (let i = 0; i < 3; i++) { const a = (i / 3) * Math.PI * 2 + 0.5; lights.push([Math.cos(a) * 0.22, y0, Math.sin(a) * 0.22, 0.06, 0.03]); }
  } else if (d.centerpiece === 'low') {
    const mirror = new THREE.Mesh(shared('mirror', () => new THREE.CylinderGeometry(0.3, 0.3, 0.008, 48)), mats.mirror);
    mirror.position.y = y0 + 0.004; mirror.userData.noCast = true; g.add(mirror);
    const mound = flowerMeshes(bloomGeometry('low', 0.2, 0.75, 70, 23), d);
    mound.scale.set(1, 0.6, 1); mound.position.y = y0 - 0.02;
    g.add(mound);
    lights.push([0.0, y0 + 0.008, 0.0, 0.32, 0.035], [0.12, y0 + 0.008, 0.08, 0.24, 0.032], [-0.1, y0 + 0.008, -0.1, 0.18, 0.03]);
    for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; lights.push([Math.cos(a) * 0.27, y0 + 0.008, Math.sin(a) * 0.27, 0.05, 0.025]); }
  } else if (d.centerpiece === 'candelabra') {
    const col = shared('candelabra', () => {
      const parts = [lathe([[0, 0], [0.11, 0], [0.11, 0.012], [0.035, 0.04], [0.02, 0.1], [0.035, 0.14], [0.016, 0.2], [0.016, 0.5], [0.032, 0.53], [0.03, 0.56], [0, 0.56]], 24)];
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
        const c = new THREE.CubicBezierCurve3(new THREE.Vector3(0, 0.36, 0), new THREE.Vector3(Math.cos(a) * 0.12, 0.3, Math.sin(a) * 0.12), new THREE.Vector3(Math.cos(a) * 0.2, 0.36, Math.sin(a) * 0.2), new THREE.Vector3(Math.cos(a) * 0.2, 0.46, Math.sin(a) * 0.2));
        parts.push(new THREE.TubeGeometry(c, 16, 0.009, 6, false));
        parts.push(new THREE.CylinderGeometry(0.03, 0.018, 0.03, 16).translate(Math.cos(a) * 0.2, 0.47, Math.sin(a) * 0.2));
      }
      return merge(parts);
    });
    const m = new THREE.Mesh(col, mats.gold); m.position.y = y0; g.add(m);
    lights.push([0, y0 + 0.56, 0, 0.2, 0.012]);
    for (let i = 0; i < 4; i++) { const a = (i / 4) * Math.PI * 2 + Math.PI / 4; lights.push([Math.cos(a) * 0.2, y0 + 0.485, Math.sin(a) * 0.2, 0.2, 0.012]); }
    const ring = flowerMeshes(bloomGeometry('ring', 0.17, 2, 40, 37), d);
    ring.scale.set(1, 0.25, 1); ring.position.y = y0 + 0.03;
    g.add(ring);
  } else {
    for (let i = 0; i < 3; i++) { const a = (i / 3) * Math.PI * 2; lights.push([Math.cos(a) * 0.1, y0, Math.sin(a) * 0.1, 0.06, 0.03]); }
  }
  if (lights.length) {
    const wax = new THREE.Mesh(candleWax(lights), mats.wax);
    g.add(wax);
    g.add(flames(lights.map(([x, y, z, h]) => [x, y + h, z]), animated, seed));
  }
  return g;
}

// ------------------------------------------------------------------ materials
function materials(d) {
  const linen = (rx = 1, ry = 1) => pbrSet('linen', rx, ry);
  const chairMetal = {
    'chiavari-gold': { color: 0xc9a45c, metalness: 0.75, roughness: 0.32 },
    'chiavari-silver': { color: 0xc4c8cf, metalness: 0.85, roughness: 0.28 },
    'chiavari-white': { color: 0xf1efea, metalness: 0, roughness: 0.4 },
    'chiavari-clear': { color: 0xffffff, metalness: 0, roughness: 0.05, transparent: true, opacity: 0.38 },
  }[d.chairs];
  return {
    cloth: new THREE.MeshStandardMaterial({ color: new THREE.Color(d.cloth), roughness: 0.9, ...linen(), normalScale: new THREE.Vector2(0.5, 0.5), side: THREE.DoubleSide }),
    overlay: d.overlay ? new THREE.MeshPhysicalMaterial({ color: new THREE.Color(d.overlay), roughness: 0.6, sheen: 0.8, sheenRoughness: 0.4, sheenColor: new THREE.Color(d.overlay).lerp(new THREE.Color(0xffffff), 0.4), ...linen(), side: THREE.DoubleSide }) : null,
    frame: chairMetal ? new THREE.MeshStandardMaterial(chairMetal) : null,
    cushion: new THREE.MeshStandardMaterial({ color: new THREE.Color(d.cushion), roughness: 0.85 }),
    cover: new THREE.MeshStandardMaterial({ color: 0xf5f3ef, roughness: 0.82, ...linen(2, 2), normalScale: new THREE.Vector2(0.35, 0.35) }),
    sash: new THREE.MeshPhysicalMaterial({ color: new THREE.Color(d.sash), roughness: 0.45, sheen: 1, sheenRoughness: 0.3, sheenColor: new THREE.Color(d.sash).lerp(new THREE.Color(0xffffff), 0.5) }),
    gold: new THREE.MeshStandardMaterial({ color: 0xd0ac62, metalness: 0.85, roughness: 0.28, side: THREE.DoubleSide }),
    charger: new THREE.MeshStandardMaterial({ color: 0xe3c88e, metalness: 0.55, roughness: 0.35 }),
    porcelain: new THREE.MeshStandardMaterial({ color: 0xfbfaf7, roughness: 0.18, metalness: 0, side: THREE.DoubleSide }),
    napkin: new THREE.MeshStandardMaterial({ color: new THREE.Color(d.overlay || d.sash), roughness: 0.85 }),
    silver: new THREE.MeshStandardMaterial({ color: 0xeef0f3, metalness: 0.6, roughness: 0.3 }),
    glass: new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.04, metalness: 0, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide, specularIntensity: 1, clearcoat: 1 }),
    mirror: new THREE.MeshStandardMaterial({ color: 0xdfe3e8, metalness: 1, roughness: 0.06 }),
    wax: new THREE.MeshStandardMaterial({ color: 0xfbf5e8, roughness: 0.55, emissive: 0x3a2008, emissiveIntensity: 0.6 }),
  };
}

/** Chairs as InstancedMeshes; places = [{ x, z, heading }] with heading = rotation about y. */
function chairs(places, d, mats) {
  const out = [];
  const inst = (geo, mat) => {
    const m = new THREE.InstancedMesh(geo, mat, places.length);
    places.forEach((p, i) => m.setMatrixAt(i, _m.compose(_a.set(p.x, 0, p.z), _q.setFromAxisAngle(_up, p.heading), _one)));
    out.push(m);
  };
  if (d.chairs === 'cover') { inst(coverGeometry(), mats.cover); inst(sashGeometry(), mats.sash); } else { inst(chiavariGeometry(), mats.frame); inst(cushionGeometry(), mats.cushion); }
  return out;
}

/** Place settings as InstancedMeshes (a group the caller can hide on low quality). */
function settings(places, mats) {
  const geos = settingGeometries();
  const g = new THREE.Group();
  for (const [k, mat] of [['charger', mats.charger], ['plate', mats.porcelain], ['napkin', mats.napkin], ['silver', mats.silver], ['glass', mats.glass]]) {
    const m = new THREE.InstancedMesh(geos[k], mat, places.length);
    places.forEach((p, i) => m.setMatrixAt(i, _m.compose(_a.set(p.x, 0, p.z), _q.setFromAxisAngle(_up, p.heading), _one)));
    m.userData.noCast = k !== 'napkin';
    g.add(m);
  }
  return g;
}

function hideOnLow(group, animated, ctx) {
  animated.push(() => { group.visible = !ctx || ctx.quality !== 'low'; });
}

// ------------------------------------------------------------------ public
/** A round guest table, fully dressed. Returns nothing: adds to root, animations to `animated`. */
export function buildRoundTable(root, p, decor, animated, ctx, seed = 1) {
  const d = resolveDecor(decor);
  const mats = materials(d);
  const r = p.diameter / 2;
  root.add(new THREE.Mesh(clothGeometry(r, TABLE_HEIGHT), mats.cloth));
  if (mats.overlay) root.add(new THREE.Mesh(clothGeometry(r + 0.015, 0.36, 0.004, 0.05), mats.overlay));
  const n = chairCount(p.diameter);
  const rr = r + CHAIR_OFFSET;
  // heading: the chair's back (+z) points away from the table.
  const seats = Array.from({ length: n }, (_, i) => { const a = (i / n) * Math.PI * 2; return { x: Math.cos(a) * rr, z: Math.sin(a) * rr, heading: Math.PI / 2 - a }; });
  for (const m of chairs(seats, d, mats)) root.add(m);
  if (d.tableware) {
    const spots = placeSettingSpots(p.diameter, n).map((s) => ({ x: s.x, z: s.z, heading: Math.PI / 2 - s.angle }));
    const set = settings(spots, mats);
    hideOnLow(set, animated, ctx);
    root.add(set);
  }
  root.add(centerpiece(d, animated, seed, mats));
}

/** The head table (bride and groom): pleated skirt, flower garland, chairs and settings behind. */
export function buildHeadTable(root, p, decor, animated, ctx, seed = 1) {
  const d = resolveDecor(decor);
  const mats = materials(d);
  const w = p.width; const dp = p.depth; const H = TABLE_HEIGHT;
  const top = new THREE.Mesh(new RoundedBoxGeometry(w + 0.04, 0.03, dp + 0.04, 2, 0.012), mats.cloth);
  top.position.y = H - 0.012;
  root.add(top);
  // Pleated skirt on the front and both sides.
  const pleated = (len) => {
    const seg = Math.max(8, Math.round(len / 0.012));
    const g = new THREE.PlaneGeometry(len, H - 0.02, seg, 1);
    const pp = g.attributes.position;
    for (let i = 0; i < pp.count; i++) pp.setZ(i, 0.007 * Math.sin((pp.getX(i) / 0.1) * Math.PI * 2));
    g.computeVertexNormals();
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (pp.getX(i) + len / 2) / PBR_TILE.linen, (pp.getY(i) + H / 2) / PBR_TILE.linen);
    return g;
  };
  const skirtMat = mats.overlay || mats.cloth;
  const front = new THREE.Mesh(pleated(w + 0.04), skirtMat); front.position.set(0, (H - 0.02) / 2, dp / 2 + 0.035);
  const left = new THREE.Mesh(pleated(dp + 0.04), skirtMat); left.position.set(-w / 2 - 0.035, (H - 0.02) / 2, 0); left.rotation.y = -Math.PI / 2;
  const right = left.clone(); right.position.x = w / 2 + 0.035; right.rotation.y = Math.PI / 2;
  const back = new THREE.Mesh(new THREE.BoxGeometry(w + 0.02, H - 0.02, dp), mats.cloth); back.position.y = (H - 0.02) / 2;
  root.add(back, front, left, right);
  // Garland of flowers along the front edge.
  const garland = new THREE.Group();
  const per = 0.32; const k = Math.max(3, Math.round(w / per));
  for (let i = 0; i < k; i++) {
    const x = -w / 2 + (i + 0.5) * (w / k);
    const f = flowerMeshes(bloomGeometry(`garland:${i % 4}`, 0.13, 0.9, 16, 50 + (i % 4)), d);
    f.position.set(x, H - 0.05 - Math.abs(Math.sin((i / k) * Math.PI * 3)) * 0.05, dp / 2 + 0.06);
    f.scale.set(1.2, 0.75, 0.7);
    garland.add(f);
  }
  root.add(garland);
  // The couple sits behind, facing the guests (+z).
  const xs = headTableSeats(w);
  const seats = xs.map((x) => ({ x, z: -dp / 2 - CHAIR_OFFSET, heading: Math.PI }));
  for (const m of chairs(seats, d, mats)) root.add(m);
  if (d.tableware) {
    const set = settings(xs.map((x) => ({ x, z: -dp / 2 + 0.2, heading: Math.PI })), mats);
    hideOnLow(set, animated, ctx);
    root.add(set);
  }
  // Candles along the table.
  const lights = [];
  for (let i = 0; i < Math.max(2, Math.round(w / 0.9)); i++) {
    const x = -w / 2 + 0.35 + (i * (w - 0.7)) / Math.max(1, Math.round(w / 0.9) - 1);
    lights.push([x, H, dp / 2 - 0.15, 0.08 + (i % 2) * 0.06, 0.03]);
  }
  root.add(new THREE.Mesh(candleWax(lights), mats.wax));
  root.add(flames(lights.map(([x, y, z, h]) => [x, y + h, z]), animated, seed));
}
