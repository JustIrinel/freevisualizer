// Details of the drawn room (banquet / empty hall): chandeliers, windows, ceiling, drape, wall colours,
// wainscoting, cove light and coloured uplighting. Pure data (no Three.js), tested in Node.
//
// project.room.features keeps only what the user or the assistant changed; everything else follows the
// room style, so a project without features looks exactly like the hall did before v1.11.
// The club room ("dark") is a black box and ignores these details.

const HEX = /^#[0-9a-f]{6}$/i;
export const CHANDELIER_STYLES = ['crystal', 'modern'];
export const CEILING_TYPES = ['flat', 'coffered', 'beams', 'tent'];
export const WINDOW_WALLS = ['left', 'right', 'back'];

/** What each style has when nothing was changed (the pre-v1.11 halls). */
export function featureDefaults(style) {
  const banquet = style === 'banquet';
  return {
    chandeliers: { count: banquet ? 4 : 0, style: 'crystal', rows: 2, drop: 1.25 },
    windows: { walls: banquet ? ['left', 'right'] : [], spacing: 4, curtainColor: '#7a2232' },
    ceiling: { type: banquet ? 'coffered' : 'flat', color: banquet ? '#f2eee6' : '#8a8884' },
    drape: { on: banquet, color: '#f3ece2' },
    wallColors: { back: null, left: null, right: null },
    wainscot: banquet,
    coves: { on: banquet, color: '#ffd7a0' },
    uplight: { on: false, color: '#ff9a3c' },
  };
}

const num = (v, lo, hi) => (v !== null && v !== '' && v !== undefined && Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : undefined);
const hex = (v) => (typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : undefined);
const bool = (v) => (typeof v === 'boolean' ? v : undefined);
const oneOf = (v, list) => (list.includes(v) ? v : undefined);

/** Drop the keys that are undefined; null when nothing is left. */
function compact(o) {
  const out = {};
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined) continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const c = compact(v);
      if (c) out[k] = c;
    } else out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

/** project.room.features as stored: only valid overrides, or null. */
export function normalizeRoomFeatures(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const ch = raw.chandeliers || {};
  const win = raw.windows || {};
  const ceil = raw.ceiling || {};
  const drape = raw.drape || {};
  const wc = raw.wallColors || {};
  const cove = raw.coves || {};
  const up = raw.uplight || {};
  const walls = Array.isArray(win.walls) ? WINDOW_WALLS.filter((w) => win.walls.includes(w)) : undefined;
  return compact({
    chandeliers: {
      count: num(ch.count, 0, 24) === undefined ? undefined : Math.round(num(ch.count, 0, 24)),
      style: oneOf(ch.style, CHANDELIER_STYLES),
      rows: num(ch.rows, 1, 4) === undefined ? undefined : Math.round(num(ch.rows, 1, 4)),
      drop: num(ch.drop, 0.3, 4),
    },
    windows: { walls, spacing: num(win.spacing, 2, 12), curtainColor: hex(win.curtainColor) },
    ceiling: { type: oneOf(ceil.type, CEILING_TYPES), color: hex(ceil.color) },
    drape: { on: bool(drape.on), color: hex(drape.color) },
    wallColors: { back: hex(wc.back), left: hex(wc.left), right: hex(wc.right) },
    wainscot: bool(raw.wainscot),
    coves: { on: bool(cove.on), color: hex(cove.color) },
    uplight: { on: bool(up.on), color: hex(up.color) },
  });
}

/** Style defaults with the room's overrides on top: everything buildVenue needs. */
export function resolveRoomFeatures(room) {
  const d = featureDefaults(room && room.style);
  const f = normalizeRoomFeatures(room && room.features) || {};
  const out = {};
  for (const [k, v] of Object.entries(d)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) out[k] = { ...v, ...(f[k] || {}) };
    else out[k] = f[k] !== undefined ? f[k] : v;
  }
  if (out.chandeliers.rows > Math.max(1, out.chandeliers.count)) out.chandeliers.rows = Math.max(1, out.chandeliers.count);
  return out;
}

/** Merge a patch (same shape as features, may be partial) into stored features. */
export function mergeRoomFeatures(stored, patch) {
  const a = normalizeRoomFeatures(stored) || {};
  const b = normalizeRoomFeatures(patch) || {};
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...(a[k] || {}), ...v } : v;
  // A wall colour given as null goes back to the room's wall colour.
  const wc = patch && patch.wallColors;
  if (wc && out.wallColors) for (const side of ['back', 'left', 'right']) if (wc[side] === null) delete out.wallColors[side];
  return normalizeRoomFeatures(out);
}

const lin = (a, b, n) => (n === 1 ? [(a + b) / 2] : Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1)));

/** Where the chandeliers hang (x, z), over the guests; 4 in 2 rows = the classic hall. */
export function chandelierSpots(w, d, count, rows) {
  const n = Math.max(0, Math.round(count));
  if (!n) return [];
  const r = Math.max(1, Math.min(Math.round(rows) || 1, n, 4));
  const zs = r === 1 ? [0.06 * d] : r === 2 ? [-0.12 * d, 0.25 * d] : lin(-0.2 * d, 0.32 * d, r);
  const per = Math.ceil(n / r);
  const out = [];
  let left = n;
  for (const z of zs) {
    const k = Math.min(per, left);
    if (!k) break;
    const half = k === 1 ? 0 : k === 2 ? 0.27 * w : Math.min(0.4, 0.27 + 0.04 * (k - 2)) * w;
    for (const x of lin(-half, half, k)) out.push([Math.round(x * 1000) / 1000, Math.round(z * 1000) / 1000]);
    left -= k;
  }
  return out;
}

/** Window centres along a wall of length `len` (local x), every `spacing` metres. */
export function windowSpots(len, spacing = 4, keepClear = 0) {
  const out = [];
  for (let v = -len / 2 + spacing * 0.75; v <= len / 2 - spacing / 2 + 1e-9; v += spacing) {
    if (Math.abs(v) < keepClear) continue;
    if (Math.abs(v) + 0.85 > len / 2) continue;
    out.push(Math.round(v * 1000) / 1000);
  }
  return out;
}

/** The chiffon drape behind the DJ: width in metres. */
export const drapeWidth = (w) => Math.min(w * 0.55, 12);
