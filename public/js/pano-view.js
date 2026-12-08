// "🌐 Panoramă 360°": a 360° photo (or a frame of a 360° video) of the real venue. Click the 4 floor
// corners on the unrolled image; the 360° view then stands where the camera stood, with the
// show's light falling on the real room (scene3d.setPanorama / setPanoCamera).
import { h, toast, openModal, numberInput, field } from './dom.js';
import { tr } from './i18n.js';
import { fitRoomFromCorners, dirToUv, uvToDir, normalizePanorama } from './pano-math.js';
import { qualityPreset } from './quality.js';

const LABELS = ['A', 'B', 'C', 'D'];
const COLORS = ['#ff5a6a', '#ffc94a', '#4ade80', '#5ab4ff'];
const REASONS = {
  corners: () => tr('Pune toate cele 4 colțuri.'),
  horizon: () => tr('Un colț e deasupra orizontului: colțurile podelei sunt în jumătatea de jos a imaginii. Verifică și înălțimea camerei.'),
  order: () => tr('Colțurile nu formează sala: pune-le în ordinea A (stânga-spate, spre DJ), B, C, D, de jur împrejur.'),
};

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(tr('Imaginea nu poate fi citită')));
    img.src = src;
  });
}

/** Image / video frame → canvas at most `max` px wide; refuses pictures that aren't 2:1. */
export function panoCanvas(source, w, hgt, max) {
  if (Math.abs(w / hgt - 2) > 0.04) throw new Error(tr('Nu pare o panoramă 360° (imaginea trebuie să fie de 2 ori mai lată decât înaltă, „echirectangulară”).'));
  const k = Math.min(1, max / w);
  const c = document.createElement('canvas');
  c.width = Math.round(w * k);
  c.height = Math.round(c.width / 2);
  c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
  return c;
}

export class PanoViewController {
  constructor(app) {
    this.app = app;
    this.active = false;
    this.image = null;
    this._asset = null;
    this.bar = null;
  }

  get pano() {
    return this.app.project && this.app.project.panorama;
  }

  bind() {
    const app = this.app;
    app.actions.panorama = () => this.openDialog();
    app.actions['pano-view'] = () => (this.pano ? this.toggle() : this.openDialog());
    app.vis.onPanoView = (on) => { if (!on && this.active) { this.active = false; this._updateUi(); } };
    this._updateUi();
  }

  /** After a project load / undo: keep the panorama in step with project.panorama. */
  async sync() {
    const p = this.pano;
    if (!p) {
      if (this.active) this.exit();
      this.image = null;
      this._asset = null;
      this.app.vis.setPanorama(null);
      this._updateUi();
      return;
    }
    if (p.asset !== this._asset) {
      this._asset = p.asset;
      try { this.image = await loadImage(`/api/models/${p.asset}`); } catch (_) { this.image = null; }
      if (this._asset !== p.asset) return; // a newer sync took over
      if (!this.image) toast(tr('Panorama 360° lipsește de pe acest calculator: încarc-o din nou din Scenă → 🌐 Panoramă 360°.'), 'error', 7000);
    }
    this.app.vis.setPanorama(this.image ? p : null, this.image);
    if (this.active && this.image) this.enter();
    this._updateUi();
  }

  enter() {
    if (!this.pano || !this.image) return false;
    if (this.app.photoView && this.app.photoView.active) this.app.photoView.exit();
    if (!this.app.vis.setPanoCamera()) return false;
    this.active = true;
    this._updateUi();
    return true;
  }

  exit() {
    this.active = false;
    this.app.vis.clearPanoCamera();
    this._updateUi();
  }

  toggle() {
    if (this.active) this.exit(); else this.enter();
  }

  _updateUi() {
    const btn = document.getElementById('panoViewBtn');
    if (btn) {
      btn.classList.toggle('active', this.active);
      btn.title = this.pano ? tr('Vedere 360°: din locul camerei, cu luminile show-ului peste sala reală') : tr('🌐 Panoramă 360°');
    }
    if (!this.bar) {
      const vp = document.getElementById('viewport');
      if (!vp) return;
      this.bar = h('div', { class: 'photo-bar hidden' },
        h('span', { class: 'muted small' }, tr('🌐 Vedere 360° · trage ca să te rotești, rotița = zoom')),
        h('button', { onclick: () => this.openDialog(), title: tr('Mută colțurile, înălțimea camerei sau expunerea') }, tr('✎ Ajustează')),
        h('button', { onclick: () => this.exit() }, tr('✕ Vedere normală')));
      vp.appendChild(this.bar);
    }
    this.bar.classList.toggle('hidden', !this.active);
  }

  // ------------------------------------------------------------------ dialog
  async openDialog() {
    const app = this.app;
    const old = this.pano;
    const room = app.project.room;
    const hasScan = !!(room.scan && room.source === 'scan');
    const st = {
      canvas: null, // new image (not uploaded yet)
      image: old ? this.image : null,
      imageWidth: old ? old.imageWidth : 0,
      imageHeight: old ? old.imageHeight : 0,
      corners: old && old.corners ? old.corners.map((p) => ({ ...p })) : [],
      camHeight: old ? old.camHeight : 1.6,
      height: old ? old.room.height : room.height,
      pitch: old ? old.pitch : 0,
      roll: old ? old.roll : 0,
      exposure: old ? old.exposure : 1,
      useScan: old ? old.useScan && hasScan : hasScan,
      hideProps: old ? old.hideProps : true,
      source: old ? old.source : 'photo',
      videoTime: old ? old.videoTime : 0,
      name: old ? old.name : '',
    };
    let fit = null;
    const max = Math.min(8192, qualityPreset(app.project.settings.quality).panoMaxTexture || 4096);

    const canvas = h('canvas', { class: 'photo-canvas' });
    const status = h('div', { class: 'small photo-status' });
    const empty = h('div', { class: 'photo-empty muted' }, tr('Alege o poză 360° (echirectangulară, 2:1) făcută din mijlocul sălii, cu camera la înălțimea ochilor – sau un video 360° și alege cadrul.'));
    const photoInput = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', class: 'hidden' });
    const videoInput = h('input', { type: 'file', accept: 'video/*,.mp4,.mov,.webm,.insv', class: 'hidden' });
    const videoBox = h('div', { class: 'hidden pano-video' });
    let drag = -1;

    const solve = () => {
      fit = st.corners.length === 4 ? fitRoomFromCorners(st.corners, st.camHeight, st) : null;
      const img = st.canvas || st.image;
      if (!img) status.textContent = '';
      else if (st.corners.length < 4) status.textContent = tr('Click pe colțul {c} al podelei ({n}/4). A = stânga-spate (spre DJ), B = dreapta-spate, C = dreapta-față, D = stânga-față.', { c: LABELS[st.corners.length], n: st.corners.length });
      else if (!fit.ok) status.textContent = REASONS[fit.reason]();
      else {
        status.textContent = tr('Sala: {w} × {d} m · camera la {dist} m de centru · colțurile se potrivesc la {err}°. Liniile verzi trebuie să stea pe muchiile podelei și pe colțurile pereților.', {
          w: fit.width.toFixed(1), d: fit.depth.toFixed(1), dist: Math.hypot(fit.capture.x, fit.capture.z).toFixed(1), err: fit.error.toFixed(1),
        }) + ' ' + tr('Înălțimea: click pe muchia tavanului, deasupra unui colț.');
      }
      status.classList.toggle('bad', !!(fit && !fit.ok));
    };

    const draw = () => {
      const img = st.canvas || st.image;
      empty.classList.toggle('hidden', !!img);
      canvas.classList.toggle('hidden', !img);
      if (!img) return;
      const cw = Math.min(880, window.innerWidth - 100);
      const ch = Math.round(cw / 2);
      if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
      const g = canvas.getContext('2d');
      g.drawImage(img, 0, 0, cw, ch);
      const toPx = (uv) => ({ x: uv.u * cw, y: (1 - uv.v) * ch });
      // The fitted room drawn back onto the image: floor outline and the four wall corners.
      if (fit && fit.ok) {
        const o = { yaw: fit.yaw, pitch: st.pitch, roll: st.roll };
        const cam = { x: fit.capture.x, y: st.camHeight, z: fit.capture.z };
        const pts = [[-fit.width / 2, -fit.depth / 2], [fit.width / 2, -fit.depth / 2], [fit.width / 2, fit.depth / 2], [-fit.width / 2, fit.depth / 2]];
        const seg = (a, b, n = 48) => {
          g.beginPath();
          let prev = null;
          for (let i = 0; i <= n; i++) {
            const k = i / n;
            const p = toPx(dirToUv([a[0] + (b[0] - a[0]) * k - cam.x, a[1] + (b[1] - a[1]) * k - cam.y, a[2] + (b[2] - a[2]) * k - cam.z], o));
            if (prev && Math.abs(p.x - prev.x) > cw / 2) g.moveTo(p.x, p.y); else if (prev) g.lineTo(p.x, p.y); else g.moveTo(p.x, p.y);
            prev = p;
          }
          g.stroke();
        };
        g.lineWidth = 1.5;
        g.strokeStyle = 'rgba(80, 255, 140, 0.85)';
        for (let i = 0; i < 4; i++) { const a = pts[i]; const b = pts[(i + 1) % 4]; seg([a[0], 0, a[1]], [b[0], 0, b[1]]); }
        g.strokeStyle = 'rgba(80, 200, 255, 0.85)';
        for (const [x, z] of pts) seg([x, 0, z], [x, st.height, z], 12);
        for (let i = 0; i < 4; i++) { const a = pts[i]; const b = pts[(i + 1) % 4]; seg([a[0], st.height, a[1]], [b[0], st.height, b[1]]); }
      }
      st.corners.forEach((c, i) => {
        const p = toPx(c);
        g.fillStyle = COLORS[i]; g.strokeStyle = '#000'; g.lineWidth = 2;
        g.beginPath(); g.arc(p.x, p.y, 9, 0, Math.PI * 2); g.fill(); g.stroke();
        g.fillStyle = '#000'; g.font = 'bold 12px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(LABELS[i], p.x, p.y + 0.5);
      });
    };
    const redraw = () => { solve(); draw(); };

    const toUv = (e) => {
      const r = canvas.getBoundingClientRect();
      return { u: Math.max(0, Math.min(0.9999, (e.clientX - r.left) / r.width)), v: Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height)) };
    };
    canvas.addEventListener('pointerdown', (e) => {
      if (!(st.canvas || st.image)) return;
      const p = toUv(e);
      const r = canvas.getBoundingClientRect();
      const near = (q) => Math.hypot((q.u - p.u) * r.width, (q.v - p.v) * r.height) < 14;
      drag = st.corners.findIndex(near);
      if (drag < 0 && st.corners.length === 4 && fit && fit.ok) { heightFrom(p); return; }
      if (drag < 0 && st.corners.length < 4) { st.corners.push(p); drag = st.corners.length - 1; }
      if (drag >= 0) canvas.setPointerCapture(e.pointerId);
      redraw();
    });
    canvas.addEventListener('pointermove', (e) => { if (drag >= 0) { st.corners[drag] = toUv(e); redraw(); } });
    const endDrag = () => { drag = -1; };
    /** A click on the top of a wall, above one of the corners: the room height (the ray meets that corner's vertical edge). */
    let heightInput = null;
    const heightFrom = (p) => {
      const d = uvToDir(p.u, p.v, { yaw: fit.yaw, pitch: st.pitch, roll: st.roll });
      const flat = Math.hypot(d[0], d[2]);
      if (d[1] <= 0.02 || flat < 1e-3) return;
      const ang = Math.atan2(d[2], d[0]);
      let best = null;
      for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const dx = (x * fit.width) / 2 - fit.capture.x;
        const dz = (z * fit.depth) / 2 - fit.capture.z;
        const off = Math.abs(Math.atan2(Math.sin(Math.atan2(dz, dx) - ang), Math.cos(Math.atan2(dz, dx) - ang)));
        if (!best || off < best.off) best = { off, dist: Math.hypot(dx, dz) };
      }
      const hgt = st.camHeight + (d[1] * best.dist) / flat;
      st.height = Math.min(40, Math.max(2, Math.round(hgt * 20) / 20));
      if (heightInput) heightInput.value = st.height;
      redraw();
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    const useImage = (c, source, name) => {
      Object.assign(st, { canvas: c, imageWidth: c.width, imageHeight: c.height, corners: [], source, name });
      redraw();
    };
    photoInput.addEventListener('change', async () => {
      const file = photoInput.files[0];
      if (!file) return;
      const url = URL.createObjectURL(file);
      try {
        const img = await loadImage(url);
        useImage(panoCanvas(img, img.naturalWidth, img.naturalHeight, max), 'photo', file.name);
        videoBox.classList.add('hidden');
      } catch (err) {
        toast(err.message, 'error', 7000);
      } finally {
        URL.revokeObjectURL(url);
      }
    });
    videoInput.addEventListener('change', () => {
      const file = videoInput.files[0];
      if (!file) return;
      if (/\.insv$/i.test(file.name)) { toast(tr('Fișierele .insv se exportă întâi din Insta360 Studio ca video 360° (MP4, echirectangular).'), 'error', 8000); return; }
      const url = URL.createObjectURL(file);
      const video = h('video', { src: url, muted: true, playsinline: true, preload: 'auto', class: 'pano-video-el' });
      const time = h('input', { type: 'range', min: 0, max: 1, step: 0.04, value: 0 });
      const label = h('span', { class: 'muted small' }, '0:00');
      const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
      video.addEventListener('loadedmetadata', () => { time.max = video.duration || 1; video.currentTime = Math.min(1, (video.duration || 0) / 2); });
      video.addEventListener('seeked', () => { label.textContent = fmt(video.currentTime); time.value = video.currentTime; });
      video.addEventListener('error', () => toast(tr('Video-ul nu poate fi citit aici. Exportă-l ca MP4 (H.264) echirectangular.'), 'error', 8000));
      time.addEventListener('input', () => { video.currentTime = Number(time.value); });
      const take = h('button', {
        class: 'primary',
        onclick: () => {
          try {
            useImage(panoCanvas(video, video.videoWidth, video.videoHeight, max), 'video', file.name);
            st.videoTime = Math.round(video.currentTime * 10) / 10;
          } catch (err) { toast(err.message, 'error', 7000); }
        },
      }, tr('Folosește cadrul'));
      videoBox.innerHTML = '';
      videoBox.append(video, h('div', { class: 'row' }, time, label, take));
      videoBox.classList.remove('hidden');
    });

    const content = h('div', { class: 'form photo-match pano-match' },
      h('div', { class: 'row' },
        h('button', { class: 'primary', onclick: () => photoInput.click() }, tr('📂 Poză 360°')),
        h('button', { onclick: () => videoInput.click() }, tr('🎬 Video 360°')),
        h('button', { onclick: () => { st.corners = []; redraw(); } }, tr('Resetează punctele')),
        photoInput, videoInput),
      videoBox,
      h('div', { class: 'photo-stage' }, empty, canvas),
      status,
      h('div', { class: 'grid3' },
        field(tr('Înălțimea camerei (m)'), numberInput(st.camHeight, (v) => { st.camHeight = v; redraw(); }, { min: 0.3, max: 5, step: 0.05 })),
        field(tr('Înălțimea sălii (m)'), (heightInput = numberInput(st.height, (v) => { st.height = v; redraw(); }, { min: 2, max: 40, step: 0.1 }))),
        field(tr('Expunere'), numberInput(st.exposure, (v) => { st.exposure = v; }, { min: 0.3, max: 2, step: 0.05 }))),
      h('div', { class: 'grid2' },
        field(tr('Nivelare față / spate (°)'), numberInput(st.pitch, (v) => { st.pitch = v; redraw(); }, { min: -20, max: 20, step: 0.5 })),
        field(tr('Nivelare stânga / dreapta (°)'), numberInput(st.roll, (v) => { st.roll = v; redraw(); }, { min: -20, max: 20, step: 0.5 }))),
      hasScan ? h('label', { class: 'inline' }, h('input', { type: 'checkbox', checked: st.useScan, onchange: (e) => { st.useScan = e.target.checked; } }), tr('Pune panorama peste sala scanată (mai realist: mesele și coloanele au volum)')) : null,
      h('label', { class: 'inline' }, h('input', { type: 'checkbox', checked: st.hideProps, onchange: (e) => { st.hideProps = e.target.checked; } }), tr('Ascunde mesele și invitații 3D (cei reali sunt în poză)')),
      h('p', { class: 'muted small' }, tr('Panorama rămâne doar pe acest calculator; exportul .json al proiectului nu o include.')),
    );
    const buttons = [{ label: tr('Anulează'), value: null }];
    if (old) buttons.push({ label: tr('🗑 Șterge panorama'), danger: true, value: 'delete' });
    buttons.push({
      label: tr('Aplică'), primary: true, value: 'apply',
      onClick: () => {
        solve();
        if (!(st.canvas || st.image) || st.corners.length !== 4) { toast(tr('Alege panorama și pune toate cele 4 colțuri.'), 'error'); return false; }
        if (!fit || !fit.ok) { toast(REASONS[fit ? fit.reason : 'corners'](), 'error', 6000); return false; }
        return true;
      },
    });
    setTimeout(redraw, 0);
    const res = await openModal(tr('🌐 Panoramă 360°'), content, buttons, { width: 'min(960px, calc(100vw - 40px))' });
    videoBox.querySelector('video')?.removeAttribute('src');
    if (res === 'delete') {
      app.checkpoint();
      app.project.panorama = null;
      await this.sync();
      app.saveSoon();
      return;
    }
    if (res !== 'apply') return;
    let asset = old ? old.asset : null;
    if (st.canvas) {
      try {
        const blob = await new Promise((resolve) => st.canvas.toBlob(resolve, 'image/jpeg', 0.9));
        const r = await fetch('/api/models?ext=jpg', { method: 'POST', body: blob });
        const data = await r.json();
        if (!r.ok) throw new Error(data.error || tr('upload eșuat'));
        asset = data.file;
      } catch (err) {
        toast(err.message, 'error', 7000);
        return;
      }
    }
    app.checkpoint();
    app.project.panorama = normalizePanorama({
      asset, imageWidth: st.imageWidth, imageHeight: st.imageHeight, corners: st.corners,
      yaw: fit.yaw, pitch: st.pitch, roll: st.roll, camHeight: st.camHeight,
      room: { width: fit.width, depth: fit.depth, height: st.height }, capture: fit.capture,
      exposure: st.exposure, useScan: st.useScan, hideProps: st.hideProps, source: st.source, videoTime: st.videoTime, name: st.name,
    });
    this.active = true;
    await this.sync();
    app.saveSoon();
    toast(tr('Gata: ești în locul camerei 360°. Trage ca să te rotești; apasă 🌐 ca să revii la vederea normală.'), 'info', 7000);
  }
}
