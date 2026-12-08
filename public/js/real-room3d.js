// Scanned venue in the 3D scene (Polycam / Scaniverse GLB, Matterport MatterPak converted on import).
//
// A scan's texture is a photo of the hall with its own light "baked" in. It is drawn twice:
// - as emissive (the hall as photographed), scaled by the house-light slider and Night show;
// - as albedo, so the show lights, gobos and shadows land on the real walls and floor.
// The floor triangles become a separate mesh so the floor can gloss / reflect like the virtual one.
import * as THREE from 'three';
import { alignMatrix4 } from './real-room.js';

const WHITE = new THREE.Color(1, 1, 1);

/** Material for one scan material: texture (or colour / vertex colours) as albedo and as baked light. */
export function bakedMaterial(src) {
  const map = (src && src.map) || null;
  const vertexColors = !!(src && src.vertexColors);
  const color = map ? WHITE : (src && src.color) || WHITE;
  const mat = new THREE.MeshStandardMaterial({
    map, color: color.clone(), emissive: color.clone(), emissiveMap: map, emissiveIntensity: 1,
    roughness: 0.92, metalness: 0, side: THREE.FrontSide, vertexColors,
  });
  mat.envMapIntensity = 0.12;
  mat.userData.baked = true;
  mat.userData.albedo = color.clone();
  if (vertexColors) {
    // three.js multiplies only the albedo by vertex colours: the baked light needs them too.
    mat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\n#if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )\n\ttotalEmissiveRadiance *= vColor.rgb;\n#endif');
    };
    mat.customProgramCacheKey = () => 'baked-vc';
  }
  return mat;
}

/**
 * Baked light level (emissive) and how much of the lit albedo shows: with the house lights up
 * the photo already holds the light, so the hall's own ambient must not add a second copy.
 */
export function setBakedLevel(root, emissive, albedo) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of [].concat(o.material)) {
      if (!m || !m.userData.baked) continue;
      m.emissiveIntensity = emissive;
      m.color.copy(m.userData.albedo).multiplyScalar(albedo);
    }
  });
}

/** Shrinks a texture whose image is larger than `max` px on its longest side (keeps the original otherwise). */
export function limitTexture(tex, max) {
  const img = tex && tex.image;
  if (!img || !max) return tex;
  const w = img.width || img.videoWidth || 0;
  const h = img.height || img.videoHeight || 0;
  if (Math.max(w, h) <= max) return tex;
  const k = max / Math.max(w, h);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * k));
  canvas.height = Math.max(1, Math.round(h * k));
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  if (typeof img.close === 'function') img.close();
  tex.image = canvas;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Index lists of the floor triangles (facing up, within `tol` m of y = 0 after `matrix`) and the rest.
 * geometry: BufferGeometry in file units; matrix: THREE.Matrix4 file → project metres.
 */
export function splitFloor(geometry, matrix, tol = 0.12) {
  const pos = geometry.attributes.position;
  const n = geometry.index ? geometry.index.count : pos.count;
  const idx = geometry.index ? geometry.index.array : null;
  const at = (k) => (idx ? idx[k] : k);
  const e = matrix.elements;
  const Y = (i) => e[1] * pos.getX(i) + e[5] * pos.getY(i) + e[9] * pos.getZ(i) + e[13];
  const X = (i) => e[0] * pos.getX(i) + e[4] * pos.getY(i) + e[8] * pos.getZ(i);
  const Z = (i) => e[2] * pos.getX(i) + e[6] * pos.getY(i) + e[10] * pos.getZ(i);
  const big = pos.count > 65535;
  const floor = big ? new Uint32Array(n) : new Uint16Array(n);
  const rest = big ? new Uint32Array(n) : new Uint16Array(n);
  let nf = 0;
  let nr = 0;
  // Which way the floor's triangles wind, as three.js will draw them (a mirroring matrix swaps front and back).
  const mirrored = matrix.determinant() < 0;
  let inward = 0;
  let outward = 0;
  for (let t = 0; t + 2 < n; t += 3) {
    const a = at(t); const b = at(t + 1); const c = at(t + 2);
    const ya = Y(a); const yb = Y(b); const yc = Y(c);
    let isFloor = Math.abs(ya) < tol && Math.abs(yb) < tol && Math.abs(yc) < tol;
    if (isFloor) {
      // Normal (direction only, so the translation doesn't matter); a mirrored matrix flips it, hence abs.
      const ux = X(b) - X(a); const uy = yb - ya; const uz = Z(b) - Z(a);
      const vx = X(c) - X(a); const vy = yc - ya; const vz = Z(c) - Z(a);
      const nx = uy * vz - uz * vy; const ny = uz * vx - ux * vz; const nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      isFloor = len > 0 && Math.abs(ny) / len > 0.85;
      if (isFloor) { if ((ny > 0) !== mirrored) inward++; else outward++; }
    }
    const out = isFloor ? floor : rest;
    const k = isFloor ? nf : nr;
    out[k] = a; out[k + 1] = b; out[k + 2] = c;
    if (isFloor) nf += 3; else nr += 3;
  }
  return { floor: floor.subarray(0, nf), rest: rest.subarray(0, nr), inward, outward };
}

/** Geometry that shares the attributes of `g` with its own triangle list. */
function withIndex(g, index) {
  const out = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(g.attributes)) out.setAttribute(name, attr);
  out.setIndex(new THREE.BufferAttribute(index, 1));
  return out;
}

/**
 * Meshes of a loaded scan, placed with the alignment. `source`: the loaded glTF scene (file units),
 * `materials`: Map source material → baked material. Returns { group, floors: Mesh[], triangles }.
 */
export function buildScanMeshes(source, materials, align) {
  const M = new THREE.Matrix4().fromArray(alignMatrix4(align));
  const group = new THREE.Group();
  group.name = 'scan';
  const floors = [];
  let triangles = 0;
  let inward = 0;
  let outward = 0;
  const used = new Set();
  source.updateMatrixWorld(true);
  source.traverse((o) => {
    if (!o.isMesh || !o.geometry || !o.geometry.attributes.position) return;
    const world = new THREE.Matrix4().multiplyMatrices(M, o.matrixWorld);
    const mat = materials.get(o.material) || bakedMaterial(o.material);
    if (!materials.has(o.material)) materials.set(o.material, mat);
    used.add(mat);
    const split = splitFloor(o.geometry, world);
    const { floor, rest } = split;
    inward += split.inward;
    outward += split.outward;
    triangles += (floor.length + rest.length) / 3;
    for (const [index, isFloor] of [[rest, false], [floor, true]]) {
      if (!index.length) continue;
      const mesh = new THREE.Mesh(withIndex(o.geometry, index), mat);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(world);
      mesh.userData.scan = true;
      mesh.userData.scanShared = true; // materials and textures belong to the cache
      mesh.userData.isRoom = true;
      mesh.raycast = () => {}; // millions of triangles: clicks use the room box instead (scanCatcher)
      if (isFloor) { mesh.userData.floor = true; floors.push(mesh); }
      group.add(mesh);
    }
  });
  // "Dollhouse" view: only the sides facing into the room are drawn, so from outside the near
  // walls vanish and the hall shows. Scans face inward; one that winds the other way gets its back sides.
  const side = outward > inward ? THREE.BackSide : THREE.FrontSide;
  for (const m of used) if (m.side !== side) { m.side = side; m.needsUpdate = true; }
  return { group, floors, triangles, side };
}

/**
 * Invisible floor, walls and ceiling at the scan's room box: mouse picking (mount on a wall,
 * aim at the floor) without testing every scan triangle.
 */
export function scanCatcher(w, d, hgt) {
  const g = new THREE.Group();
  g.name = 'scan-catcher';
  const mat = new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide });
  const plane = (pw, ph, pos, rot) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(pw, ph), mat);
    m.position.set(...pos);
    m.rotation.set(...rot);
    m.userData.isRoom = true;
    m.castShadow = false;
    m.receiveShadow = false;
    g.add(m);
  };
  plane(w, d, [0, 0, 0], [-Math.PI / 2, 0, 0]);
  plane(w, d, [0, hgt, 0], [Math.PI / 2, 0, 0]);
  plane(w, hgt, [0, hgt / 2, -d / 2], [0, 0, 0]);
  plane(w, hgt, [0, hgt / 2, d / 2], [0, Math.PI, 0]);
  plane(d, hgt, [-w / 2, hgt / 2, 0], [0, Math.PI / 2, 0]);
  plane(d, hgt, [w / 2, hgt / 2, 0], [0, -Math.PI / 2, 0]);
  return g;
}

/** Positions (file units, world transforms applied) and index of every mesh of a loaded scan, for autoAlign. */
export function scanPositions(source) {
  source.updateMatrixWorld(true);
  const parts = [];
  let nv = 0;
  let ni = 0;
  source.traverse((o) => {
    if (!o.isMesh || !o.geometry || !o.geometry.attributes.position) return;
    parts.push(o);
    nv += o.geometry.attributes.position.count;
    ni += o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count;
  });
  const positions = new Float32Array(nv * 3);
  const index = new Uint32Array(ni);
  const v = new THREE.Vector3();
  let pv = 0;
  let pi = 0;
  for (const o of parts) {
    const pos = o.geometry.attributes.position;
    const base = pv;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      positions[pv * 3] = v.x; positions[pv * 3 + 1] = v.y; positions[pv * 3 + 2] = v.z;
      pv++;
    }
    if (o.geometry.index) { const a = o.geometry.index.array; for (let k = 0; k < a.length; k++) index[pi++] = base + a[k]; } else { for (let k = 0; k < pos.count; k++) index[pi++] = base + k; }
  }
  return { positions, index };
}

// ------------------------------------------------------------------ 360° panorama
/**
 * Material that paints a 360° panorama onto any surface by its direction from the spot where
 * the photo was taken (exact seen from there), as albedo and as baked light (setBakedLevel).
 * capture: { x, y, z } camera position in the world; worldToImage: column-major 3×3 (pano-math).
 */
export function panoMaterial(texture, capture, worldToImage) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 1, roughness: 0.92, metalness: 0, side: THREE.FrontSide });
  mat.envMapIntensity = 0.12;
  mat.userData.baked = true;
  mat.userData.albedo = new THREE.Color(1, 1, 1);
  const uniforms = {
    uPano: { value: texture },
    uPanoCam: { value: new THREE.Vector3(capture.x, capture.y, capture.z) },
    uPanoRot: { value: new THREE.Matrix3().fromArray(worldToImage) },
  };
  mat.userData.pano = uniforms;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPanoWorld;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvPanoWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPanoWorld;\nuniform sampler2D uPano;\nuniform vec3 uPanoCam;\nuniform mat3 uPanoRot;')
      // No mipmaps (the u seam would show a line): plain linear sampling by direction.
      .replace('#include <map_fragment>', 'vec3 panoDir = normalize(uPanoRot * (vPanoWorld - uPanoCam));\nvec3 panoColor = texture2D(uPano, equirectUv(panoDir)).rgb;\ndiffuseColor.rgb *= panoColor;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= panoColor;');
  };
  mat.customProgramCacheKey = () => 'pano';
  return mat;
}

/** Closed box (faces inward) for the panorama when there is no scan: the room as fitted from the corners. */
export function panoBox(w, d, hgt, material) {
  const g = new THREE.Group();
  g.name = 'pano-room';
  const box = new THREE.Mesh(new THREE.BoxGeometry(w, hgt, d), material);
  box.geometry.translate(0, hgt / 2, 0);
  // Faces inward: flip the winding so FrontSide shows from inside.
  const idx = box.geometry.index.array;
  for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
  box.geometry.computeVertexNormals();
  box.userData.isRoom = true;
  box.userData.pano = true;
  g.add(box);
  // A separate floor (same material) so it receives shadows / gloss like the room floor.
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(w, d), material);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = 0.002;
  floor.userData.isRoom = true;
  floor.userData.pano = true;
  floor.userData.floor = true;
  g.add(floor);
  return g;
}
