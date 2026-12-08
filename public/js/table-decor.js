// Table decor for the whole event (round guest tables and the head table): chairs, tablecloth,
// overlay, centerpieces and the place settings. Pure data (no Three.js), tested in Node.
//
// project.decor keeps only what the user or the assistant changed; everything else is the default
// (gold Chiavari chairs, ivory cloth, tall flower centerpieces, full place settings).

const HEX = /^#[0-9a-f]{6}$/i;
export const CHAIR_STYLES = ['chiavari-gold', 'chiavari-silver', 'chiavari-white', 'chiavari-clear', 'cover'];
export const CENTERPIECES = ['tall', 'low', 'candelabra', 'none'];

export const DECOR_DEFAULTS = Object.freeze({
  chairs: 'chiavari-gold',
  sash: '#c9a7a0', // the bow on covered chairs (dusty rose)
  cushion: '#f3eee6',
  cloth: '#f1ece2',
  overlay: null, // a second, shorter cloth on top (napron); null = none
  centerpiece: 'tall',
  flowers: '#f2d0d6',
  tableware: true,
});

const hex = (v) => (typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : undefined);
const oneOf = (v, list) => (list.includes(v) ? v : undefined);

/** project.decor as stored: only valid overrides, or null. */
export function normalizeDecor(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  const put = (k, v) => { if (v !== undefined) out[k] = v; };
  put('chairs', oneOf(raw.chairs, CHAIR_STYLES));
  put('sash', hex(raw.sash));
  put('cushion', hex(raw.cushion));
  put('cloth', hex(raw.cloth));
  if (raw.overlay === null || raw.overlay === false) out.overlay = null;
  else put('overlay', hex(raw.overlay));
  put('centerpiece', oneOf(raw.centerpiece, CENTERPIECES));
  put('flowers', hex(raw.flowers));
  if (typeof raw.tableware === 'boolean') out.tableware = raw.tableware;
  return Object.keys(out).length ? out : null;
}

/** Defaults with the project's overrides on top. */
export function resolveDecor(decor) {
  return { ...DECOR_DEFAULTS, ...(normalizeDecor(decor) || {}) };
}

/** Merge a patch into the stored decor (overlay: null removes it). */
export function mergeDecor(stored, patch) {
  const a = normalizeDecor(stored) || {};
  const b = normalizeDecor(patch) || {};
  const out = { ...a, ...b };
  // Dropping a value that equals the default keeps the stored decor short.
  for (const [k, v] of Object.entries(out)) if (v === DECOR_DEFAULTS[k]) delete out[k];
  return Object.keys(out).length ? out : null;
}

/** A short stable key: rebuild the tables only when the decor really changed. */
export function decorKey(decor) {
  const d = resolveDecor(decor);
  return [d.chairs, d.sash, d.cushion, d.cloth, d.overlay || '-', d.centerpiece, d.flowers, d.tableware ? 1 : 0].join('|');
}

/**
 * Place settings round a table of `diameter` with `chairs` chairs: one per chair, facing it,
 * 0.2 m in from the edge. [{ x, z, angle }] with angle = direction from the centre to the chair.
 */
export function placeSettingSpots(diameter, chairs) {
  const r = Math.max(0.2, diameter / 2 - 0.2);
  return Array.from({ length: chairs }, (_, i) => {
    const a = (i / chairs) * Math.PI * 2;
    return { x: Math.round(Math.cos(a) * r * 1000) / 1000, z: Math.round(Math.sin(a) * r * 1000) / 1000, angle: a };
  });
}

/** Head table: how many seats along its back side (0.65 m each), centred. */
export function headTableSeats(width) {
  // Even, so the couple sits in the very middle with the witnesses paired on each side.
  const n = Math.max(2, Math.floor((width - 0.3) / 0.65 / 2) * 2);
  const step = Math.min(0.75, (width - 0.3) / n);
  return Array.from({ length: n }, (_, i) => Math.round((-((n - 1) * step) / 2 + i * step) * 1000) / 1000);
}
