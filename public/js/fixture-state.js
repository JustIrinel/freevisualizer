// Turns raw DMX values into a visual state (color, intensity, pan/tilt, ...).
// Pure module (no Three.js) so it can be unit-tested in Node.

const ADDITIVE = {
  red: [1, 0, 0], green: [0, 1, 0], blue: [0, 0, 1], white: [1, 1, 1],
  warmWhite: [1, 0.78, 0.5], coldWhite: [0.85, 0.92, 1], amber: [1, 0.6, 0], uv: [0.35, 0, 1], lime: [0.6, 1, 0],
};
/** Dies of a B-Eye bead's RGBW chip, in the order its lens projects them (fixtures3d / gobos). */
const DIE_TYPES = ['red', 'green', 'blue', 'white'];
const SUBTRACTIVE = { cyan: 0, magenta: 1, yellow: 2 };
const COLOR_TYPES = new Set([...Object.keys(ADDITIVE), ...Object.keys(SUBTRACTIVE)]);

export const LASER_PATTERNS = 5; // fan, liquid sky, cone, tunnel, single beam

export function hexToRgb(hex) {
  const h = String(hex || '#ffffff').replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, 'f'), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** Pre-computes channel offsets of a profile. Cached on the profile object. */
export function compileProfile(profile) {
  if (profile.__compiled && profile.__compiledFor === profile.channels) return profile.__compiled;
  const master = { colors: {} };
  const pixels = [];
  for (let p = 0; p < (profile.pixels || 1); p++) pixels.push({ colors: {} });
  profile.channels.forEach((c, i) => {
    const target = c.pixel != null ? (pixels[c.pixel] || (pixels[c.pixel] = { colors: {} })) : master;
    if (COLOR_TYPES.has(c.type)) target.colors[c.type] = i;
    else if (c.type !== 'none' && target[c.type] == null) target[c.type] = i;
    // A second gobo wheel / prism typed like the first one becomes wheel 2 / prism 2.
    else if (SECOND[c.type] && target[SECOND[c.type]] == null) target[SECOND[c.type]] = i;
  });
  const compiled = {
    master,
    pixels,
    hasPixelColor: pixels.some((p) => Object.keys(p.colors).length > 0),
    hasPixelDimmer: pixels.some((p) => p.dimmer != null),
    defaultColor: hexToRgb(profile.defaultColor || '#ffffff'),
    channels: profile.channels,
  };
  Object.defineProperty(profile, '__compiled', { value: compiled, writable: true, configurable: true, enumerable: false });
  Object.defineProperty(profile, '__compiledFor', { value: profile.channels, writable: true, configurable: true, enumerable: false });
  return compiled;
}

const SECOND = { gobo: 'gobo2', goboRot: 'gobo2Rot', prism: 'prism2', prismRot: 'prism2Rot' };

export function createRuntime() {
  return {
    phase: 0, wheelPos: 0, goboRot: 0, flashUntil: 0, nextFlash: 0, shake: 0, glow: 0,
    // Per gobo wheel and per prism: accumulated rotation (rad), shake phase, wheel scroll / position.
    gobos: [{ angle: 0, shake: 0, scroll: 0, pos: null }, { angle: 0, shake: 0, scroll: 0, pos: null }],
    prisms: [{ angle: 0 }, { angle: 0 }],
    lens: { angle: 0 },
    // Colour wheel position (in slots, null = not placed yet) and per-pixel strobe phases.
    wheel: { pos: null, scroll: 0 },
    pixelStrobe: [],
  };
}

// Rotation speed of gobos and prisms, rad/s (≈ 0.04 … 1 turn per second).
export const ROT_SLOW = 0.25;
export const ROT_FAST = 6.5;
const TAU = Math.PI * 2;

/**
 * A rotation range → { index: angle } or { speed: rad/s (signed) } or { swing } or null (stop).
 * { index: true, angleFrom?, angleTo? (deg) } | { rotate: ±1, fastToSlow?, speedFrom?, speedTo? (rad/s) }
 * | { swing: true } (back and forth) | { stop: true }
 */
export function rotationFromRange(r, v) {
  if (!r || r.stop) return null;
  if (r.index) return { index: (lerpRange(r, v, r.angleFrom ?? 0, r.angleTo ?? 360) * Math.PI) / 180 };
  if (r.swing) return { swing: lerpRange(r, v, 0.6, 3) };
  if (typeof r.rotate === 'number' && r.rotate !== 0) {
    let k = (v - r.from) / Math.max(1, r.to - r.from);
    if (r.fastToSlow) k = 1 - k;
    const a = r.speedFrom ?? ROT_SLOW; const b = r.speedTo ?? ROT_FAST;
    return { speed: Math.sign(r.rotate) * (a + (b - a) * k) };
  }
  return null;
}

// Rotation channel without ranges: 0–7 stop, then slow → fast.
const SIMPLE_ROT = [{ from: 0, to: 7, stop: true }, { from: 8, to: 255, rotate: 1 }];

function applyRotation(acc, rot, dt) {
  if (!rot) return;
  if (rot.index != null) acc.angle = rot.index;
  else if (rot.swing != null) {
    // Turns one way then the other (≈ ±70°) around where it was.
    acc.swingPhase = (acc.swingPhase || 0) + rot.swing * dt;
    if (acc.swingBase == null) acc.swingBase = acc.angle;
    acc.angle = acc.swingBase + Math.sin(acc.swingPhase) * 1.2;
    return;
  } else acc.angle = (acc.angle + rot.speed * dt) % (TAU * 64);
  acc.swingBase = null;
}

function findRange(ranges, v) {
  if (!ranges) return null;
  for (const r of ranges) if (v >= r.from && v <= r.to) return r;
  return null;
}

function lerpRange(r, v, a, b) {
  const span = Math.max(1, r.to - r.from);
  return a + ((v - r.from) / span) * (b - a);
}

function mixColor(group, read, fallback, wheel) {
  let r = 0; let g = 0; let b = 0;
  let additive = false;
  for (const [type, idx] of Object.entries(group.colors)) {
    const mul = ADDITIVE[type];
    if (!mul) continue;
    additive = true;
    const v = read(idx) / 255;
    r += v * mul[0]; g += v * mul[1]; b += v * mul[2];
  }
  let hasSub = false;
  const sub = [0, 0, 0];
  for (const [type, k] of Object.entries(SUBTRACTIVE)) {
    if (group.colors[type] != null) { hasSub = true; sub[k] = read(group.colors[type]) / 255; }
  }
  if (!additive) {
    [r, g, b] = fallback;
    if (hasSub) { r *= 1 - sub[0]; g *= 1 - sub[1]; b *= 1 - sub[2]; }
  } else if (hasSub) {
    r *= 1 - sub[0]; g *= 1 - sub[1]; b *= 1 - sub[2];
  }
  if (wheel) { r *= wheel[0]; g *= wheel[1]; b *= wheel[2]; }
  return { rgb: [r, g, b], additive };
}

function normalize(rgb) {
  const m = Math.max(rgb[0], rgb[1], rgb[2]);
  if (m <= 0.0001) return { color: [0, 0, 0], level: 0 };
  return { color: [rgb[0] / m, rgb[1] / m, rgb[2] / m], level: Math.min(1, m) };
}

/** Time the shutter is open from phase 0 to x (in periods), with an open fraction `duty` per period. */
function openTime(x, duty) {
  const k = Math.floor(x);
  return k * duty + Math.min(x - k, duty);
}

/**
 * Share of the frame the shutter is open (0…1). Strobes are integrated over the frame
 * (dt), so a 25 Hz strobe seen at 60 fps flickers with the right average instead of
 * aliasing into random on / off frames. acc = { phase, flashUntil, nextFlash }.
 */
export function shutterFactor(channel, v, acc, dt, time) {
  if (!channel) return 1;
  const r = findRange(channel.ranges, v);
  if (!r || r.mode === 'open') return 1;
  if (r.mode === 'closed') return 0;
  const hz = Math.max(0.1, lerpRange(r, v, r.hzFrom ?? 1, r.hzTo ?? 20));
  if (r.mode === 'random') {
    const t0 = time - dt;
    if (time >= acc.nextFlash) {
      acc.flashUntil = Math.max(time - dt * 0.5, acc.nextFlash) + 0.035;
      acc.nextFlash = time + (0.4 + Math.random() * 1.2) / hz;
    }
    if (dt <= 0) return time < acc.flashUntil ? 1 : 0;
    const on = Math.max(0, Math.min(time, acc.flashUntil) - Math.max(t0, acc.flashUntil - 0.035));
    return Math.min(1, on / dt);
  }
  const p0 = acc.phase || 0;
  const p1 = p0 + dt * hz;
  acc.phase = p1 % 1;
  if (r.mode === 'pulse') return 1 - ((p0 + p1) / 2) % 1;
  // A flash lasts ~30 ms or ~35% of the period for slow rates.
  const duty = Math.min(0.5, Math.max(0.12, 0.03 * hz));
  if (p1 - p0 < 1e-9) return p0 % 1 < duty ? 1 : 0;
  const f = (openTime(p1, duty) - openTime(p0, duty)) / (p1 - p0);
  return Math.round(Math.min(1, Math.max(0, f)) * 1e6) / 1e6;
}

// Mechanical wheels: one slot step takes about this long (s); the wheel goes the direct way.
const WHEEL_STEP = 0.07;
const GOBO_STEP = 0.09;

/** Moves a wheel position towards target at `rate` slots/s; snaps on the first frame. */
function travel(pos, target, rate, dt) {
  if (pos == null || dt <= 0 || !(rate > 0)) return target;
  const d = target - pos;
  const step = rate * dt;
  return Math.abs(d) <= step ? target : pos + Math.sign(d) * step;
}

/** Slots of a colour wheel channel in wheel order: explicit `wheel` list or the colour ranges. */
function wheelSlots(channel) {
  if (channel.__slots && channel.__slotsFor === channel.ranges) return channel.__slots;
  const list = Array.isArray(channel.wheel) && channel.wheel.length
    ? channel.wheel.slice()
    : (channel.ranges || []).filter((x) => x.color).sort((a, b) => a.from - b.from).map((x) => x.color);
  const slots = [];
  for (const c of list) if (slots[slots.length - 1] !== c) slots.push(c);
  Object.defineProperty(channel, '__slots', { value: slots, writable: true, configurable: true, enumerable: false });
  Object.defineProperty(channel, '__slotsFor', { value: channel.ranges, writable: true, configurable: true, enumerable: false });
  return slots;
}

/**
 * Colour wheel → { rgb (mix seen in the light), split: { a, b, t } | null }.
 * A slot is reached after the wheel has turned there (WHEEL_STEP per slot); in between, the
 * beam is split in two colours. Ranges: { color, split? } | { linear: true } (continuous position
 * over the wheel) | { mode: 'rotate', dir?, fastToSlow? } (scroll).
 */
function wheelColor(channel, v, acc, dt, wheelTime = WHEEL_STEP) {
  const r = findRange(channel.ranges, v);
  if (!r) return null;
  const slots = wheelSlots(channel);
  const n = slots.length;
  if (r.color && r.split) {
    const a = hexToRgb(r.color); const b = hexToRgb(r.split);
    return { rgb: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], split: { a, b, t: 0.5 } };
  }
  let target = null;
  if (r.color) {
    const k = slots.indexOf(r.color);
    if (k < 0 || !n) return { rgb: hexToRgb(r.color), split: null };
    target = k;
  } else if (r.linear && n) {
    target = Math.min(n - 1, Math.max(0, ((v - r.from) / Math.max(1, r.to - r.from)) * (n - 1)));
  } else if (r.mode === 'rotate' && n) {
    let k = (v - r.from) / Math.max(1, r.to - r.from);
    if (r.fastToSlow) k = 1 - k;
    const speed = (r.dir === -1 ? -1 : 1) * (0.3 + 3.7 * k);
    const base = acc.pos ?? 0;
    acc.pos = (((base + speed * dt) % n) + n) % n;
    const i = Math.floor(acc.pos); const t = acc.pos - i;
    return mixSlots(slots, i, (i + 1) % n, t);
  }
  if (target == null) return null;
  acc.pos = travel(acc.pos == null ? null : Math.min(n - 1, acc.pos), target, 1 / Math.max(0.005, wheelTime), dt);
  const i = Math.floor(acc.pos + 1e-6); const t = acc.pos - i;
  return mixSlots(slots, i, Math.min(n - 1, i + 1), t);
}

function mixSlots(slots, i, j, t) {
  const a = hexToRgb(slots[i]);
  if (t < 0.03 || i === j) return { rgb: a, split: null };
  const b = hexToRgb(slots[j]);
  if (t > 0.97) return { rgb: b, split: null };
  return { rgb: [a[0] * (1 - t) + b[0] * t, a[1] * (1 - t) + b[1] * t, a[2] * (1 - t) + b[2] * t], split: { a, b, t } };
}

/** Additive RGB of a group's colour channels (no wheel, no normalisation). */
function additiveRgb(group, read) {
  let r = 0; let g = 0; let b = 0;
  for (const [type, idx] of Object.entries(group.colors)) {
    const mul = ADDITIVE[type];
    if (!mul) continue;
    const v = read(idx) / 255;
    r += v * mul[0]; g += v * mul[1]; b += v * mul[2];
  }
  return [r, g, b];
}

/**
 * @param profile   normalized profile
 * @param dmx       Uint8Array(512) of the fixture's universe
 * @param address   1-based start address
 * @param opts      { invertPan, invertTilt }
 */
export function computeState(profile, dmx, address, rt, dt, time, opts = {}) {
  const c = compileProfile(profile);
  const base = address - 1;
  const read = (idx) => (dmx && base + idx < 512 ? dmx[base + idx] : 0);
  const ch = (idx) => c.channels[idx];
  const m = c.master;
  if (!rt.wheel) rt.wheel = { pos: null, scroll: 0 };
  if (!rt.pixelStrobe) rt.pixelStrobe = [];
  if (!rt.lens) rt.lens = { angle: 0 };

  let shutter = m.strobe != null ? shutterFactor(ch(m.strobe), read(m.strobe), rt, dt, time) : 1;
  // Xenon strobes glow for a moment after each flash; LEDs switch instantly.
  if (profile.xenon) {
    rt.glow = Math.max(shutter, (rt.glow || 0) * Math.exp(-Math.max(0, dt) / 0.04));
    shutter = rt.glow;
  }
  const wheelOut = m.colorWheel != null ? wheelColor(ch(m.colorWheel), read(m.colorWheel), rt.wheel, dt, profile.wheelTime) : null;
  const wheel = wheelOut ? wheelOut.rgb : null;
  let masterDim = 1;
  if (m.dimmer != null) masterDim = m.dimmerFine != null ? (read(m.dimmer) * 256 + read(m.dimmerFine)) / 65535 : read(m.dimmer) / 255;

  const master = mixColor(m, read, c.defaultColor, wheel);
  const mn = normalize(master.rgb);
  // Without a dimmer channel the colour level acts as the dimmer. A fixture with no colour
  // mixing (wheel-only, white strobe) is "lamp on", dimmed by what its wheel / CMY let through
  // (a black slot or full CMY is dark, not white).
  const level = mn.level;
  const intensity = (m.dimmer != null ? masterDim : 1) * level * shutter;
  const state = {
    color: mn.level > 0 ? mn.color : master.additive || wheel ? [0, 0, 0] : c.defaultColor,
    colorSplit: wheelOut && wheelOut.split && level > 0 ? wheelOut.split : null,
    intensity: Math.max(0, Math.min(1, intensity)),
    shutter,
    pan: 0,
    tilt: 0,
    // Share of the fixture's top pan / tilt speed (P/T speed channel).
    ptSpeed: 1,
    beamAngle: profile.beamAngle ? profile.beamAngle[0] : 25,
    zoom: 0,
    focus: 0.5,
    lensRot: 0,
    gobo: 0,
    goboRotation: 0,
    prism: 0,
    gobos: [],
    prisms: [],
    frost: 0,
    fog: 0,
    spark: 0,
    laserPattern: 0,
    laserSpin: 0,
    pixels: null,
  };

  // Pixels (bars, blinders, multi-cell fixtures)
  if ((profile.pixels || 1) > 1 || c.hasPixelColor || c.hasPixelDimmer) {
    // B-Eye: the "foreground" colour lights every bead, each bead's own colour adds to it.
    const addMaster = profile.pixelsAddMaster || 0;
    const fg = addMaster ? additiveRgb(m, read) : null;
    const independent = new Set(profile.independentPixels || []);
    const beye = profile.style === 'beye';
    const beads = addMaster || c.pixels.length;
    state.pixels = c.pixels.map((p, i) => {
      const own = independent.has(i);
      const hasColor = Object.keys(p.colors).length > 0;
      let mix = hasColor ? mixColor(p, read, c.defaultColor, own ? null : wheel) : master;
      if (fg && i < addMaster) {
        const rgb = [mix.rgb[0] + fg[0], mix.rgb[1] + fg[1], mix.rgb[2] + fg[2]];
        mix = { rgb, additive: true };
      }
      const pn = normalize(mix.rgb);
      const pDim = p.dimmer != null ? read(p.dimmer) / 255 : 1;
      let pShutter = own ? 1 : shutter;
      if (p.strobe != null) {
        rt.pixelStrobe[i] ||= { phase: 0, flashUntil: 0, nextFlash: 0 };
        pShutter *= shutterFactor(ch(p.strobe), read(p.strobe), rt.pixelStrobe[i], dt, time);
      }
      const dim = own ? pDim : pDim * masterDim;
      let lvl = mix.additive ? pn.level : 1;
      if (!mix.additive && p.dimmer == null && m.dimmer == null) lvl = 0; // nothing drives it
      const out = {
        color: pn.level > 0 ? pn.color : mix.additive ? [0, 0, 0] : c.defaultColor,
        intensity: Math.max(0, Math.min(1, lvl * dim * pShutter)),
      };
      // B-Eye: level of each die of the bead's RGBW chip (its lens projects them side by side).
      if (beye && i < beads) {
        const f = dim * pShutter;
        out.dies = DIE_TYPES.map((t) => {
          const bead = p.colors[t] != null ? read(p.colors[t]) / 255 : 0;
          const fore = addMaster && m.colors[t] != null ? read(m.colors[t]) / 255 : 0;
          return Math.min(1, bead + fore) * f;
        });
      }
      // RGB + warm white heads (LED retros): the 3D model lights the RGB ring and the
      // warm "filament" separately.
      if (p.colors.warmWhite != null && (p.colors.red != null || p.colors.green != null || p.colors.blue != null)) {
        const f = dim * pShutter;
        const lv = (t) => (p.colors[t] != null ? (read(p.colors[t]) / 255) * f : 0);
        out.ww = lv('warmWhite');
        out.rgb = [lv('red'), lv('green'), lv('blue')];
      }
      return out;
    });
    const main = addMaster ? state.pixels.slice(0, addMaster) : state.pixels;
    const max = main.reduce((a, p) => Math.max(a, p.intensity), 0);
    state.intensity = max;
    if (max > 0) {
      const avg = [0, 0, 0];
      for (const p of main) { avg[0] += p.color[0] * p.intensity; avg[1] += p.color[1] * p.intensity; avg[2] += p.color[2] * p.intensity; }
      state.color = normalize(avg).color;
    }
  }

  if (m.pan != null) {
    const v = (read(m.pan) * 256 + (m.panFine != null ? read(m.panFine) : 0)) / 65535;
    state.pan = (v - 0.5) * (profile.panRange || 540) * (opts.invertPan ? -1 : 1);
  }
  if (m.tilt != null) {
    const v = (read(m.tilt) * 256 + (m.tiltFine != null ? read(m.tiltFine) : 0)) / 65535;
    state.tilt = (v - 0.5) * (profile.tiltRange || 270) * (opts.invertTilt ? -1 : 1);
  }
  if (m.ptSpeed != null) {
    // Usually 0 = fastest … 255 = slowest (vector speed); `invert` for slow → fast channels.
    let k = read(m.ptSpeed) / 255;
    if (ch(m.ptSpeed).invert) k = 1 - k;
    state.ptSpeed = 1 - 0.96 * k;
  }
  if (m.zoom != null) {
    let z = read(m.zoom) / 255;
    if (ch(m.zoom).invert) z = 1 - z;
    state.zoom = z;
    if (profile.beamAngle) state.beamAngle = profile.beamAngle[0] + (profile.beamAngle[1] - profile.beamAngle[0]) * z;
  }
  if (m.focus != null) state.focus = read(m.focus) / 255;
  if (m.lensRot != null) {
    const v = read(m.lensRot);
    applyRotation(rt.lens, rotationFromRange(findRange(ch(m.lensRot).ranges || SIMPLE_ROT, v), v), dt);
    state.lensRot = rt.lens.angle;
  }
  computeBeamShaping(m, ch, read, rt, dt, state, profile);
  if (m.fog != null) state.fog = read(m.fog) / 255;

  // Cold spark machine: height channel, optionally gated by a "fire" channel.
  if (m.sparkHeight != null || m.sparkFire != null) {
    const height = m.sparkHeight != null ? read(m.sparkHeight) / 255 : 1;
    const fire = m.sparkFire != null ? read(m.sparkFire) > 127 : true;
    state.spark = fire ? height : 0;
  }

  // Laser: pattern picks one of the built-in looks, rotate = signed speed.
  if (m.laserPattern != null) state.laserPattern = Math.min(LASER_PATTERNS - 1, Math.floor((read(m.laserPattern) / 256) * LASER_PATTERNS));
  if (m.laserRotate != null) {
    const v = read(m.laserRotate);
    state.laserSpin = v < 10 ? 0 : v < 128 ? ((v - 10) / 117) * 4 : -((v - 128) / 127) * 4;
  }
  return state;
}

/** Gobo wheels, gobo / prism rotation and frost → state.gobos, state.prisms, state.frost. */
function computeBeamShaping(m, ch, read, rt, dt, state, profile = {}) {
  if (!rt.gobos) rt.gobos = [{ angle: 0, shake: 0, scroll: 0, pos: null }, { angle: 0, shake: 0, scroll: 0, pos: null }];
  if (!rt.prisms) rt.prisms = [{ angle: 0 }, { angle: 0 }];
  const wheels = [['gobo', 'goboRot'], ['gobo2', 'gobo2Rot']];
  const nWheels = m.gobo2 != null || m.gobo2Rot != null ? 2 : m.gobo != null || m.goboRot != null ? 1 : 0;
  const step = profile.goboTime || GOBO_STEP;
  for (let w = 0; w < nWheels; w++) {
    const [type, rotType] = wheels[w];
    const acc = rt.gobos[w];
    let slot = 0; let shake = 0; let rangeRot = null; let scrolling = false;
    if (m[type] != null) {
      const channel = ch(m[type]);
      const v = read(m[type]);
      const r = findRange(channel.ranges, v);
      if (r) {
        slot = r.gobo || 0;
        if (r.rotate === true) {
          // Wheel spin: the gobos scroll past one after another, either way.
          const slots = Math.max(1, ...channel.ranges.map((x) => x.gobo || 0)) + 1;
          const speed = (r.dir === -1 ? -1 : 1) * lerpRange(r, v, 0.6, 5);
          acc.scroll = ((((acc.pos ?? acc.scroll) + dt * speed) % slots) + slots) % slots;
          acc.pos = acc.scroll;
          slot = Math.round(acc.scroll) % slots;
          scrolling = true;
        } else if (r.rotate || r.index) rangeRot = r;
        if (r.shake) { shake = 1; acc.shake += dt * lerpRange(r, v, 9, 22); }
      } else if (!channel.ranges) slot = Math.floor(v / 16);
    }
    if (!scrolling) {
      // The wheel turns to the new gobo; it shows once it is (mostly) in front of the lens.
      acc.pos = travel(acc.pos, slot, 1 / step, dt);
      slot = Math.round(acc.pos);
    }
    if (m[rotType] != null) {
      const v = read(m[rotType]);
      const ranges = ch(m[rotType]).ranges;
      applyRotation(acc, rotationFromRange(findRange(ranges || SIMPLE_ROT, v), v), dt);
    } else if (rangeRot) {
      applyRotation(acc, rotationFromRange(rangeRot, read(m[type])), dt);
    }
    // Shake: the wheel jiggles back and forth around the slot, so the image moves sideways
    // (and turns a little on a rotating wheel).
    const wob = shake ? Math.sin(acc.shake) : 0;
    const angle = acc.angle + wob * 0.12;
    state.gobos.push({ slot, angle, shake: !!shake, shift: wob * 0.18 });
  }

  const prisms = [['prism', 'prismRot'], ['prism2', 'prism2Rot']];
  const nPrisms = m.prism2 != null || m.prism2Rot != null ? 2 : m.prism != null || m.prismRot != null ? 1 : 0;
  for (let k = 0; k < nPrisms; k++) {
    const [type, rotType] = prisms[k];
    const acc = rt.prisms[k];
    let facets = 0; let shape = 'circular'; let rangeRot = null;
    if (m[type] != null) {
      const v = read(m[type]);
      const channel = ch(m[type]);
      const r = findRange(channel.ranges, v);
      if (r) {
        facets = r.prism || 0;
        if (r.shape === 'linear') shape = 'linear';
        if (r.rotate || r.index) rangeRot = r;
      } else if (!channel.ranges) facets = v > 127 ? 3 : 0;
    }
    if (m[rotType] != null) {
      const v = read(m[rotType]);
      const ranges = ch(m[rotType]).ranges;
      applyRotation(acc, rotationFromRange(findRange(ranges || SIMPLE_ROT, v), v), dt);
    } else if (rangeRot) {
      applyRotation(acc, rotationFromRange(rangeRot, read(m[type])), dt);
    }
    state.prisms.push({ facets, shape, angle: acc.angle });
  }

  if (m.frost != null) {
    const v = read(m.frost);
    const r = findRange(ch(m.frost).ranges, v);
    state.frost = r && r.frost != null ? r.frost : v / 255;
  }

  // Older single-wheel fields, still used by simple models.
  if (state.gobos.length) {
    state.gobo = state.gobos[0].slot;
    state.goboRotation = state.gobos[0].angle;
  }
  const active = state.prisms.find((p) => p.facets > 0);
  state.prism = active ? active.facets : 0;
}
