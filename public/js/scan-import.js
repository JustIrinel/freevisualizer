// Import of a scanned venue: Polycam / Scaniverse / 3D Scanner App (.glb) or a Matterport
// MatterPak (.zip with .obj + .mtl + .jpg, or those files picked together).
// Everything runs in the page: the files are read, measured and aligned here, then one .glb
// goes to the server (/api/models, stored by content hash) and the project keeps room.scan.
import * as THREE from 'three';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { gltfLoader } from './models3d.js';
import { readZip } from './zip-lite.js';
import { autoAlign } from './real-room.js';
import { limitTexture, scanPositions } from './real-room3d.js';
import { tr } from './i18n.js';

export const SCAN_WARN_TRIANGLES = 1500000;
export const SCAN_MAX_TRIANGLES = 6000000;
export const SCAN_MAX_TEXTURE = 4096;
export const SCAN_MAX_UPLOAD = 500 * 1024 * 1024;
const IMAGE_EXT = /\.(jpe?g|png|webp)$/i;
const GREY = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN4+P/LfwAJrwPYjZrBXQAAAABJRU5ErkJggg==';

const base = (name) => String(name).split(/[\\/]/).pop().toLowerCase();

/** Triangles of every mesh in a scene. */
export function countTriangles(root) {
  let n = 0;
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const g = o.geometry;
    n += (g.index ? g.index.count : g.attributes.position?.count || 0) / 3;
  });
  return Math.round(n);
}

/**
 * Which files of a pick / archive are the scan: { kind: 'glb', glb } or { kind: 'obj', obj, mtl, images: Map(basename → getter) }.
 * `entries`: [{ name, size, get: async () => ArrayBuffer | Uint8Array }]
 */
export function pickScanFiles(entries) {
  const glbs = entries.filter((e) => /\.glb$/i.test(e.name));
  const objs = entries.filter((e) => /\.obj$/i.test(e.name));
  if (objs.length) {
    // MatterPak: one textured mesh (the biggest .obj), its .mtl next to it; the point cloud (.xyz / .e57) is ignored.
    const obj = objs.sort((a, b) => (b.size || 0) - (a.size || 0))[0];
    const stem = base(obj.name).replace(/\.obj$/, '');
    const mtls = entries.filter((e) => /\.mtl$/i.test(e.name));
    const mtl = mtls.find((e) => base(e.name).replace(/\.mtl$/, '') === stem) || mtls[0] || null;
    const images = new Map(entries.filter((e) => IMAGE_EXT.test(e.name)).map((e) => [base(e.name), e]));
    return { kind: 'obj', obj, mtl, images };
  }
  if (glbs.length) return { kind: 'glb', glb: glbs.sort((a, b) => (b.size || 0) - (a.size || 0))[0] };
  return null;
}

/** File list (input / drop) → entries, opening .zip archives. */
async function entriesOf(files) {
  const out = [];
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      const zip = readZip(await f.arrayBuffer());
      for (const [name, get] of zip) {
        if (name.endsWith('/') || /(^|\/)__MACOSX\//.test(name)) continue;
        out.push({ name, size: 0, get });
      }
    } else {
      out.push({ name: f.name, size: f.size, get: () => f.arrayBuffer() });
    }
  }
  // Sizes inside an archive are only known once read: read the candidate meshes' sizes lazily.
  for (const e of out) {
    if (!e.size && /\.(obj|glb)$/i.test(e.name)) {
      const data = await e.get();
      e.size = data.byteLength;
      e.get = async () => data;
    }
  }
  return out;
}

/** OBJ + MTL + textures → scene (textures loaded). */
async function loadObj(pick, onProgress) {
  const urls = [];
  const blobUrl = async (entry) => {
    const data = await entry.get();
    const type = /\.png$/i.test(entry.name) ? 'image/png' : /\.webp$/i.test(entry.name) ? 'image/webp' : 'image/jpeg';
    const url = URL.createObjectURL(new Blob([data], { type }));
    urls.push(url);
    return url;
  };
  const byName = new Map();
  for (const [name, entry] of pick.images) byName.set(name, await blobUrl(entry));
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => byName.get(base(decodeURIComponent(url))) || (url.startsWith('blob:') || url.startsWith('data:') ? url : GREY));
  const done = new Promise((resolve) => { manager.onLoad = resolve; manager.onError = () => {}; });
  let started = false;
  manager.onStart = () => { started = true; };
  const loader = new OBJLoader(manager);
  if (pick.mtl) {
    const text = new TextDecoder().decode(await pick.mtl.get());
    const materials = new MTLLoader(manager).parse(text, '');
    materials.preload();
    loader.setMaterials(materials);
  }
  onProgress?.(tr('Citesc modelul OBJ…'));
  const scene = loader.parse(new TextDecoder().decode(await pick.obj.get()));
  if (started) await done;
  for (const u of urls) URL.revokeObjectURL(u);
  return scene;
}

/**
 * One mesh per material, world transforms applied, only position / normal / uv / color kept:
 * a scan with hundreds of pieces draws in a few calls, and the export holds what the room needs.
 */
export function mergeByMaterial(root) {
  root.updateMatrixWorld(true);
  const groups = new Map(); // material → [{ geometry, matrix, start, count }]
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes.position) return;
    const g = o.geometry;
    const total = g.index ? g.index.count : g.attributes.position.count;
    const mats = [].concat(o.material);
    const ranges = Array.isArray(o.material) && g.groups.length ? g.groups : [{ start: 0, count: total, materialIndex: 0 }];
    for (const r of ranges) {
      const mat = mats[r.materialIndex || 0] || mats[0];
      const count = Math.min(r.count, total - r.start);
      if (count <= 0) continue;
      if (!groups.has(mat)) groups.set(mat, []);
      groups.get(mat).push({ g, matrix: o.matrixWorld, start: r.start, count });
    }
  });
  const out = new THREE.Group();
  const nm = new THREE.Matrix3();
  const v = new THREE.Vector3();
  for (const [mat, parts] of groups) {
    const nVerts = parts.reduce((s, p) => s + p.count, 0);
    const hasUv = parts.some((p) => p.g.attributes.uv);
    const hasColor = parts.every((p) => p.g.attributes.color);
    const hasNormal = parts.every((p) => p.g.attributes.normal);
    const pos = new Float32Array(nVerts * 3);
    const nor = hasNormal ? new Float32Array(nVerts * 3) : null;
    const uv = hasUv ? new Float32Array(nVerts * 2) : null;
    const col = hasColor ? new Float32Array(nVerts * 3) : null;
    let k = 0;
    for (const p of parts) {
      const a = p.g.attributes;
      const idx = p.g.index ? p.g.index.array : null;
      nm.getNormalMatrix(p.matrix);
      for (let t = p.start; t < p.start + p.count; t++) {
        const i = idx ? idx[t] : t;
        v.fromBufferAttribute(a.position, i).applyMatrix4(p.matrix);
        pos[k * 3] = v.x; pos[k * 3 + 1] = v.y; pos[k * 3 + 2] = v.z;
        if (nor) { v.fromBufferAttribute(a.normal, i).applyMatrix3(nm).normalize(); nor[k * 3] = v.x; nor[k * 3 + 1] = v.y; nor[k * 3 + 2] = v.z; }
        if (uv && a.uv) { uv[k * 2] = a.uv.getX(i); uv[k * 2 + 1] = a.uv.getY(i); }
        if (col) { col[k * 3] = a.color.getX(i); col[k * 3 + 1] = a.color.getY(i); col[k * 3 + 2] = a.color.getZ(i); }
        k++;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    if (nor) geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); else geo.computeVertexNormals();
    if (uv) geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    if (col) geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    // Plain material the exporter writes cleanly (OBJ gives Phong); the scene turns it into the baked one.
    const m = new THREE.MeshStandardMaterial({ map: mat.map || null, color: mat.map ? 0xffffff : (mat.color || new THREE.Color(0xbbbbbb)), roughness: 1, metalness: 0, vertexColors: hasColor && !!mat.vertexColors });
    m.name = mat.name || '';
    out.add(new THREE.Mesh(geo, m));
  }
  return out;
}

/** Largest texture side in a scene. */
function largestTexture(root) {
  let max = 0;
  root.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of [].concat(o.material)) {
      const img = m && m.map && m.map.image;
      if (img) max = Math.max(max, img.width || 0, img.height || 0);
    }
  });
  return max;
}

/** POST with upload progress (a big scan takes a while even on localhost). */
function upload(bytes, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/models?ext=glb');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(tr('Urc sala pe server… {p}%', { p: Math.round((e.loaded / e.total) * 100) })); };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch (_) { /* not JSON */ }
      if (xhr.status === 200 && data.file) resolve(data.file); else reject(new Error(data.error || tr('upload eșuat')));
    };
    xhr.onerror = () => reject(new Error(tr('upload eșuat')));
    xhr.send(bytes);
  });
}

/**
 * Files picked by the user → { asset, format, name, triangles, warnings[], align (autoAlign result) }.
 * onProgress(text) reports each step.
 */
export async function importScan(files, { onProgress } = {}) {
  const list = [...files];
  if (!list.length) throw new Error(tr('Alege fișierul scanării.'));
  onProgress?.(tr('Deschid fișierele…'));
  const pick = pickScanFiles(await entriesOf(list));
  if (!pick) throw new Error(tr('Nu găsesc un model 3D: alege un .glb (Polycam, Scaniverse) sau arhiva .zip MatterPak (.obj + .mtl + .jpg).'));
  const warnings = [];
  let scene;
  let original = null;
  let format;
  let name;
  if (pick.kind === 'glb') {
    format = 'glb';
    name = base(pick.glb.name);
    onProgress?.(tr('Citesc modelul GLB…'));
    original = await pick.glb.get();
    try {
      scene = (await gltfLoader().parseAsync(original.buffer ? original.buffer.slice(original.byteOffset, original.byteOffset + original.byteLength) : original, '')).scene;
    } catch (err) {
      throw new Error(tr('Nu pot citi fișierul .glb ({err}). Exportă din nou din aplicația de scanare, fără compresie Draco.', { err: err.message }));
    }
  } else {
    format = list.some((f) => /\.zip$/i.test(f.name)) ? 'matterpak' : 'obj';
    name = base(pick.obj.name);
    if (!pick.mtl) warnings.push(tr('Lipsește fișierul .mtl: sala apare fără texturi (gri).'));
    scene = await loadObj(pick, onProgress);
  }
  const triangles = countTriangles(scene);
  if (!triangles) throw new Error(tr('Modelul nu conține suprafețe.'));
  if (triangles > SCAN_MAX_TRIANGLES) throw new Error(tr('Scanarea are {n} milioane de triunghiuri (maxim 6). Exportă la o calitate mai mică / simplificat.', { n: (triangles / 1e6).toFixed(1) }));
  if (triangles > SCAN_WARN_TRIANGLES) warnings.push(tr('Scanare mare ({n} milioane de triunghiuri): pe calculatoare mai slabe alege calitatea Medie.', { n: (triangles / 1e6).toFixed(1) }));
  onProgress?.(tr('Măsor sala și o așez pe podea…'));
  const { positions, index } = scanPositions(scene);
  const align = autoAlign(positions, index);
  // An untouched GLB within the limits goes up as it is (lossless and quick); else one clean GLB is written.
  let bytes = original;
  if (pick.kind !== 'glb' || largestTexture(scene) > SCAN_MAX_TEXTURE || (original && original.byteLength > SCAN_MAX_UPLOAD)) {
    onProgress?.(tr('Pregătesc modelul (texturi de cel mult {n} px)…', { n: SCAN_MAX_TEXTURE }));
    const merged = mergeByMaterial(scene);
    merged.traverse((o) => {
      if (o.isMesh && o.material.map) {
        limitTexture(o.material.map, SCAN_MAX_TEXTURE);
        o.material.map.userData.mimeType = 'image/jpeg';
      }
    });
    bytes = await new GLTFExporter().parseAsync(merged, { binary: true, maxTextureSize: SCAN_MAX_TEXTURE });
  }
  if (bytes.byteLength > SCAN_MAX_UPLOAD) throw new Error(tr('Modelul are {n} MB (maxim 500 MB). Exportă scanarea la o calitate mai mică.', { n: Math.round(bytes.byteLength / 1048576) }));
  const asset = await upload(bytes, onProgress);
  return { asset, format, name, triangles, warnings, align };
}
