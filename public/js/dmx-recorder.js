// DMX show recording and playback (.fvshow). Pure logic: no DOM, no Three.js,
// so it runs (and is tested) in Node as well as in the page.
//
// A show is a list of frames sorted by time. Each frame belongs to one universe and is
// either a keyframe (all 512 channels, base64) or a delta (only the channels that changed
// since the previous frame of that universe). A keyframe is stored every `keyframeMs`, so
// seeking only replays the deltas since the nearest keyframe.
//
// File: { format: 'fvshow', version: 1, duration, keyframeMs, universes: [1, 2],
//         frames: [{ t, u, k: '<base64 512 bytes>' } | { t, u, d: [ch, value, ch, value, …] }] }
// (t in ms since the start of the recording, ch 0-based.) Saved gzipped when possible.

export const SHOW_FORMAT = 'fvshow';
export const SHOW_VERSION = 1;
export const KEYFRAME_MS = 2000;
export const SHOW_EXTENSION = '.fvshow';

// ------------------------------------------------------------------ base64
export function bytesToBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x2000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x2000));
  return btoa(s);
}

export function base64ToBytes(b64, size = 512) {
  const bin = atob(b64);
  const out = new Uint8Array(size);
  for (let i = 0; i < size && i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** "mm:ss" for a time in ms (hours fold into the minutes). */
export function formatTime(ms) {
  const s = Math.max(0, Math.floor((ms || 0) / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

// ------------------------------------------------------------------ recording
export class ShowRecorder {
  /** @param keyframeMs a full frame per universe at least this often */
  constructor({ keyframeMs = KEYFRAME_MS } = {}) {
    this.keyframeMs = keyframeMs;
    this.frames = [];
    this.last = new Map();     // universe -> Uint8Array (last captured values)
    this.lastKey = new Map();  // universe -> t of its last keyframe
    this.origin = null;        // caller clock at the first capture
    this.lastT = 0;
  }

  /** Time (ms) since the first captured frame, for a time on the caller's clock. */
  elapsed(now) {
    return this.origin == null ? 0 : Math.max(this.lastT, now - this.origin);
  }

  /**
   * Store one universe frame. `now` is any monotonic clock in ms (performance.now()).
   * Returns true when something was stored (identical frames between keyframes are skipped).
   */
  capture(universe, buf, now) {
    if (this.origin == null) this.origin = now;
    const t = Math.round(this.elapsed(now));
    this.lastT = t;
    const prev = this.last.get(universe);
    const keyDue = !prev || t - this.lastKey.get(universe) >= this.keyframeMs;
    if (!keyDue) {
      const d = [];
      for (let i = 0; i < 512; i++) {
        const v = buf[i] | 0;
        if (v !== prev[i]) d.push(i, v);
      }
      if (!d.length) return false;
      // A delta with more than ~1/3 of the channels is bigger than a keyframe.
      if (d.length < 340) {
        this.frames.push({ t, u: universe, d });
        prev.set(buf.subarray(0, 512));
        return true;
      }
    }
    const copy = new Uint8Array(512);
    copy.set(buf.subarray(0, Math.min(512, buf.length)));
    this.last.set(universe, copy);
    this.lastKey.set(universe, t);
    this.frames.push({ t, u: universe, k: bytesToBase64(copy) });
    return true;
  }

  get frameCount() {
    return this.frames.length;
  }

  get universes() {
    return [...this.last.keys()].sort((a, b) => a - b);
  }

  /** The finished show (plain JSON object). `now` sets the duration (default: last frame). */
  finish(now) {
    const duration = now == null || this.origin == null ? this.lastT : Math.max(this.lastT, Math.round(now - this.origin));
    return {
      format: SHOW_FORMAT,
      version: SHOW_VERSION,
      createdAt: new Date().toISOString(),
      duration,
      keyframeMs: this.keyframeMs,
      universes: this.universes,
      frames: this.frames.slice(),
    };
  }
}

// ------------------------------------------------------------------ loading
/**
 * Validate a show object (from JSON) and prepare it for playback: frames sorted by time,
 * keyframes decoded to bytes. Throws with a readable message on a wrong file.
 */
export function parseShow(raw) {
  if (!raw || typeof raw !== 'object' || raw.format !== SHOW_FORMAT || !Array.isArray(raw.frames)) throw new Error('not a .fvshow file');
  if (Number(raw.version) > SHOW_VERSION) throw new Error(`.fvshow version ${raw.version} is newer than this app`);
  const frames = [];
  for (const f of raw.frames) {
    if (!f || !Number.isFinite(Number(f.t)) || !Number.isFinite(Number(f.u))) continue;
    const t = Math.max(0, Number(f.t));
    const u = Math.round(Number(f.u));
    if (typeof f.k === 'string') frames.push({ t, u, full: base64ToBytes(f.k) });
    else if (Array.isArray(f.d)) frames.push({ t, u, d: f.d.map((x) => x | 0) });
  }
  // Stable sort keeps the recorded order of frames with the same time.
  frames.sort((a, b) => a.t - b.t);
  const universes = [...new Set([...(Array.isArray(raw.universes) ? raw.universes.map(Number) : []), ...frames.map((f) => f.u)])]
    .filter(Number.isFinite).sort((a, b) => a - b);
  const last = frames.length ? frames[frames.length - 1].t : 0;
  return {
    format: SHOW_FORMAT,
    version: SHOW_VERSION,
    createdAt: raw.createdAt || null,
    duration: Math.max(last, Number(raw.duration) || 0),
    keyframeMs: Number(raw.keyframeMs) || KEYFRAME_MS,
    universes,
    frames,
  };
}

/** Index of the last frame with t <= time (-1 if none). */
export function frameIndexAt(frames, time) {
  let lo = 0; let hi = frames.length - 1; let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= time) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

function applyFrame(state, f) {
  let buf = state.get(f.u);
  if (!buf) { buf = new Uint8Array(512); state.set(f.u, buf); }
  if (f.full) buf.set(f.full);
  else for (let i = 0; i + 1 < f.d.length; i += 2) if (f.d[i] >= 0 && f.d[i] < 512) buf[f.d[i]] = f.d[i + 1];
}

/**
 * DMX values of every universe at `time` (ms) of a parsed show: the nearest keyframe of each
 * universe plus the deltas after it. Universes with nothing recorded yet are all zero.
 * @returns {{ state: Map<number, Uint8Array>, index: number }} index = last applied frame
 */
export function stateAt(show, time, state = new Map()) {
  for (const u of show.universes) {
    if (!state.has(u)) state.set(u, new Uint8Array(512));
    else state.get(u).fill(0);
  }
  const frames = show.frames;
  const idx = frameIndexAt(frames, time);
  if (idx < 0) return { state, index: idx };
  // Walk back to the last keyframe of every universe seen on the way.
  const keyAt = new Map();
  const pending = new Set(show.universes);
  let start = 0;
  for (let i = idx; i >= 0 && pending.size; i--) {
    const f = frames[i];
    if (!keyAt.has(f.u) && f.full) { keyAt.set(f.u, i); pending.delete(f.u); }
    start = i;
  }
  for (let i = start; i <= idx; i++) {
    const f = frames[i];
    const k = keyAt.get(f.u);
    if (k != null && i < k) continue; // older than the keyframe we start from
    applyFrame(state, f);
  }
  return { state, index: idx };
}

/** Steps through a parsed show without interpolation: every frame is applied exactly once. */
export class ShowPlayer {
  constructor(show) {
    this.show = show;
    this.state = new Map();
    this.time = 0;
    this.index = -1;
    this.seek(0);
  }

  get duration() {
    return this.show.duration;
  }

  /** Jump to any time: rebuilt from the nearest keyframe + deltas. */
  seek(time) {
    const t = Math.max(0, Math.min(this.duration, time));
    this.index = stateAt(this.show, t, this.state).index;
    this.time = t;
    return this.state;
  }

  /** Move forward to `time` applying the frames on the way (backwards = seek). */
  advanceTo(time) {
    const t = Math.max(0, Math.min(this.duration, time));
    if (t < this.time) return this.seek(t);
    const frames = this.show.frames;
    while (this.index + 1 < frames.length && frames[this.index + 1].t <= t) {
      this.index++;
      applyFrame(this.state, frames[this.index]);
    }
    this.time = t;
    return this.state;
  }

  get ended() {
    return this.time >= this.duration;
  }
}

// ------------------------------------------------------------------ file encoding
const hasStreams = () => typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';

async function pipeBytes(bytes, transform) {
  const stream = new Blob([bytes]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Serialize a show (as returned by ShowRecorder.finish) to file bytes: gzip JSON, or plain JSON. */
export async function encodeShow(show, { gzip = true } = {}) {
  const json = new TextEncoder().encode(JSON.stringify(show));
  if (!gzip || !hasStreams()) return json;
  return pipeBytes(json, new CompressionStream('gzip'));
}

/** File bytes (gzip or plain JSON) → parsed show ready for ShowPlayer. */
export async function decodeShow(bytes) {
  let data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (data[0] === 0x1f && data[1] === 0x8b) {
    if (!hasStreams()) throw new Error('gzip is not supported here');
    data = await pipeBytes(data, new DecompressionStream('gzip'));
  }
  let raw;
  try { raw = JSON.parse(new TextDecoder().decode(data)); } catch (_) { throw new Error('not a .fvshow file'); }
  return parseShow(raw);
}

/** Back to the plain file form (keyframes as base64) – e.g. to save a loaded show again. */
export function serializeShow(show) {
  return {
    format: SHOW_FORMAT,
    version: SHOW_VERSION,
    createdAt: show.createdAt || new Date().toISOString(),
    duration: show.duration,
    keyframeMs: show.keyframeMs,
    universes: show.universes,
    frames: show.frames.map((f) => (f.full ? { t: f.t, u: f.u, k: bytesToBase64(f.full) } : f.k ? f : { t: f.t, u: f.u, d: f.d })),
  };
}
