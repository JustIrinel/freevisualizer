// Venue interiors: a banquet / wedding hall and a neutral empty room, with
// house lights (chandeliers, cove light) that can be dimmed.
import * as THREE from 'three';
import {
  concreteTexture, curtainTexture, windowTexture, cofferTexture, repeated, pbrSet, PBR_TILE,
} from './textures.js';
import { tr } from './i18n.js';
import { resolveRoomFeatures, chandelierSpots, windowSpots, drapeWidth } from './room-features.js';

export const ROOM_STYLES = { banquet: tr('Sală de evenimente (nuntă)'), plain: tr('Sală goală'), dark: tr('Club (întunecat)') };

const room = (mesh) => { mesh.userData.isRoom = true; return mesh; };

/** Wavy plane for curtains (folds along X); velvet (window drapes) or a light weave (chiffon drape). */
function curtain(width, height, color, folds = 10, fabric = 'velvet') {
  const geo = new THREE.PlaneGeometry(width, height, folds * 6, 1);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setZ(i, Math.sin((pos.getX(i) / width) * Math.PI * 2 * folds) * 0.05);
  geo.computeVertexNormals();
  const tex = repeated(curtainTexture(), Math.max(1, width / 1.6), 1);
  const cloth = pbrSet(fabric, width / PBR_TILE[fabric], height / PBR_TILE[fabric]);
  const mat = fabric === 'velvet'
    ? new THREE.MeshPhysicalMaterial({ color, map: tex, normalMap: cloth.normalMap, roughnessMap: cloth.roughnessMap, roughness: 0.9, sheen: 1, sheenRoughness: 0.45, sheenColor: new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.35), side: THREE.DoubleSide })
    : new THREE.MeshStandardMaterial({ color, map: tex, normalMap: cloth.normalMap, roughnessMap: cloth.roughnessMap, roughness: 0.85, side: THREE.DoubleSide });
  return room(new THREE.Mesh(geo, mat));
}

/** A wall with plaster, optional wainscoting / rails and windows; built in local XY (facing +Z). */
function wall(len, hgt, color, windows, { wainscot = true, curtainColor = 0x7a2232 } = {}) {
  const g = new THREE.Group();
  const plaster = room(new THREE.Mesh(new THREE.PlaneGeometry(len, hgt), new THREE.MeshStandardMaterial({ color, ...pbrSet('plaster', len / PBR_TILE.plaster, hgt / PBR_TILE.plaster), normalScale: new THREE.Vector2(0.5, 0.5), roughness: wainscot ? 0.92 : 0.95 })));
  plaster.position.y = hgt / 2;
  g.add(plaster);
  const trim = new THREE.MeshStandardMaterial({ color: 0xf5f2ec, roughness: 0.5 });
  if (wainscot) addWainscot(g, len, hgt, trim);
  for (const x of windows) {
    const wy = Math.min(2.55, hgt / 2 + 0.2);
    const wHgt = Math.min(2.6, hgt - 1.2);
    const win = room(new THREE.Mesh(new THREE.PlaneGeometry(1.5, wHgt), new THREE.MeshBasicMaterial({ map: windowTexture() })));
    win.position.set(x, wy, 0.02);
    const frame = room(new THREE.Mesh(new THREE.BoxGeometry(1.7, wHgt + 0.2, 0.06), trim));
    frame.position.set(x, wy, 0.0);
    g.add(frame, win);
    for (const s of [-1, 1]) {
      const c = curtain(0.8, hgt - 0.5, curtainColor, 4);
      c.position.set(x + s * 1.05, (hgt - 0.5) / 2 + 0.1, 0.12);
      g.add(c);
    }
  }
  return g;
}

function addWainscot(g, len, hgt, trim) {
  const wh = 1.05;
  const wains = room(new THREE.Mesh(new THREE.PlaneGeometry(len, wh), new THREE.MeshStandardMaterial({ color: 0xf2eee6, ...pbrSet('wainscot', Math.max(1, Math.round(len / PBR_TILE.wainscot)), 1), roughness: 0.5 })));
  wains.position.set(0, wh / 2, 0.012);
  g.add(wains);
  const rail = room(new THREE.Mesh(new THREE.BoxGeometry(len, 0.06, 0.05), trim));
  rail.position.set(0, wh, 0.025);
  const skirt = room(new THREE.Mesh(new THREE.BoxGeometry(len, 0.14, 0.03), trim));
  skirt.position.set(0, 0.07, 0.015);
  const crown = room(new THREE.Mesh(new THREE.BoxGeometry(len, 0.18, 0.12), trim));
  crown.position.set(0, hgt - 0.09, 0.06);
  g.add(rail, skirt, crown);
}

/** Crystal chandelier: gold frame, candle bulbs, crystal drops and one point light. */
function chandelier(scale = 1) {
  const g = new THREE.Group();
  const gold = new THREE.MeshStandardMaterial({ color: 0xc8a25a, metalness: 0.9, roughness: 0.28 });
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.9, 8), gold);
  stem.position.y = 0.45;
  g.add(stem);
  const bulbs = [];
  const crystals = [];
  for (const [r, y, n] of [[0.55, 0, 10], [0.32, 0.28, 6]]) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.018, 8, 48), gold);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = y;
    g.add(ring);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      bulbs.push(new THREE.Vector3(Math.cos(a) * r, y + 0.12, Math.sin(a) * r));
      crystals.push(new THREE.Vector3(Math.cos(a + 0.3) * r, y - 0.12, Math.sin(a + 0.3) * r));
      crystals.push(new THREE.Vector3(Math.cos(a) * r * 0.75, y - 0.2, Math.sin(a) * r * 0.75));
    }
  }
  const bowl = new THREE.Mesh(new THREE.SphereGeometry(0.16, 20, 12, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), gold);
  bowl.position.y = -0.02;
  g.add(bowl);
  const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffd9a0, toneMapped: false });
  const bulbMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.03, 10, 8), bulbMat, bulbs.length);
  const m = new THREE.Matrix4();
  bulbs.forEach((p, i) => bulbMesh.setMatrixAt(i, m.makeTranslation(p.x, p.y, p.z)));
  const crystalMat = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.2, roughness: 0.05, transparent: true, opacity: 0.75, emissive: 0xffe6c0, emissiveIntensity: 0 });
  const crystalMesh = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.035), crystalMat, crystals.length);
  crystals.forEach((p, i) => crystalMesh.setMatrixAt(i, m.compose(p, new THREE.Quaternion(), new THREE.Vector3(1, 1.8, 1))));
  g.add(bulbMesh, crystalMesh);
  const light = new THREE.PointLight(0xffc98a, 0, 0, 2);
  light.position.y = 0.05;
  g.add(light);
  g.scale.setScalar(scale);
  g.traverse((o) => { o.userData.isRoom = true; o.raycast = () => {}; });
  return { group: g, light, bulbMat, crystalMat };
}

/** Modern chandelier: a glowing LED ring on three thin cables. */
function modernChandelier() {
  const g = new THREE.Group();
  const metal = new THREE.MeshStandardMaterial({ color: 0x2a2a2e, metalness: 0.8, roughness: 0.35 });
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 1.2, 4), metal);
    cable.position.set(Math.cos(a) * 0.6, 0.6, Math.sin(a) * 0.6);
    g.add(cable);
  }
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.6, 0.035, 10, 64), metal);
  ring.rotation.x = Math.PI / 2;
  const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffe2b8, toneMapped: false });
  const led = new THREE.Mesh(new THREE.TorusGeometry(0.6, 0.012, 6, 64), bulbMat);
  led.rotation.x = Math.PI / 2;
  led.position.y = -0.03;
  g.add(ring, led);
  const light = new THREE.PointLight(0xffd8a8, 0, 0, 2);
  light.position.y = -0.1;
  g.add(light);
  g.traverse((o) => { o.userData.isRoom = true; o.raycast = () => {}; });
  return { group: g, light, bulbMat, crystalMat: null };
}

let uplightTex = null;
/** Soft wash for uplighting: bright at the floor, fading up the wall and to the sides. */
function uplightTexture() {
  if (uplightTex) return uplightTex;
  const W = 32; const H = 64;
  const data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = (x + 0.5) / W - 0.5; const v = (y + 0.5) / H;
      const k = Math.exp(-((u * 2.6) ** 2) * 3) * (1 - v) ** 1.6;
      const i = (y * W + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = Math.round(255 * k);
      data[i + 3] = 255;
    }
  }
  uplightTex = new THREE.DataTexture(data, W, H);
  uplightTex.magFilter = THREE.LinearFilter;
  uplightTex.minFilter = THREE.LinearFilter;
  uplightTex.needsUpdate = true;
  return uplightTex;
}

/** Ceiling: flat, coffered, wooden beams or a draped fabric "tent"; it faces down only (the top view looks through). */
function ceiling(type, color, w, d, hgt) {
  const g = new THREE.Group();
  if (type === 'tent') {
    const geo = new THREE.PlaneGeometry(w, d, Math.min(160, Math.ceil(w * 3)), Math.min(140, Math.ceil(d * 3)));
    const pos = geo.attributes.position;
    const span = Math.max(w, d) / 2;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i); const y = pos.getY(i);
      const r = Math.hypot(x, y);
      const ang = Math.atan2(y, x);
      // Swags hanging between radial seams, deepest half-way to the walls.
      const swag = Math.abs(Math.sin(ang * 8)) ** 0.6 * Math.sin(Math.min(1, r / span) * Math.PI) * 0.35;
      pos.setZ(i, 0.1 + swag);
    }
    geo.computeVertexNormals();
    const cloth = pbrSet('linen', w / PBR_TILE.linen, d / PBR_TILE.linen);
    // Fabric takes a bit less light than plaster: keep it from blowing out above the chandeliers.
    const cloth2 = new THREE.Color(color).multiplyScalar(0.78);
    const m = room(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: cloth2, normalMap: cloth.normalMap, roughnessMap: cloth.roughnessMap, roughness: 0.9 })));
    m.rotation.x = Math.PI / 2;
    m.position.y = hgt;
    g.add(m);
    return g;
  }
  const mat = type === 'coffered'
    ? new THREE.MeshStandardMaterial({ color, map: repeated(cofferTexture(), w / 2, d / 2), roughness: 0.9 })
    : new THREE.MeshStandardMaterial({ color, roughness: 0.95 });
  const plane = room(new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat));
  plane.rotation.x = Math.PI / 2;
  plane.position.y = hgt;
  g.add(plane);
  if (type === 'beams') {
    const wood = new THREE.MeshStandardMaterial({ color: 0x5e3f28, ...pbrSet('parquet', 1, 4), roughness: 0.6 });
    const n = Math.max(2, Math.round(d / 2.5));
    for (let i = 0; i < n; i++) {
      const beam = room(new THREE.Mesh(new THREE.BoxGeometry(w, 0.32, 0.24), wood));
      beam.position.set(0, hgt - 0.16, -d / 2 + (d * (i + 0.5)) / n);
      g.add(beam);
    }
  }
  return g;
}

/**
 * Build the interior into `group`.
 * @returns {{ setHouse(level: number): void }}
 */
export function buildVenue(r, group, ctx) {
  const w = r.width || 24; const d = r.depth || 20; const hgt = r.height || 6;
  const style = r.style;
  const floorMaps = style === 'banquet' ? pbrSet('parquet', w / PBR_TILE.parquet, d / PBR_TILE.parquet) : { map: repeated(concreteTexture(), w / 4, d / 4) };
  const floor = room(new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshStandardMaterial({
    color: style === 'banquet' ? 0xffffff : (r.floorColor || '#9a9792'), ...floorMaps, roughness: style === 'banquet' ? 0.4 : 0.7, metalness: 0,
  })));
  floor.rotation.x = -Math.PI / 2;
  floor.userData.floor = true; // glossy finish / reflection: Visualizer._applyFloors
  group.add(floor);
  if (r.grid !== false && style !== 'banquet') {
    const grid = new THREE.GridHelper(Math.max(w, d), Math.max(w, d), 0x55555c, 0x45454b);
    grid.position.y = 0.002;
    grid.material.transparent = true;
    grid.material.opacity = 0.25;
    grid.raycast = () => {};
    group.add(grid);
  }
  const f = resolveRoomFeatures(r);
  const lamps = [];
  const coves = [];
  if (r.walls !== false) {
    const wallColor = r.wallColor || (style === 'banquet' ? '#d8cdbd' : '#bdbab4');
    const colorOf = (side) => f.wallColors[side] || wallColor;
    const opts = { wainscot: f.wainscot, curtainColor: f.windows.curtainColor };
    const has = (side) => f.windows.walls.includes(side);
    const winsSide = windowSpots(d, f.windows.spacing);
    const winsBack = has('back') ? windowSpots(w, f.windows.spacing, f.drape.on ? drapeWidth(w) / 2 + 1 : 0) : [];
    const back = wall(w, hgt, colorOf('back'), winsBack, opts);
    back.position.set(0, 0, -d / 2);
    const left = wall(d, hgt, colorOf('left'), has('left') ? winsSide : [], opts);
    left.rotation.y = Math.PI / 2;
    left.position.set(-w / 2, 0, 0);
    const right = wall(d, hgt, colorOf('right'), has('right') ? winsSide.map((z) => -z) : [], opts);
    right.rotation.y = -Math.PI / 2;
    right.position.set(w / 2, 0, 0);
    group.add(back, left, right);
    group.add(ceiling(f.ceiling.type, f.ceiling.color, w, d, hgt));

    if (f.drape.on) {
      // Chiffon drape behind the DJ.
      const drape = curtain(drapeWidth(w), hgt - 0.3, f.drape.color, 16, 'linen');
      drape.position.set(0, (hgt - 0.3) / 2, -d / 2 + 0.15);
      group.add(drape);
    }
    if (f.coves.on) {
      // Warm cove light along the ceiling.
      const base = new THREE.Color(f.coves.color);
      const coveMat = new THREE.MeshBasicMaterial({ color: base.clone(), toneMapped: false });
      coveMat.userData.base = base;
      for (const [len, x, z, ry] of [[w, 0, -d / 2 + 0.25, 0], [d, -w / 2 + 0.25, 0, Math.PI / 2], [d, w / 2 - 0.25, 0, Math.PI / 2]]) {
        const strip = room(new THREE.Mesh(new THREE.BoxGeometry(len, 0.04, 0.04), coveMat));
        strip.position.set(x, hgt - 0.22, z);
        strip.rotation.y = ry;
        strip.raycast = () => {};
        group.add(strip);
      }
      coves.push(coveMat);
    }
    if (f.uplight.on) {
      // Coloured uplighting: a soft wash every ~2.5 m along the three walls.
      const mat = new THREE.MeshBasicMaterial({
        map: uplightTexture(), color: f.uplight.color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
      });
      const wash = Math.min(hgt * 0.85, 4.5);
      const along = (len) => { const n = Math.max(1, Math.round(len / 2.5)); return Array.from({ length: n }, (_, i) => -len / 2 + (len * (i + 0.5)) / n); };
      const place = (x, z, ry) => {
        const m = room(new THREE.Mesh(new THREE.PlaneGeometry(1.8, wash), mat));
        m.position.set(x, wash / 2, z);
        m.rotation.y = ry;
        m.raycast = () => {};
        m.renderOrder = 2;
        group.add(m);
      };
      for (const x of along(w)) place(x, -d / 2 + 0.05, 0);
      for (const z of along(d)) { place(-w / 2 + 0.05, z, Math.PI / 2); place(w / 2 - 0.05, z, -Math.PI / 2); }
    }
    // Chandeliers over the guests, away from the mirror ball / dance floor.
    // Under a draped ceiling the chandeliers hang below the fabric.
    const drop = Math.min(f.chandeliers.drop + (f.ceiling.type === 'tent' ? 0.45 : 0), hgt - 1.6);
    for (const [x, z] of chandelierSpots(w, d, f.chandeliers.count, f.chandeliers.rows)) {
      const c = f.chandeliers.style === 'modern' ? modernChandelier() : chandelier(1);
      c.group.position.set(x, hgt - Math.max(0.3, drop), z);
      group.add(c.group);
      lamps.push(c);
    }
  }
  // More chandeliers share the same house light (4 = the classic hall at full strength).
  const lampShare = Math.sqrt(Math.min(1, 4 / Math.max(1, lamps.length)));
  return {
    setHouse(level) {
      for (const c of lamps) {
        c.light.intensity = level * 60 * lampShare;
        const k = 0.25 + level * 2.2;
        c.bulbMat.color.setRGB(k, k * 0.82, k * 0.55);
        if (c.crystalMat) c.crystalMat.emissiveIntensity = level * 0.6;
      }
      for (const m of coves) { const k = 0.1 + level * 1.8; m.color.copy(m.userData.base).multiplyScalar(k); }
    },
  };
}

