// DJ Matei's rig v1.1 (SoundSwitch project "CU FLORI + ROMANIA v1.1", 19 fixtures, universe 1),
// checked channel by channel against the fixtures' manuals.
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { parseSoundSwitchVenues, ssPlacement, SPOT200_WHEEL } from '../public/js/ss-import.js';
import { computeState, createRuntime, shutterFactor } from '../public/js/fixture-state.js';
import { normalizeProfile } from '../public/js/profiles.js';

const parsed = parseSoundSwitchVenues(fs.readFileSync(new URL('./ss/rig-v1.1.bin', import.meta.url)));
const { profiles, placed } = ssPlacement(parsed, { trussY: 3.35, trussZ: -9, trussHalf: 3.4, roomHalfWidth: 13, backZ: -10 });
const byId = new Map(profiles.map((p) => [p.id, normalizeProfile(JSON.parse(JSON.stringify(p)))]));
const rig = placed.map((it) => ({ name: it.fx.name, universe: it.fx.universe, address: it.fx.address, profile: byId.get(it.profile.id) }));
const fixtures = (model) => rig.filter((f) => f.profile.name.startsWith(model)).sort((a, b) => a.address - b.address);

function state(fx, values, { rt = createRuntime(), dt = 0.02, time = 0 } = {}) {
  const dmx = new Uint8Array(512);
  for (const [ch, v] of Object.entries(values)) dmx[fx.address - 1 + Number(ch) - 1] = v;
  return computeState(fx.profile, dmx, fx.address, rt, dt, time);
}
/** Runs `frames` frames of dt with the same values, returns every state. */
function run(fx, values, frames, dt = 0.02, rt = createRuntime()) {
  const out = [];
  for (let i = 0; i < frames; i++) out.push(state(fx, values, { rt, dt, time: (i + 1) * dt }));
  return out;
}
const near = (a, b, eps = 0.02) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
const rgbNear = (a, b, eps = 0.02) => a.forEach((x, i) => near(x, b[i], eps));
const hex = (h) => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];

test('rig v1.1: 19 fixtures at the SoundSwitch addresses', () => {
  assert.strictEqual(rig.length, 19);
  assert.ok(rig.every((f) => f.universe === 1));
  assert.deepStrictEqual(fixtures('Panther').map((f) => f.address), [1, 15, 33, 47]);
  assert.deepStrictEqual(fixtures('Intimidator').map((f) => f.address), [65, 79]);
  assert.deepStrictEqual(fixtures('ZQ01104').map((f) => f.address), [97, 104, 111, 118]);
  assert.deepStrictEqual(fixtures('7 Vintage').map((f) => f.address), [129, 161]);
  assert.deepStrictEqual(fixtures('200W SPOT').map((f) => f.address), [193, 225, 257, 289]);
  assert.deepStrictEqual(fixtures('870-1').map((f) => f.address), [321, 385]);
  assert.deepStrictEqual(fixtures('Entour').map((f) => f.address), [509]);
  // Every moving head hangs on the truss.
  for (const it of placed) if (it.profile.kind === 'moving') assert.deepStrictEqual(it.rotation, { x: 180, y: 0, z: 0 });
});

test('real data of the fixtures: beam / field angle, pan / tilt, lux, motor timing', () => {
  const [spot] = fixtures('Intimidator');
  assert.deepStrictEqual([spot.profile.beamAngle, spot.profile.tiltRange, spot.profile.lux2m], [[17, 17], 270, 5970]);
  assert.strictEqual(spot.profile.gobos[0][1], '/textures/gobos/intimidator-250/gobo1.png');
  assert.strictEqual(spot.profile.gobos[0].length, 8);
  const [pan] = fixtures('Panther');
  assert.deepStrictEqual([pan.profile.beamAngle, pan.profile.fieldAngle, pan.profile.tiltRange], [[4, 4], [9, 9], 220]);
  const [mh] = fixtures('200W SPOT');
  assert.deepStrictEqual([mh.profile.beamAngle, mh.profile.panRange, mh.profile.tiltRange], [[4, 24], 540, 240]);
  for (const f of rig.filter((x) => x.profile.kind === 'moving')) assert.ok(f.profile.motion.pan > 1 && f.profile.motion.tilt > 0.5, f.name);
});

test('Panther 60: strobe 0 = open, 1–255 = 0.5 … 10 Hz', () => {
  const [p] = fixtures('Panther');
  const flashes = (v) => {
    const states = run(p, { 6: 255, 10: 255, 11: v }, 200, 0.01); // 2 s
    let n = 0;
    for (let i = 1; i < states.length; i++) if (states[i].intensity > 0.5 && states[i - 1].intensity <= 0.5) n++;
    return n;
  };
  near(state(p, { 6: 255, 10: 255, 11: 0 }).intensity, 1);
  assert.ok(flashes(255) >= 18 && flashes(255) <= 21, `10 Hz → ${flashes(255)} flashes in 2 s`);
  assert.ok(flashes(1) <= 2);
});

// 200 W 3-in-1, Mode 1 (18 ch), manual: 1 pan, 2 pan fine, 3 tilt, 4 tilt fine, 5 XY speed, 6 dimmer,
// 7 strobe, 8 colour, 9 fixed gobo, 10 rotating gobo, 11 gobo rotation, 12 prism, 13 prism rotation,
// 14 frost, 15 focus, 16 zoom, 17 macro, 18 reset.
test('200 W 3-in-1: the 18 channels of the manual', () => {
  for (const mh of fixtures('200W SPOT')) {
    assert.strictEqual(mh.profile.kind, 'moving');
    assert.deepStrictEqual(mh.profile.channels.map((c) => c.type), [
      'pan', 'panFine', 'tilt', 'tiltFine', 'ptSpeed', 'dimmer', 'strobe', 'colorWheel', 'gobo2', 'gobo', 'goboRot',
      'prism', 'prismRot', 'frost', 'focus', 'zoom', 'none', 'none',
    ]);
    const open = { 6: 255, 7: 0 };
    near(state(mh, { ...open, 1: 255, 2: 255 }).pan, 270, 0.1);
    near(state(mh, { ...open, 3: 255, 4: 255 }).tilt, 120, 0.1); // tilt 240°
    near(state(mh, open).intensity, 1);
    near(state(mh, { ...open, 7: 253 }).intensity, 1); // 251–255 open
    // Zoom is channel 16 (SoundSwitch calls it "Auto Play"): 4° → 24°.
    near(state(mh, { ...open, 16: 0 }).beamAngle, 4, 0.01);
    near(state(mh, { ...open, 16: 255 }).beamAngle, 24, 0.01);
    near(state(mh, { ...open, 5: 255 }).ptSpeed, 0.04);
  }
});

test('200 W 3-in-1: strobe modes (sync, bisect, flash, random)', () => {
  const [mh] = fixtures('200W SPOT');
  const range = (v) => {
    const s = run(mh, { 6: 255, 7: v }, 150);
    return [Math.min(...s.map((x) => x.intensity)), Math.max(...s.map((x) => x.intensity))];
  };
  for (const v of [50, 120, 180, 230]) {
    const [min, max] = range(v);
    assert.ok(min < 0.3 && max > 0.7, `strobe at ${v}: ${min} … ${max}`);
  }
});

test('200 W 3-in-1: linear colour wheel 0–199 shows two colours in between, scroll, white', () => {
  const [mh] = fixtures('200W SPOT');
  const n = SPOT200_WHEEL.length;
  const at = (k) => Math.round((k / (n - 1)) * 199);
  rgbNear(state(mh, { 6: 255, 8: 0 }).color, [1, 1, 1]);
  assert.strictEqual(state(mh, { 6: 255, 8: 0 }).colorSplit, null);
  rgbNear(state(mh, { 6: 255, 8: at(1) }).color, [1, 0, 0], 0.05);
  // Halfway between red (slot 1) and orange (slot 2): the beam is split in two.
  const half = state(mh, { 6: 255, 8: Math.round((at(1) + at(2)) / 2) });
  assert.ok(half.colorSplit, 'split colour');
  rgbNear(half.colorSplit.a, hex(SPOT200_WHEEL[1]));
  rgbNear(half.colorSplit.b, hex(SPOT200_WHEEL[2]));
  near(half.colorSplit.t, 0.5, 0.05);
  rgbNear(state(mh, { 6: 255, 8: 227 }).color, [1, 1, 1]); // 226–229 white
  const seen = new Set(run(mh, { 6: 255, 8: 220 }, 200, 0.05).map((s) => s.color.map((x) => x.toFixed(1)).join()));
  assert.ok(seen.size >= 4, 'CW scroll goes through the colours');
});

test('200 W 3-in-1: colour wheel takes time to turn (mechanical wheel)', () => {
  const [mh] = fixtures('200W SPOT');
  const rt = createRuntime();
  const n = SPOT200_WHEEL.length;
  state(mh, { 6: 255, 8: 0 }, { rt });
  // White → last slot: the wheel passes the colours in between.
  const states = run(mh, { 6: 255, 8: 199 }, 40, 0.02, rt);
  assert.ok(states[0].colorSplit || states[1].colorSplit, 'in between at first');
  rgbNear(states[39].color, hex(SPOT200_WHEEL[n - 1]));
});

test('200 W 3-in-1: gobo wheels, jitter, scroll, rotation, 8-facet prism, frost', () => {
  const [mh] = fixtures('200W SPOT');
  const g = (values, rt) => state(mh, { 6: 255, ...values }, { rt }).gobos;
  // gobo (rotating wheel, ch 10) is wheel 0, the fixed wheel (ch 9) is wheel 1.
  assert.deepStrictEqual(g({ 9: 0, 10: 0 }).map((x) => x.slot), [0, 0]);
  assert.deepStrictEqual(g({ 10: 15 }).map((x) => x.slot), [1, 0]);
  assert.deepStrictEqual(g({ 10: 75 }).map((x) => x.slot), [7, 0]);
  assert.deepStrictEqual(g({ 9: 7 }).map((x) => x.slot), [0, 1]); // fig. 2 = middle hole
  assert.deepStrictEqual(g({ 9: 52 }).map((x) => x.slot), [0, 10]); // fig. 11
  assert.strictEqual(mh.profile.gobos[1][1], '/textures/gobos/spot-200w/aperture-medium.png');
  // Jitter: same gobo, moving sideways.
  const rt = createRuntime();
  const shifts = run(mh, { 6: 255, 10: 95 }, 30, 0.02, rt).map((s) => s.gobos[0]);
  assert.ok(shifts.every((x) => x.slot === 1 && x.shake));
  assert.ok(Math.max(...shifts.map((x) => Math.abs(x.shift))) > 0.05);
  // Scroll CW then CCW.
  const slots = new Set(run(mh, { 6: 255, 10: 190 }, 100, 0.05).map((s) => s.gobos[0].slot));
  assert.ok(slots.size >= 4);
  // Gobo rotation: 0–127 index, 128–190 CW, 191–192 stop, 193–255 CCW.
  near(state(mh, { 6: 255, 11: 127 }).gobos[0].angle, 2 * Math.PI, 0.01);
  const spin = (v) => run(mh, { 6: 255, 11: v }, 50, 0.02).pop().gobos[0].angle;
  assert.ok(spin(160) > 0.1);
  near(spin(191), 0, 1e-9);
  assert.ok(spin(220) < -0.1);
  // Prism 128–255 in, 8 facets; rotation index 0–127 = 0–90°.
  assert.deepStrictEqual([0, 127, 128, 255].map((v) => state(mh, { 6: 255, 12: v }).prism), [0, 0, 8, 8]);
  near(state(mh, { 6: 255, 12: 200, 13: 127 }).prisms[0].angle, Math.PI / 2, 0.01);
  // Frost ("atomizare") 0–127 out, 128–255 in.
  assert.deepStrictEqual([0, 127, 128, 255].map((v) => state(mh, { 6: 255, 14: v }).frost), [0, 0, 1, 1]);
});

test('gobo wheel takes time to change gobo', () => {
  const [mh] = fixtures('200W SPOT');
  const rt = createRuntime();
  state(mh, { 6: 255, 10: 0 }, { rt });
  const states = run(mh, { 6: 255, 10: 75 }, 50, 0.02, rt); // open → gobo 7
  assert.ok(states[0].gobos[0].slot < 7, 'not there in the first frame');
  assert.strictEqual(states[49].gobos[0].slot, 7);
});

// B-Eye 870-1 230-7, Mode 2 (58 ch), manual.
test('B-Eye: 58 channels, 7 RGBW beads + auxiliary ring, foreground colour on every bead', () => {
  for (const b of fixtures('870-1')) {
    const p = b.profile;
    assert.strictEqual(p.kind, 'moving');
    assert.strictEqual(p.style, 'beye');
    assert.strictEqual(p.channels.length, 58);
    assert.strictEqual(p.pixels, 8);
    assert.deepStrictEqual(p.channels.slice(0, 13).map((c) => c.type),
      ['pan', 'panFine', 'tilt', 'tiltFine', 'ptSpeed', 'zoom', 'lensRot', 'dimmer', 'strobe', 'red', 'green', 'blue', 'white']);
    assert.deepStrictEqual(p.channels.slice(21, 25).map((c) => [c.type, c.pixel]), [['red', 0], ['green', 0], ['blue', 0], ['white', 0]]);
    assert.deepStrictEqual(p.channels.slice(45, 49).map((c) => [c.type, c.pixel]), [['red', 6], ['green', 6], ['blue', 6], ['white', 6]]);
    assert.deepStrictEqual(p.channels.slice(49, 54).map((c) => [c.type, c.pixel]), [['dimmer', 7], ['strobe', 7], ['red', 7], ['green', 7], ['blue', 7]]);
    // Foreground red on every bead.
    const fg = state(b, { 8: 255, 10: 255 });
    for (let k = 0; k < 7; k++) { near(fg.pixels[k].intensity, 1); rgbNear(fg.pixels[k].color, [1, 0, 0]); }
    near(fg.pixels[7].intensity, 0);
    // Bead 3 blue on its own.
    const one = state(b, { 8: 255, [22 + 2 * 4 + 2]: 255 });
    one.pixels.slice(0, 7).forEach((px, k) => near(px.intensity, k === 2 ? 1 : 0));
    rgbNear(one.pixels[2].color, [0, 0, 1]);
    // Dies of each bead's RGBW chip (projected side by side): bead 1 red + blue, the foreground white adds.
    const dies = state(b, { 8: 255, 22: 255, 24: 255, 13: 128 });
    dies.pixels[0].dies.forEach((v, k) => near(v, [1, 0, 1, 128 / 255][k], 0.01));
    dies.pixels[1].dies.forEach((v, k) => near(v, [0, 0, 0, 128 / 255][k], 0.01));
    assert.strictEqual(dies.pixels[7].dies, undefined); // the auxiliary ring is not a bead
    state(b, { 8: 0, 22: 255 }).pixels[0].dies.forEach((v) => near(v, 0));
    // Master dimmer 0: beads dark; the auxiliary ring has its own dimmer.
    const aux = state(b, { 8: 0, 10: 255, 50: 255, 52: 255, 54: 255 });
    near(aux.pixels[0].intensity, 0);
    near(aux.pixels[7].intensity, 1);
    rgbNear(aux.pixels[7].color, [1, 0, 1]);
    near(aux.intensity, 0); // the beams (beads) are off
    // Zoom 4° → 40°, lens rotation index and spin.
    near(state(b, { 6: 255 }).beamAngle, 40, 0.01);
    near(state(b, { 7: 127 }).lensRot, 2 * Math.PI, 0.01);
    assert.ok(run(b, { 7: 160 }, 50).pop().lensRot > 0.1);
    assert.ok(run(b, { 7: 230 }, 50).pop().lensRot < -0.1);
  }
});

test('B-Eye: master strobe flashes the beads, auxiliary strobe flashes the ring only', () => {
  const [b] = fixtures('870-1');
  const s = run(b, { 8: 255, 9: 200, 10: 255, 50: 255, 52: 255 }, 100);
  assert.ok(Math.min(...s.map((x) => x.pixels[0].intensity)) === 0);
  assert.ok(s.every((x) => x.pixels[7].intensity === 1));
  const a = run(b, { 8: 255, 10: 255, 50: 255, 51: 200, 52: 255 }, 100);
  assert.ok(a.every((x) => x.pixels[0].intensity === 1));
  assert.ok(Math.min(...a.map((x) => x.pixels[7].intensity)) === 0);
});

test('7 Vintage v3 (project v1.1, "Amb" cells): warm white per head', () => {
  for (const v of fixtures('7 Vintage')) {
    assert.deepStrictEqual(v.profile.channels.slice(23).map((c) => [c.type, c.pixel]), Array.from({ length: 7 }, (_, k) => ['warmWhite', k]));
    const w = state(v, { 1: 255, 27: 255 });
    w.pixels.forEach((px, k) => near(px.intensity, k === 3 ? 1 : 0));
    near(w.pixels[3].ww, 1);
  }
});

test('Intimidator: real gobo rotation (no stop) and the rainbow scroll of the colour wheel', () => {
  const [spot] = fixtures('Intimidator');
  const open = { 10: 255, 11: 255 };
  const spin = (v) => run(spot, { ...open, 8: v }, 50).pop().gobos[0].angle;
  near(spin(0), 0, 1e-9); // slowest = standing still
  assert.ok(spin(100) > spin(10) && spin(10) > 0);
  assert.ok(spin(200) < 0);
  const sw = run(spot, { ...open, 8: 250 }, 150).map((s) => s.gobos[0].angle);
  assert.ok(Math.max(...sw) > 0.5 && Math.min(...sw) < -0.5, 'swings both ways');
  const seen = new Set(run(spot, { ...open, 6: 200 }, 200, 0.05).map((s) => s.color.map((x) => x.toFixed(1)).join()));
  assert.ok(seen.size >= 4, 'colour scroll');
});

test('strobe integrated over the frame: 25 Hz at 60 fps has the right average', () => {
  const ch = { ranges: [{ from: 0, to: 9, mode: 'open' }, { from: 10, to: 255, mode: 'strobe', hzFrom: 25, hzTo: 25 }] };
  const acc = { phase: 0, flashUntil: 0, nextFlash: 0 };
  let sum = 0;
  const frames = 600;
  for (let i = 0; i < frames; i++) sum += shutterFactor(ch, 100, acc, 1 / 60, i / 60);
  // duty at 25 Hz = 0.75 → capped at 0.5
  near(sum / frames, 0.5, 0.01);
});

test('a black colour-wheel slot closes the beam (not white)', () => {
  const profile = normalizeProfile({
    kind: 'moving', style: 'spot', channels: [
      { type: 'dimmer' },
      { type: 'colorWheel', ranges: [{ from: 0, to: 9, color: '#ffffff' }, { from: 10, to: 19, color: '#000000' }, { from: 20, to: 29, color: '#ff0000' }] },
    ],
  });
  const s = (v) => computeState(profile, Uint8Array.from([255, v]), 1, createRuntime(), 0.02, 0);
  near(s(0).intensity, 1);
  near(s(15).intensity, 0);
  rgbNear(s(25).color, [1, 0, 0]);
});
