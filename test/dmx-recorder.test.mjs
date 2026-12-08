import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ShowRecorder, ShowPlayer, parseShow, stateAt, frameIndexAt, encodeShow, decodeShow, serializeShow, formatTime, bytesToBase64, base64ToBytes,
} from '../public/js/dmx-recorder.js';

/** Deterministic test signal: channel values that change over time, universe 2 only now and then. */
function frameAt(u, t) {
  const b = new Uint8Array(512);
  if (u === 1) {
    b[0] = 255;                           // dimmer always on
    b[1] = Math.floor(t / 100) % 256;     // ramps every 100 ms
    b[7] = (Math.floor(t / 500) % 2) * 200; // blinks
  } else {
    for (let i = 0; i < 512; i++) b[i] = (i + Math.floor(t / 1000)) % 256; // whole frame changes every second
  }
  return b;
}

function record(ms, { step = 25, keyframeMs = 1000 } = {}) {
  const rec = new ShowRecorder({ keyframeMs });
  const origin = 5000; // any clock
  for (let t = 0; t <= ms; t += step) {
    rec.capture(1, frameAt(1, t), origin + t);
    if (t % 100 === 0) rec.capture(2, frameAt(2, t), origin + t);
  }
  return { rec, show: rec.finish(origin + ms) };
}

test('base64 round trip and time format', () => {
  const b = new Uint8Array(512).map((_, i) => (i * 7) % 256);
  assert.deepEqual(base64ToBytes(bytesToBase64(b)), b);
  assert.equal(formatTime(0), '00:00');
  assert.equal(formatTime(61_900), '01:01');
  assert.equal(formatTime(3_725_000), '62:05');
});

test('recorder stores keyframes plus small deltas and skips identical frames', () => {
  const rec = new ShowRecorder({ keyframeMs: 1000 });
  const a = new Uint8Array(512); a[3] = 10;
  assert.equal(rec.capture(1, a, 100), true); // first frame = keyframe
  assert.equal(rec.capture(1, a, 120), false); // nothing changed
  a[3] = 11; a[400] = 9;
  assert.equal(rec.capture(1, a, 140), true);
  assert.deepEqual(rec.frames[1], { t: 40, u: 1, d: [3, 11, 400, 9] });
  assert.equal(rec.capture(1, a, 1200), true); // keyframe due even without changes
  assert.ok(rec.frames[2].k);
  const show = rec.finish(1500);
  assert.equal(show.format, 'fvshow');
  assert.equal(show.duration, 1400);
  assert.deepEqual(show.universes, [1]);
});

test('stateAt rebuilds exactly the recorded values at any time (keyframe + deltas)', () => {
  const { show } = record(6000);
  const parsed = parseShow(JSON.parse(JSON.stringify(show)));
  for (const t of [0, 25, 990, 1000, 1010, 2499, 3333, 5975, 6000]) {
    const { state } = stateAt(parsed, t);
    // Last captured time <= t for each universe.
    const t1 = Math.floor(t / 25) * 25;
    const t2 = Math.floor(t / 100) * 100;
    assert.deepEqual(state.get(1), frameAt(1, t1), `u1 @${t}`);
    assert.deepEqual(state.get(2), frameAt(2, t2), `u2 @${t}`);
  }
});

test('player: stepping forward equals seeking, backwards seeks, clamps to the duration', () => {
  const { show } = record(4000);
  const parsed = parseShow(show);
  const p = new ShowPlayer(parsed);
  for (let t = 0; t <= 4000; t += 33) {
    p.advanceTo(t);
    const ref = stateAt(parsed, t).state;
    assert.deepEqual(p.state.get(1), ref.get(1), `step @${t}`);
    assert.deepEqual(p.state.get(2), ref.get(2), `step @${t}`);
  }
  p.advanceTo(1234); // backwards
  assert.deepEqual(p.state.get(1), frameAt(1, 1225));
  p.seek(99999);
  assert.equal(p.time, parsed.duration);
  assert.ok(p.ended);
});

test('before the first frame every known universe is dark', () => {
  const parsed = parseShow({ format: 'fvshow', version: 1, universes: [1, 3], frames: [{ t: 500, u: 1, k: bytesToBase64(new Uint8Array(512).fill(9)) }] });
  const { state, index } = stateAt(parsed, 100);
  assert.equal(index, -1);
  assert.equal(state.get(1)[0], 0);
  assert.equal(state.get(3)[0], 0);
  assert.equal(stateAt(parsed, 500).state.get(1)[0], 9);
  assert.equal(frameIndexAt(parsed.frames, 499), -1);
});

test('encode / decode (gzip and plain JSON) keep the show; wrong files are refused', async () => {
  const { show } = record(3000);
  const gz = await encodeShow(show);
  assert.equal(gz[0], 0x1f); // gzip magic
  const plain = await encodeShow(show, { gzip: false });
  assert.ok(gz.length < plain.length / 2, `gzip ${gz.length} vs ${plain.length}`);
  for (const bytes of [gz, plain]) {
    const back = await decodeShow(bytes);
    assert.equal(back.duration, show.duration);
    assert.deepEqual(back.universes, [1, 2]);
    assert.deepEqual(stateAt(back, 2222).state.get(1), frameAt(1, 2200));
  }
  // Re-saving a loaded show gives the same file content.
  const again = await decodeShow(await encodeShow(serializeShow(await decodeShow(gz))));
  assert.deepEqual(stateAt(again, 2999).state.get(2), frameAt(2, 2900));
  await assert.rejects(decodeShow(new TextEncoder().encode('{"fixtures":[]}')), /fvshow/);
  await assert.rejects(decodeShow(new TextEncoder().encode('not json')), /fvshow/);
});
