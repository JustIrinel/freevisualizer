// Video clip from a .fvshow, rendered frame by frame: the app is stepped by exactly 1/fps s
// per video frame (whatever the real frame rate), every frame is encoded with WebCodecs and
// muxed to WebM with the song – smooth even on a slow laptop. Without WebCodecs it falls
// back to the real-time recorder while the show plays.
import { toast, safeFileName } from './dom.js';
import { tr } from './i18n.js';
import { muxWebM } from './webm-mux.js';
import { FORMATS, loadBrand, loadImage, drawCover, drawOverlay, cameraPath, pickMimeType } from './recorder.js';

export const OFFLINE_FPS = 30;

export function offlineSupported() {
  return typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';
}

async function pickVideoCodec(width, height, bitrate) {
  const list = [['vp09.00.40.08', 'V_VP9'], ['vp8', 'V_VP8']];
  for (const [codec, id] of list) {
    const config = { codec, width, height, bitrate, framerate: OFFLINE_FPS, latencyMode: 'quality' };
    try {
      const r = await VideoEncoder.isConfigSupported(config);
      if (r.supported) return { config, id };
    } catch (_) { /* try the next one */ }
  }
  return null;
}

const toBytes = (b) => (b instanceof ArrayBuffer ? new Uint8Array(b.slice(0)) : new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));

/** The song from `startMs` for `durMs`, as Opus packets (null when not possible). */
export async function encodeAudio(file, startMs, durMs) {
  if (!file || typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') return null;
  const rate = 48000;
  const config = { codec: 'opus', sampleRate: rate, numberOfChannels: 2, bitrate: 160000 };
  try { if (!(await AudioEncoder.isConfigSupported(config)).supported) return null; } catch (_) { return null; }
  const decoded = await new OfflineAudioContext(2, rate, rate).decodeAudioData(await file.arrayBuffer());
  const start = Math.round((startMs / 1000) * rate);
  const total = Math.min(decoded.length - start, Math.round((durMs / 1000) * rate));
  if (total <= 0) return null;
  const left = decoded.getChannelData(0);
  const right = decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : left;
  const chunks = [];
  let codecPrivate = null;
  let failure = null;
  const enc = new AudioEncoder({
    output: (chunk, meta) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      chunks.push({ timestamp: chunk.timestamp, duration: chunk.duration, data });
      if (meta && meta.decoderConfig && meta.decoderConfig.description) codecPrivate = toBytes(meta.decoderConfig.description);
    },
    error: (e) => { failure = e; },
  });
  enc.configure(config);
  for (let off = 0; off < total && !failure; off += rate) {
    const n = Math.min(rate, total - off);
    const data = new Float32Array(n * 2);
    data.set(left.subarray(start + off, start + off + n), 0);
    data.set(right.subarray(start + off, start + off + n), n);
    const ad = new AudioData({ format: 'f32-planar', sampleRate: rate, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((off / rate) * 1e6), data });
    enc.encode(ad);
    ad.close();
  }
  await enc.flush();
  enc.close();
  if (failure) throw failure;
  return { codec: 'A_OPUS', sampleRate: rate, channels: 2, codecPrivate, chunks };
}

function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = safeFileName(name, 'clip');
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}

const nextTask = () => new Promise((r) => setTimeout(r, 0));

/** Real-time fallback: play the show (song via the recorder) and record like a normal clip. */
async function realtimeFallback(clip, opts) {
  const ctl = clip.app.dmxShow;
  if (!pickMimeType()) { toast(tr('Browserul nu poate înregistra video. Folosește aplicația FreeVisualizer, Chrome sau Edge.'), 'error', 6000); return; }
  toast(tr('Randarea cadru cu cadru nu e disponibilă aici – înregistrez show-ul în timp real.'), 'info', 5000);
  ctl.seek(0);
  ctl.play({ withAudio: false });
  try {
    await clip.start({ ...opts, fromShow: false, demo: false, music: opts.music || ctl.audioFile, duration: ctl.player.duration / 1000 });
  } finally {
    ctl.pause();
  }
}

/** Render the loaded .fvshow (from the start, whole show) to a WebM clip. */
export async function renderShowClip(clip, opts) {
  const app = clip.app;
  const vis = app.vis;
  const ctl = app.dmxShow;
  if (!ctl || !ctl.player) { toast(tr('Deschide sau înregistrează întâi un show DMX.'), 'error'); return; }
  const [W, H] = FORMATS[opts.format].size.map((v) => Math.round((v * opts.scale) / 2) * 2);
  const codec = offlineSupported() ? await pickVideoCodec(W, H, opts.bitrate) : null;
  if (!codec) { await realtimeFallback(clip, opts); return; }

  const fps = OFFLINE_FPS;
  const startMs = 0;
  const durMs = Math.max(1000 / fps, ctl.player.duration - startMs);
  const frames = Math.max(1, Math.round((durMs / 1000) * fps));
  const brand = loadBrand();
  const logo = opts.overlay ? await loadImage(brand.logo) : null;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  const chunks = [];
  let failure = null;
  const encoder = new VideoEncoder({
    output: (chunk) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      chunks.push({ timestamp: chunk.timestamp, key: chunk.type === 'key', data });
    },
    error: (e) => { failure = e; },
  });
  encoder.configure(codec.config);

  // Same preparation as a live clip.
  const prev = { selected: [...app.selectedIds], labels: vis.settings.showLabels, camera: vis.getCamera(), fov: vis.camera.fov, engaged: ctl.engaged, time: ctl.player.time };
  ctl.pause();
  vis.camera.fov = opts.format === 'vertical' ? 72 : opts.format === 'square' ? 60 : prev.fov;
  app.select(null);
  vis.settings.showLabels = false;
  vis.applySettings();
  vis.setRenderSize([W, H]);
  vis.setQualityOverride?.('clip');
  document.body.classList.add('recording');
  const camPath = cameraPath(app, { ...opts, duration: durMs / 1000 });
  const prevPolar = vis.orbit.maxPolarAngle;
  if (camPath) vis.orbit.maxPolarAngle = Math.PI * 0.9;
  app.offlineRender = true;
  let cancelled = false;
  clip.active = true;
  clip._stopAll = () => { cancelled = true; };
  clip._showBadge();
  const badge = (text) => { const b = document.querySelector('#recBadge .txt'); if (b) b.textContent = text; };

  try {
    // Pre-roll on the first frame so moving heads are already in place.
    for (let i = 0; i < fps / 2; i++) { ctl.renderAt(startMs); if (camPath) camPath(0); app.stepFrame(1 / fps); }
    for (let i = 0; i < frames && !cancelled && !failure; i++) {
      ctl.renderAt(startMs + (i * 1000) / fps);
      if (camPath) camPath(i / fps);
      app.stepFrame(1 / fps);
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      drawCover(ctx, vis.renderer.domElement, W, H);
      if (opts.overlay) drawOverlay(ctx, W, H, brand, logo, opts.caption);
      const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
      encoder.encode(frame, { keyFrame: i % (fps * 2) === 0 });
      frame.close();
      if (i % 3 === 0) badge(tr('Randez {p}%', { p: Math.floor((i / frames) * 100) }));
      // Let the encoder catch up and the page breathe.
      while (encoder.encodeQueueSize > 4 && !failure) await nextTask();
      if (i % 4 === 0) await nextTask();
    }
    if (!failure) await encoder.flush();
  } catch (err) {
    failure = failure || err;
  } finally {
    try { encoder.close(); } catch (_) { /* already closed */ }
    app.offlineRender = false;
    app._last = performance.now();
    vis.camera.fov = prev.fov;
    vis.setQualityOverride?.(null);
    vis.setRenderSize(null);
    document.body.classList.remove('recording');
    vis.settings.showLabels = prev.labels;
    vis.applySettings();
    vis.orbit.maxPolarAngle = prevPolar;
    if (camPath) vis.setCamera(prev.camera);
    app.setSelection(prev.selected);
    ctl.seek(prev.time);
    if (!prev.engaged) ctl.stopPlayback();
    clip.active = false;
    clip._hideBadge();
  }
  if (failure) { toast(tr('Randarea a eșuat: {err}', { err: failure.message || String(failure) }), 'error', 8000); return; }
  if (cancelled) { toast(tr('Randare oprită.')); return; }

  badge(tr('Adaug muzica…'));
  let audio = null;
  const music = opts.music || ctl.audioFile;
  try {
    audio = await encodeAudio(music, startMs, durMs);
    if (music && !audio) toast(tr('Muzica nu a putut fi adăugată (codec indisponibil) – clipul e fără sunet.'), 'error', 6000);
  } catch (err) {
    toast(tr('Muzica nu a putut fi citită: {err}', { err: err.message }), 'error', 6000);
  }
  const bytes = muxWebM({ video: { codec: codec.id, width: W, height: H, frameDuration: Math.round(1e6 / fps), chunks }, audio });
  const blob = new Blob([bytes], { type: 'video/webm' });
  const name = `${(app.project.name || 'show').replace(/[^\p{L}\p{N} _.-]/gu, '').trim() || 'show'} – show ${opts.format === 'vertical' ? '9x16' : opts.format === 'square' ? '1x1' : '16x9'}.webm`;
  saveBlob(blob, name);
  clip.lastBlob = blob;
  toast(tr('Clip salvat: {file} ({mb} MB)', { file: name, mb: (blob.size / 1048576).toFixed(1) }), 'info', 6000);
}
