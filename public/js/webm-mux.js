// Minimal WebM (Matroska) writer for clips encoded with WebCodecs: one video track
// (VP8 / VP9) and an optional Opus audio track. Pure (no DOM): everything stays in memory
// and the result is one Uint8Array. Used for frame-exact offline rendering of a .fvshow.

const ID = {
  EBML: 0x1A45DFA3, EBMLVersion: 0x4286, EBMLReadVersion: 0x42F7, EBMLMaxIDLength: 0x42F2, EBMLMaxSizeLength: 0x42F3,
  DocType: 0x4282, DocTypeVersion: 0x4287, DocTypeReadVersion: 0x4285,
  Segment: 0x18538067, Info: 0x1549A966, TimecodeScale: 0x2AD7B1, MuxingApp: 0x4D80, WritingApp: 0x5741, Duration: 0x4489,
  Tracks: 0x1654AE6B, TrackEntry: 0xAE, TrackNumber: 0xD7, TrackUID: 0x73C5, TrackType: 0x83, FlagLacing: 0x9C, CodecID: 0x86,
  CodecPrivate: 0x63A2, CodecDelay: 0x56AA, SeekPreRoll: 0x56BB, DefaultDuration: 0x23E383,
  Video: 0xE0, PixelWidth: 0xB0, PixelHeight: 0xBA, Audio: 0xE1, SamplingFrequency: 0xB5, Channels: 0x9F,
  Cluster: 0x1F43B675, Timecode: 0xE7, SimpleBlock: 0xA3,
};

const text = (s) => new TextEncoder().encode(s);

function idBytes(id) {
  const out = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) out.unshift(v % 256);
  return Uint8Array.from(out);
}

/** EBML variable-length size. */
export function vint(n) {
  for (let len = 1; len <= 8; len++) {
    if (n < 2 ** (7 * len) - 1) {
      const b = new Uint8Array(len);
      let v = n;
      for (let i = len - 1; i >= 0; i--) { b[i] = v % 256; v = Math.floor(v / 256); }
      b[0] |= 1 << (8 - len);
      return b;
    }
  }
  throw new Error('EBML size too large');
}

function uintBytes(n) {
  const out = [];
  let v = Math.max(0, Math.round(n));
  do { out.unshift(v % 256); v = Math.floor(v / 256); } while (v > 0);
  return Uint8Array.from(out);
}

function floatBytes(x) {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, x);
  return b;
}

/** An element = { id, parts: Uint8Array[], size } so big payloads are never copied twice. */
function el(id, body) {
  const parts = [];
  let size = 0;
  for (const c of [].concat(body)) {
    if (!c) continue;
    if (c instanceof Uint8Array) { parts.push(c); size += c.length; } else { parts.push(...c.parts); size += c.size; }
  }
  const head = [idBytes(id), vint(size)];
  return { parts: [...head, ...parts], size: size + head[0].length + head[1].length };
}
const uel = (id, n) => el(id, uintBytes(n));
const fel = (id, x) => el(id, floatBytes(x));
const sel = (id, s) => el(id, text(s));

function simpleBlock(track, rel, key, data) {
  const head = new Uint8Array(4);
  head[0] = 0x80 | track; // track number as a 1-byte vint
  new DataView(head.buffer).setInt16(1, rel);
  head[3] = key ? 0x80 : 0;
  return el(ID.SimpleBlock, [head, data]);
}

/** OpusHead for CodecPrivate when the encoder did not give one. */
export function opusHead(channels, sampleRate = 48000, preSkip = 312) {
  const b = new Uint8Array(19);
  b.set(text('OpusHead'));
  const dv = new DataView(b.buffer);
  b[8] = 1; b[9] = channels;
  dv.setUint16(10, preSkip, true);
  dv.setUint32(12, sampleRate, true);
  dv.setInt16(16, 0, true);
  b[18] = 0;
  return b;
}

/**
 * @param o {
 *   video: { codec: 'V_VP9' | 'V_VP8', width, height, frameDuration (µs, optional), chunks: [{ timestamp (µs), key, data: Uint8Array }] },
 *   audio?: { codec: 'A_OPUS', sampleRate, channels, codecPrivate?: Uint8Array, chunks: [...] },
 *   app?: string }
 * @returns Uint8Array (the .webm file)
 */
export function muxWebM(o) {
  const app = o.app || 'FreeVisualizer';
  const v = o.video; const a = o.audio && o.audio.chunks.length ? o.audio : null;
  const endUs = (list) => (list.length ? list[list.length - 1].timestamp + (list[list.length - 1].duration || 0) : 0);
  const durationMs = Math.max(endUs(v.chunks) + (v.frameDuration || 0), a ? endUs(a.chunks) : 0) / 1000;

  const header = el(ID.EBML, [
    uel(ID.EBMLVersion, 1), uel(ID.EBMLReadVersion, 1), uel(ID.EBMLMaxIDLength, 4), uel(ID.EBMLMaxSizeLength, 8),
    sel(ID.DocType, 'webm'), uel(ID.DocTypeVersion, 4), uel(ID.DocTypeReadVersion, 2),
  ]);
  const info = el(ID.Info, [uel(ID.TimecodeScale, 1e6), sel(ID.MuxingApp, app), sel(ID.WritingApp, app), fel(ID.Duration, durationMs)]);
  const tracks = [el(ID.TrackEntry, [
    uel(ID.TrackNumber, 1), uel(ID.TrackUID, 1), uel(ID.TrackType, 1), uel(ID.FlagLacing, 0), sel(ID.CodecID, v.codec),
    v.frameDuration ? uel(ID.DefaultDuration, v.frameDuration * 1000) : null,
    el(ID.Video, [uel(ID.PixelWidth, v.width), uel(ID.PixelHeight, v.height)]),
  ])];
  if (a) {
    const priv = a.codecPrivate || opusHead(a.channels, a.sampleRate);
    const preSkip = priv.length >= 12 ? new DataView(priv.buffer, priv.byteOffset).getUint16(10, true) : 312;
    tracks.push(el(ID.TrackEntry, [
      uel(ID.TrackNumber, 2), uel(ID.TrackUID, 2), uel(ID.TrackType, 2), uel(ID.FlagLacing, 0), sel(ID.CodecID, a.codec || 'A_OPUS'),
      el(ID.CodecPrivate, priv), uel(ID.CodecDelay, Math.round((preSkip / 48000) * 1e9)), uel(ID.SeekPreRoll, 80e6),
      el(ID.Audio, [fel(ID.SamplingFrequency, a.sampleRate), uel(ID.Channels, a.channels)]),
    ]));
  }

  // Blocks in time order; a new cluster at every video keyframe (or before the int16 offset overflows).
  const blocks = [
    ...v.chunks.map((c) => ({ track: 1, ms: Math.round(c.timestamp / 1000), key: !!c.key, data: c.data })),
    ...(a ? a.chunks.map((c) => ({ track: 2, ms: Math.round(c.timestamp / 1000), key: true, data: c.data })) : []),
  ].sort((x, y) => x.ms - y.ms || x.track - y.track);
  const clusters = [];
  let cur = null;
  for (const b of blocks) {
    if (!cur || (b.track === 1 && b.key && b.ms > cur.ms) || b.ms - cur.ms > 30000) {
      cur = { ms: b.ms, items: [uel(ID.Timecode, b.ms)] };
      clusters.push(cur);
    }
    cur.items.push(simpleBlock(b.track, b.ms - cur.ms, b.key, b.data));
  }
  const segment = el(ID.Segment, [info, el(ID.Tracks, tracks), ...clusters.map((c) => el(ID.Cluster, c.items))]);

  const out = new Uint8Array(header.size + segment.size);
  let off = 0;
  for (const p of [...header.parts, ...segment.parts]) { out.set(p, off); off += p.length; }
  return out;
}
