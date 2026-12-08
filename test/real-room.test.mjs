// Scanned venue alignment (real-room.js) and ZIP64 in zip-lite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { autoAlign, alignPoint, alignMatrix4, guessUnitScale, bakedExposure, turnAlignment, upMatrix, apply3, detectUpAxis, triangleStats } from '../public/js/real-room.js';
import { readZip } from '../public/js/zip-lite.js';

/**
 * Synthetic scanned room W × D × H metres, inward-facing triangles, written in `unit` with
 * `up` axis up and turned by `turn` degrees: floor, 4 walls (split in tiles), optional ceiling,
 * a table, and some noise outside a "window".
 */
function makeRoom({ W = 8, D = 5, H = 3, unit = 100, up = 'z', turn = 17, ceiling = false, seed = 1 } = {}) {
  const tris = [];
  let s = seed;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  // quad a,b,c,d (counter-clockwise seen from the side the normal points to)
  const quad = (a, b, c, d) => { tris.push(a, b, c, a, c, d); };
  const tiles = (origin, u, v, nu, nv) => {
    for (let i = 0; i < nu; i++) {
      for (let j = 0; j < nv; j++) {
        const p = (a, b) => [origin[0] + u[0] * a + v[0] * b, origin[1] + u[1] * a + v[1] * b, origin[2] + u[2] * a + v[2] * b];
        quad(p(i / nu, j / nv), p((i + 1) / nu, j / nv), p((i + 1) / nu, (j + 1) / nv), p(i / nu, (j + 1) / nv));
      }
    }
  };
  // Y-up metres, room centred at (1.5, 0, -2) so the offset is found too, floor at y = 0.2.
  const cx = 1.5; const cz = -2; const fy = 0.2;
  const x0 = cx - W / 2; const x1 = cx + W / 2; const z0 = cz - D / 2; const z1 = cz + D / 2;
  tiles([x0, fy, z1], [W, 0, 0], [0, 0, -D], 8, 8); // floor, normal +y
  if (ceiling) tiles([x0, fy + H, z0], [W, 0, 0], [0, 0, D], 8, 8); // normal −y
  tiles([x0, fy, z0], [W, 0, 0], [0, H, 0], 8, 4); // back wall z0, normal +z
  tiles([x1, fy, z1], [-W, 0, 0], [0, H, 0], 8, 4); // front wall z1, normal −z
  tiles([x0, fy, z1], [0, 0, -D], [0, H, 0], 6, 4); // left wall x0, normal +x
  tiles([x1, fy, z0], [0, 0, D], [0, H, 0], 6, 4); // right wall x1, normal −x
  tiles([cx - 0.6, fy + 0.76, cz + 0.6], [1.2, 0, 0], [0, 0, -1.2], 2, 2); // table top
  // Noise: a few scraps seen through a window, 3 m outside the front wall.
  for (let k = 0; k < 6; k++) {
    const x = x0 + rnd() * W; const y = fy + rnd() * H;
    tris.push([x, y, z1 + 3], [x + 0.2, y, z1 + 3], [x, y + 0.2, z1 + 3]);
  }
  // Turn about Y, then express in the file's axes and unit.
  const a = (turn * Math.PI) / 180;
  const out = [];
  for (const [x, y, z] of tris) {
    const rx = x * Math.cos(a) - z * Math.sin(a); const rz = x * Math.sin(a) + z * Math.cos(a);
    const p = up === 'z' ? [rx, -rz, y] : [rx, y, rz]; // Z-up: y_file = −z, z_file = y (right-handed)
    out.push(p[0] * unit, p[1] * unit, p[2] * unit);
  }
  return new Float32Array(out);
}

test('Z-up scan in cm, turned 17°, no ceiling: metres, Y up, walls on the axes, floor at 0', () => {
  const pos = makeRoom({ unit: 100, up: 'z', turn: 17 });
  const a = autoAlign(pos);
  assert.equal(a.unit, 'cm');
  assert.equal(a.scale, 0.01);
  assert.equal(a.up, '+z');
  assert.ok(Math.abs(Math.abs(a.yaw) - 17) < 0.5 || Math.abs(Math.abs(a.yaw) - 73) < 0.5, `yaw ${a.yaw}`);
  const dims = [a.bounds.width, a.bounds.depth].sort((x, y) => x - y);
  assert.ok(Math.abs(dims[0] - 5) < 0.2 && Math.abs(dims[1] - 8) < 0.2, JSON.stringify(a.bounds));
  assert.ok(Math.abs(a.bounds.height - 3) < 0.1, `height ${a.bounds.height}`);
  // Floor corners land on y = 0 and the room is centred.
  let minY = Infinity; let sx = 0; let sz = 0;
  for (let i = 0; i < pos.length; i += 3) {
    const [x, y, z] = alignPoint(a, pos[i], pos[i + 1], pos[i + 2]);
    minY = Math.min(minY, y);
    if (Math.abs(y) < 0.01) { sx = Math.max(sx, Math.abs(x)); sz = Math.max(sz, Math.abs(z)); } // floor corners
  }
  assert.ok(Math.abs(minY) < 0.01, `floor at ${minY}`);
  assert.ok(Math.abs(Math.max(sx, sz) - 4) < 0.15, `half size ${sx} ${sz}`);
});

test('Y-up GLB in metres with a ceiling; the 4×4 matrix matches alignPoint', () => {
  const pos = makeRoom({ unit: 1, up: 'y', turn: -32, ceiling: true });
  const a = autoAlign(pos);
  assert.equal(a.unit, 'm');
  assert.equal(a.up, '+y');
  assert.ok(Math.abs(a.bounds.height - 3) < 0.1);
  const m = alignMatrix4(a);
  const p = [pos[30], pos[31], pos[32]];
  const viaM = [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
  alignPoint(a, ...p).forEach((v, i) => assert.ok(Math.abs(v - viaM[i]) < 1e-9));
});

test('a scan stored upside down is detected (floor at the top of the axis)', () => {
  const pos = makeRoom({ unit: 1, up: 'y', turn: 0 });
  const flipped = new Float32Array(pos.length);
  for (let i = 0; i < pos.length; i += 3) { flipped[i] = pos[i]; flipped[i + 1] = -pos[i + 1]; flipped[i + 2] = -pos[i + 2]; }
  assert.equal(detectUpAxis(triangleStats(flipped)), '-y');
});

test('the user can fix unit, up axis and turn the room by quarter turns', () => {
  const pos = makeRoom({ unit: 100, up: 'z', turn: 0 });
  const a = autoAlign(pos, null, { unit: 'cm', up: '+z' });
  const t = turnAlignment(a, 1);
  assert.equal(t.bounds.width, a.bounds.depth);
  // A point turns about the room centre with the alignment.
  const p = [pos[0], pos[1], pos[2]];
  const [x, , z] = alignPoint(a, ...p);
  const [x2, , z2] = alignPoint(t, ...p);
  assert.ok(Math.abs(Math.hypot(x, z) - Math.hypot(x2, z2)) < 1e-6);
  assert.ok(Math.abs(x * x2 + z * z2) < 1e-3, 'a quarter turn');
  assert.deepEqual(apply3(upMatrix('+z'), 0, 0, 1).map(Math.round), [0, 1, 0]);
  assert.deepEqual(apply3(upMatrix('-x'), -1, 0, 0).map(Math.round), [0, 1, 0]);
  assert.deepEqual(apply3(upMatrix('+x'), 1, 0, 0).map(Math.round), [0, 1, 0]);
  assert.deepEqual(apply3(upMatrix('-y'), 0, -1, 0).map(Math.round), [0, 1, 0]);
  assert.deepEqual(apply3(upMatrix('-z'), 0, 0, -1).map(Math.round), [0, 1, 0]);
});

test('unit guess and baked exposure', () => {
  assert.deepEqual(guessUnitScale(24), { unit: 'm', scale: 1 });
  assert.deepEqual(guessUnitScale(2400), { unit: 'cm', scale: 0.01 });
  assert.deepEqual(guessUnitScale(24000), { unit: 'mm', scale: 0.001 });
  assert.ok(bakedExposure(0) < 0.05);
  assert.ok(bakedExposure(1) === 1);
  assert.ok(bakedExposure(0.3, true) < bakedExposure(0.3, false));
  assert.ok(bakedExposure(0.5, false, 2) > bakedExposure(0.5));
});

/** Stored ZIP64 archive: classic records full of 0xFFFF…, real values in the ZIP64 records. */
function zip64(files) {
  const enc = new TextEncoder();
  const parts = []; const central = []; let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nb = enc.encode(name); const data = enc.encode(text);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(26, nb.length, true);
    parts.push(new Uint8Array(local.buffer), nb, data);
    const cd = new DataView(new ArrayBuffer(46 + nb.length + 28));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint32(20, 0xffffffff, true); cd.setUint32(24, 0xffffffff, true);
    cd.setUint16(28, nb.length, true); cd.setUint16(30, 28, true);
    cd.setUint32(42, 0xffffffff, true);
    new Uint8Array(cd.buffer).set(nb, 46);
    const e = 46 + nb.length;
    cd.setUint16(e, 1, true); cd.setUint16(e + 2, 24, true);
    cd.setBigUint64(e + 4, BigInt(data.length), true); cd.setBigUint64(e + 12, BigInt(data.length), true); cd.setBigUint64(e + 20, BigInt(offset), true);
    central.push(new Uint8Array(cd.buffer));
    offset += 30 + nb.length + data.length;
  }
  const cdStart = offset; const cdSize = central.reduce((s, c) => s + c.length, 0);
  const rec = new DataView(new ArrayBuffer(56 + 20 + 22));
  rec.setUint32(0, 0x06064b50, true);
  rec.setBigUint64(24, BigInt(central.length), true); rec.setBigUint64(32, BigInt(central.length), true);
  rec.setBigUint64(40, BigInt(cdSize), true); rec.setBigUint64(48, BigInt(cdStart), true);
  rec.setUint32(56, 0x07064b50, true); rec.setBigUint64(64, BigInt(cdStart + cdSize), true);
  rec.setUint32(76, 0x06054b50, true); rec.setUint16(86, 0xffff, true); rec.setUint32(92, 0xffffffff, true);
  const all = [...parts, ...central, new Uint8Array(rec.buffer)];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let k = 0; for (const p of all) { out.set(p, k); k += p.length; }
  return out;
}

test('zip-lite reads ZIP64 archives (MatterPak exports)', async () => {
  const files = readZip(zip64({ 'scan/model.obj': 'v 0 0 0', 'scan/model.mtl': 'newmtl a' }));
  assert.deepEqual([...files.keys()], ['scan/model.obj', 'scan/model.mtl']);
  assert.equal(new TextDecoder().decode(await files.get('scan/model.mtl')()), 'newmtl a');
});

test('clicking a wall turns the venue so that wall is behind the DJ (−z)', async () => {
  const { turnsToBack } = await import('../public/js/real-room.js');
  const pos = makeRoom({ unit: 1, up: 'y', turn: 0, W: 10, D: 6 });
  const a = autoAlign(pos, null, { unit: 'm', up: '+y', yaw: 0 });
  for (const [x, z] of [[0, -3], [5, 0], [0, 3], [-5, 0]]) {
    const q = turnsToBack(x, z);
    const t = turnAlignment(a, q);
    // The clicked point, expressed in the file, ends up on the −z side after the turn.
    const raw = [x - a.offset.x, 0.2, z - a.offset.z];
    const [, , zz] = alignPoint(t, ...raw);
    assert.ok(zz < -2.5, `wall at ${x},${z} → z ${zz} after ${q} turns`);
  }
  assert.equal(turnsToBack(0, -3), 0);
});

test('room.scan is cleaned on load and the room box follows it', async () => {
  const { normalizeScan } = await import('../public/js/real-room.js');
  const { normalizeProject } = await import('../public/js/project.js');
  assert.equal(normalizeScan({ asset: '../../etc/passwd' }), null);
  assert.equal(normalizeScan(null), null);
  const asset = `${'a'.repeat(40)}.glb`;
  const s = normalizeScan({ asset, up: 'sideways', unit: 'parsec', scale: 'x', brightness: 9, offset: { x: 1e9 }, bounds: { width: 18.27, depth: 12, height: 0.5 } });
  assert.equal(s.up, '+y');
  assert.equal(s.unit, 'm');
  assert.equal(s.scale, 1);
  assert.equal(s.brightness, 2);
  assert.equal(s.offset.x, 1000);
  assert.equal(s.bounds.height, 2);
  const p = normalizeProject({ room: { style: 'banquet', source: 'scan', scan: { asset, bounds: { width: 18.27, depth: 12.04, height: 4.66 } } } });
  assert.equal(p.room.source, 'scan');
  assert.deepEqual([p.room.width, p.room.depth, p.room.height], [18.3, 12, 4.7]);
  // A scan without a usable file falls back to the drawn room.
  const bad = normalizeProject({ room: { source: 'scan', scan: { asset: 'nope.glb' } } });
  assert.equal(bad.room.source, 'virtual');
  assert.equal(bad.room.scan, undefined);
  assert.equal(normalizeProject({}).room.source, 'virtual');
});
