import test from 'node:test';
import assert from 'node:assert/strict';
import { muxWebM, vint, opusHead } from '../public/js/webm-mux.js';

/** Tiny EBML reader: [{ id, start, size, end }] for the children of a range. */
function readId(b, p) {
  const first = b[p]; let len = 1;
  while (len <= 4 && !(first & (0x80 >> (len - 1)))) len++;
  let id = 0;
  for (let i = 0; i < len; i++) id = id * 256 + b[p + i];
  return { id, len };
}
function readSize(b, p) {
  const first = b[p]; let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
  let v = first & (0xff >> len);
  for (let i = 1; i < len; i++) v = v * 256 + b[p + i];
  return { size: v, len };
}
function children(b, start, end) {
  const out = [];
  for (let p = start; p < end;) {
    const { id, len } = readId(b, p);
    const s = readSize(b, p + len);
    const body = p + len + s.len;
    out.push({ id, start: body, size: s.size, end: body + s.size });
    p = body + s.size;
  }
  return out;
}
const find = (list, id) => list.filter((e) => e.id === id);

test('EBML sizes', () => {
  assert.deepEqual([...vint(0)], [0x80]);
  assert.deepEqual([...vint(126)], [0xfe]);
  assert.deepEqual([...vint(127)], [0x40, 0x7f]);
  assert.deepEqual([...vint(300)], [0x41, 0x2c]);
  const h = opusHead(2);
  assert.equal(new TextDecoder().decode(h.subarray(0, 8)), 'OpusHead');
});

test('WebM with VP9 video and Opus audio: valid structure, clusters at keyframes, block times', () => {
  const fps = 30;
  const video = { codec: 'V_VP9', width: 1080, height: 1920, frameDuration: Math.round(1e6 / fps), chunks: [] };
  for (let i = 0; i < 150; i++) video.chunks.push({ timestamp: Math.round((i * 1e6) / fps), key: i % 60 === 0, data: new Uint8Array([i % 256, 1, 2, 3]) });
  const audio = { codec: 'A_OPUS', sampleRate: 48000, channels: 2, chunks: [] };
  for (let i = 0; i < 250; i++) audio.chunks.push({ timestamp: i * 20000, data: new Uint8Array([9, 9]) });
  const file = muxWebM({ video, audio });

  const top = children(file, 0, file.length);
  assert.deepEqual(top.map((e) => e.id), [0x1A45DFA3, 0x18538067]);
  const header = children(file, top[0].start, top[0].end);
  const docType = find(header, 0x4282)[0];
  assert.equal(new TextDecoder().decode(file.subarray(docType.start, docType.end)), 'webm');
  assert.equal(top[1].end, file.length);

  const seg = children(file, top[1].start, top[1].end);
  const tracks = children(file, find(seg, 0x1654AE6B)[0].start, find(seg, 0x1654AE6B)[0].end);
  assert.equal(tracks.length, 2);
  const clusters = find(seg, 0x1F43B675);
  assert.equal(clusters.length, 3); // keyframes at 0, 2 s and 4 s

  let videoBlocks = 0; let audioBlocks = 0; let lastVideoMs = -1;
  for (const c of clusters) {
    const items = children(file, c.start, c.end);
    const tc = items[0];
    assert.equal(tc.id, 0xE7);
    let base = 0;
    for (let i = tc.start; i < tc.end; i++) base = base * 256 + file[i];
    for (const blk of find(items, 0xA3)) {
      const track = file[blk.start] & 0x7f;
      const rel = new DataView(file.buffer, blk.start + 1, 2).getInt16(0);
      if (track === 1) {
        videoBlocks++;
        const ms = base + rel;
        assert.ok(ms > lastVideoMs, 'video blocks in order');
        lastVideoMs = ms;
        if (rel === 0) assert.equal(file[blk.start + 3] & 0x80, 0x80, 'cluster starts on a keyframe');
      } else audioBlocks++;
    }
  }
  assert.equal(videoBlocks, 150);
  assert.equal(audioBlocks, 250);
  assert.equal(lastVideoMs, Math.round((149 * 1000) / 30));
});

test('video-only file has one track', () => {
  const file = muxWebM({ video: { codec: 'V_VP8', width: 64, height: 64, chunks: [{ timestamp: 0, key: true, data: new Uint8Array(10) }] } });
  const top = children(file, 0, file.length);
  const seg = children(file, top[1].start, top[1].end);
  const tr = find(seg, 0x1654AE6B)[0];
  assert.equal(children(file, tr.start, tr.end).length, 1);
});
