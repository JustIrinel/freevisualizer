// Scanned venue in the scene: floor split, placement, baked light; merging an OBJ by material.
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.document ??= { documentElement: {}, createElement: () => ({ style: {}, getContext: () => null }) };
const THREE = await import('three');
const { splitFloor, buildScanMeshes, bakedMaterial, setBakedLevel, scanCatcher, scanPositions } = await import('../public/js/real-room3d.js');
const { alignMatrix4, autoAlign } = await import('../public/js/real-room.js');
const { mergeByMaterial, pickScanFiles, countTriangles } = await import('../public/js/scan-import.js');

/** Z-up room in centimetres: a floor (2 triangles), a wall (2) and a table top 76 cm up (2). */
function zUpRoom() {
  const q = (a, b, c, d) => [...a, ...b, ...c, ...a, ...c, ...d];
  const pos = [
    ...q([-400, -250, 0], [400, -250, 0], [400, 250, 0], [-400, 250, 0]), // floor, normal +z
    ...q([-400, 250, 0], [400, 250, 0], [400, 250, 300], [-400, 250, 300]), // wall
    ...q([-50, -50, 76], [50, -50, 76], [50, 50, 76], [-50, 50, 76]), // table top
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

test('floor triangles are split off after the alignment (not the table top, not the walls)', () => {
  const g = zUpRoom();
  const align = { up: '+z', scale: 0.01, yaw: 0, flip: false, offset: { x: 0, y: 0, z: 0 } };
  const m = new THREE.Matrix4().fromArray(alignMatrix4(align));
  const { floor, rest } = splitFloor(g, m);
  assert.equal(floor.length, 6);
  assert.equal(rest.length, 12);
  // Mirrored alignment: still found (the normal's sign flips, the floor doesn't move).
  const mm = new THREE.Matrix4().fromArray(alignMatrix4({ ...align, flip: true }));
  assert.equal(splitFloor(g, mm).floor.length, 6);
});

test('the scan becomes baked meshes placed by the alignment; clicks go to the room box', () => {
  const src = new THREE.Group();
  const tex = new THREE.Texture();
  src.add(new THREE.Mesh(zUpRoom(), new THREE.MeshStandardMaterial({ map: tex })));
  const materials = new Map();
  const align = { up: '+z', scale: 0.01, yaw: 0, flip: false, offset: { x: 0, y: 0, z: 0 } };
  const { group, floors, triangles } = buildScanMeshes(src, materials, align);
  assert.equal(triangles, 6);
  assert.equal(floors.length, 1);
  assert.equal(group.children.length, 2);
  const mat = group.children[0].material;
  assert.equal(mat.map, tex);
  assert.equal(mat.emissiveMap, tex);
  assert.ok(mat.userData.baked);
  assert.equal(group.children[0].material, group.children[1].material, 'one material per source material');
  // The wall's top lands at 3 m.
  const wall = group.children.find((c) => !c.userData.floor);
  const box = new THREE.Box3().setFromBufferAttribute(wall.geometry.attributes.position);
  assert.ok(Math.abs(box.clone().applyMatrix4(wall.matrix).max.y - 3) < 1e-6);
  // Baked light follows the house level: dark at night, as photographed with the lights up.
  setBakedLevel(group, 0.05, 1);
  assert.equal(mat.emissiveIntensity, 0.05);
  setBakedLevel(group, 1, 0.25);
  assert.ok(Math.abs(mat.color.r - 0.25) < 1e-6);
  // Picking: no raycast on the scan itself, an invisible box instead.
  const ray = new THREE.Raycaster(new THREE.Vector3(0, 10, 0), new THREE.Vector3(0, -1, 0));
  assert.equal(ray.intersectObject(group, true).length, 0);
  const catcher = scanCatcher(8, 5, 3);
  catcher.updateMatrixWorld(true);
  const hit = ray.intersectObject(catcher, true);
  assert.ok(hit.length && Math.abs(hit[hit.length - 1].point.y) < 1e-6);
  // Inward-facing scan: front sides only (near walls vanish from outside); mirrored: three.js swaps for us.
  assert.equal(mat.side, THREE.FrontSide);
  assert.equal(buildScanMeshes(src, materials, { ...align, flip: true }).side, THREE.FrontSide);
  const reversed = zUpRoom();
  const pa = reversed.attributes.position.array;
  for (let i = 0; i < pa.length; i += 9) for (let k = 0; k < 3; k++) [pa[i + 3 + k], pa[i + 6 + k]] = [pa[i + 6 + k], pa[i + 3 + k]];
  const out = new THREE.Group();
  out.add(new THREE.Mesh(reversed, new THREE.MeshStandardMaterial()));
  assert.equal(buildScanMeshes(out, new Map(), align).side, THREE.BackSide);
  const vc = bakedMaterial({ vertexColors: true, color: new THREE.Color(1, 0, 0) });
  assert.equal(vc.customProgramCacheKey(), 'baked-vc');
});

test('an OBJ with several pieces and materials merges into one mesh per material, world transforms kept', () => {
  const a = new THREE.MeshPhongMaterial({ name: 'walls' });
  const b = new THREE.MeshPhongMaterial({ name: 'floor' });
  const root = new THREE.Group();
  const m1 = new THREE.Mesh(zUpRoom(), a);
  const m2 = new THREE.Mesh(zUpRoom(), a);
  m2.position.set(1000, 0, 0);
  const multi = zUpRoom();
  multi.addGroup(0, 6, 1);
  multi.addGroup(6, 12, 0);
  const m3 = new THREE.Mesh(multi, [a, b]);
  root.add(m1, m2, m3);
  const merged = mergeByMaterial(root);
  assert.equal(merged.children.length, 2);
  assert.equal(countTriangles(merged), 18);
  const walls = merged.children.find((c) => c.material.name === 'walls');
  assert.equal(walls.geometry.attributes.position.count, 18 + 18 + 12);
  assert.ok(walls.geometry.attributes.normal, 'normals computed');
  const box = new THREE.Box3().setFromBufferAttribute(walls.geometry.attributes.position);
  assert.equal(box.max.x, 1400);
  assert.ok(merged.children.every((c) => c.material.isMeshStandardMaterial));
  // And the alignment sees the whole thing in file units.
  const { positions, index } = scanPositions(merged);
  assert.equal(index.length, 54);
  assert.equal(autoAlign(positions, index).unit, 'cm');
});

test('the right files are picked from a MatterPak archive or a GLB export', () => {
  const e = (name, size = 1) => ({ name, size, get: async () => new Uint8Array(size) });
  const mp = pickScanFiles([e('scan/abc.xyz', 900), e('scan/abc_50k.obj', 10), e('scan/abc.obj', 500), e('scan/abc.mtl'), e('scan/abc_000.jpg'), e('scan/abc_001.JPG'), e('scan/floorplan.pdf')]);
  assert.equal(mp.kind, 'obj');
  assert.equal(mp.obj.name, 'scan/abc.obj');
  assert.equal(mp.mtl.name, 'scan/abc.mtl');
  assert.deepEqual([...mp.images.keys()].sort(), ['abc_000.jpg', 'abc_001.jpg']);
  assert.equal(pickScanFiles([e('room.glb', 5)]).kind, 'glb');
  assert.equal(pickScanFiles([e('notes.txt')]), null);
});
