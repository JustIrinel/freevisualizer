// "📷 Potrivește cu o poză": load a photo of the real venue, click 4 floor corners, and the
// 3D scene is seen from the photo's camera with the photo behind it (photo view).
import { h, toast, openModal, numberInput, field } from './dom.js';
import { tr } from './i18n.js';
import { solvePhotoCamera, rectWorldCorners, projectPoint } from './photo-match.js';

const MAX_SIZE = 1600; // stored photo: longest side in px
const LABELS = ['A', 'B', 'C', 'D'];
const COLORS = ['#ff5a6a', '#ffc94a', '#4ade80', '#5ab4ff'];

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(tr('Imaginea nu poate fi citită')));
    img.src = src;
  });
}

/** Photo file → JPEG data URL with the longest side ≤ MAX_SIZE. */
async function downscale(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const k = Math.min(1, MAX_SIZE / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return { image: c.toDataURL('image/jpeg', 0.85), imageWidth: c.width, imageHeight: c.height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

const REASONS = {
  points: () => tr('Punctele nu formează un patrulater valid – verifică cele 4 colțuri.'),
  focal: () => tr('Nu pot calcula perspectiva: poza e făcută prea „din față” sau colțurile nu sunt ale unui dreptunghi.'),
  order: () => tr('Colțurile par în ordine inversă – A și C rămân, schimbă B cu D.'),
};

export class PhotoViewController {
  constructor(app) {
    this.app = app;
    this.active = false;
    this.image = null;      // loaded <img> of the current photo match
    this._imageSrc = null;
    this.bar = null;
  }

  get match() {
    return this.app.project && this.app.project.photoMatch;
  }

  bind() {
    const app = this.app;
    app.actions['photo-match'] = () => this.openDialog();
    app.actions['photo-view'] = () => (this.match ? this.toggle() : this.openDialog());
    app.vis.onPhotoView = (on) => { if (!on && this.active) { this.active = false; this._updateUi(); } };
    this._updateUi();
  }

  /** After a project load / undo: keep the photo in step with project.photoMatch. */
  async sync() {
    const m = this.match;
    if (!m) {
      if (this.active) this.exit();
      this.image = null;
      this._imageSrc = null;
      this.app.vis.setPhotoBackground(null);
      this._updateUi();
      return;
    }
    if (m.image !== this._imageSrc) {
      this._imageSrc = m.image;
      try { this.image = await loadImage(m.image); } catch (_) { this.image = null; }
      if (this._imageSrc !== m.image) return; // a newer sync took over
      this.app.vis.setPhotoBackground(this.image);
    }
    if (this.active) this.enter();
    this._updateUi();
  }

  enter() {
    const m = this.match;
    if (!m) return false;
    const pose = solvePhotoCamera(m);
    if (!pose.ok) { toast(REASONS[pose.reason](), 'error', 6000); return false; }
    this.app.vis.setPhotoCamera(pose);
    this.app.vis.setRoomHidden(m.hideRoom);
    this.active = true;
    this._updateUi();
    return true;
  }

  exit() {
    this.active = false;
    this.app.vis.clearPhotoCamera();
    this._updateUi();
  }

  toggle() {
    if (this.active) this.exit(); else this.enter();
  }

  setHideRoom(on) {
    const m = this.match;
    if (!m) return;
    m.hideRoom = on;
    if (this.active) this.app.vis.setRoomHidden(on);
    this.app.saveSoon();
    this._updateUi();
  }

  _updateUi() {
    const btn = document.getElementById('photoViewBtn');
    if (btn) {
      btn.classList.toggle('active', this.active);
      btn.title = this.match ? tr('Vedere din poză: scena 3D peste poza sălii reale') : tr('📷 Potrivește cu o poză');
    }
    if (!this.bar) {
      const vp = document.getElementById('viewport');
      if (!vp) return;
      this.hideBtn = h('button', { onclick: () => this.setHideRoom(!(this.match && this.match.hideRoom)), title: tr('Ascunde podeaua și pereții 3D ca să se vadă sala reală din poză') }, tr('Ascunde sala virtuală'));
      this.bar = h('div', { class: 'photo-bar hidden' },
        h('span', { class: 'muted small' }, tr('📷 Vedere din poză')),
        this.hideBtn,
        h('button', { onclick: () => this.openDialog(), title: tr('Mută colțurile sau schimbă dimensiunile') }, tr('✎ Ajustează')),
        h('button', { onclick: () => this.exit() }, tr('✕ Vedere normală')));
      vp.appendChild(this.bar);
    }
    this.bar.classList.toggle('hidden', !this.active);
    this.hideBtn.classList.toggle('active', !!(this.match && this.match.hideRoom));
  }

  // ------------------------------------------------------------------ dialog
  async openDialog() {
    const app = this.app;
    const old = this.match;
    const st = {
      image: old ? old.image : null,
      imageWidth: old ? old.imageWidth : 0,
      imageHeight: old ? old.imageHeight : 0,
      points: old ? old.points.map((p) => ({ ...p })) : [],
      width: old ? old.width : 8,
      depth: old ? old.depth : 6,
      x: old ? old.x : 0,
      z: old ? old.z : 0,
      rotation: old ? old.rotation : 0,
      hideRoom: old ? old.hideRoom : true,
    };
    let img = old && this.image ? this.image : null;
    let pose = null;

    const canvas = h('canvas', { class: 'photo-canvas' });
    const status = h('div', { class: 'small photo-status' });
    const empty = h('div', { class: 'photo-empty muted' }, tr('Alege o poză a sălii (de preferat cu tot ringul de dans sau toată podeaua în cadru).'));
    const fileInput = h('input', { type: 'file', accept: 'image/*', class: 'hidden' });
    const view = { scale: 1 };
    let drag = -1;

    const solve = () => {
      pose = st.image && st.points.length === 4 ? solvePhotoCamera(st) : null;
      if (!st.image) status.textContent = '';
      else if (st.points.length < 4) status.textContent = tr('Click pe colțul {c} ({n}/4).', { c: LABELS[st.points.length], n: st.points.length });
      else if (!pose.ok) status.textContent = REASONS[pose.reason]();
      else {
        status.textContent = tr('Cameră: la {h} m înălțime, {d} m de centrul sălii, obiectiv {fov}° vertical · abatere {err} px. Grila verde trebuie să stea pe podea.', {
          h: pose.position.y.toFixed(2), d: Math.hypot(pose.position.x, pose.position.z).toFixed(1), fov: pose.fovY.toFixed(1), err: pose.error.toFixed(1),
        });
      }
      status.classList.toggle('bad', !!(pose && !pose.ok));
    };

    const draw = () => {
      empty.classList.toggle('hidden', !!img);
      canvas.classList.toggle('hidden', !img);
      if (!img) return;
      const maxW = Math.min(860, window.innerWidth - 120);
      const maxH = Math.max(240, window.innerHeight - 420);
      view.scale = Math.min(maxW / st.imageWidth, maxH / st.imageHeight);
      const cw = Math.round(st.imageWidth * view.scale);
      const ch = Math.round(st.imageHeight * view.scale);
      if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
      const g = canvas.getContext('2d');
      g.drawImage(img, 0, 0, cw, ch);
      const s = view.scale;
      // Floor grid of the solved camera (1 m lines inside the rectangle) to check the match.
      if (pose && pose.ok) {
        g.strokeStyle = 'rgba(80, 255, 140, 0.75)';
        g.lineWidth = 1;
        const corners = rectWorldCorners(st);
        const lerp = (a, b, k) => ({ x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k });
        const line = (p, q) => {
          const a = projectPoint(pose, { x: p.x, y: 0, z: p.z });
          const b = projectPoint(pose, { x: q.x, y: 0, z: q.z });
          if (!a || !b) return;
          g.beginPath(); g.moveTo(a.x * s, a.y * s); g.lineTo(b.x * s, b.y * s); g.stroke();
        };
        const nw = Math.max(1, Math.round(st.width)); const nd = Math.max(1, Math.round(st.depth));
        for (let i = 0; i <= nw; i++) line(lerp(corners[0], corners[1], i / nw), lerp(corners[3], corners[2], i / nw));
        for (let i = 0; i <= nd; i++) line(lerp(corners[0], corners[3], i / nd), lerp(corners[1], corners[2], i / nd));
        // A 2 m post at each corner shows whether verticals match too.
        g.strokeStyle = 'rgba(80, 200, 255, 0.85)';
        g.lineWidth = 2;
        for (const c of corners) {
          const a = projectPoint(pose, { x: c.x, y: 0, z: c.z });
          const b = projectPoint(pose, { x: c.x, y: 2, z: c.z });
          if (a && b) { g.beginPath(); g.moveTo(a.x * s, a.y * s); g.lineTo(b.x * s, b.y * s); g.stroke(); }
        }
      }
      // Outline A-B-C-D and the markers.
      if (st.points.length > 1) {
        g.strokeStyle = 'rgba(255,255,255,0.9)';
        g.lineWidth = 1.5;
        g.setLineDash([6, 4]);
        g.beginPath();
        st.points.forEach((p, i) => (i ? g.lineTo(p.x * s, p.y * s) : g.moveTo(p.x * s, p.y * s)));
        if (st.points.length === 4) g.closePath();
        g.stroke();
        g.setLineDash([]);
      }
      st.points.forEach((p, i) => {
        g.fillStyle = COLORS[i];
        g.strokeStyle = '#000';
        g.lineWidth = 2;
        g.beginPath(); g.arc(p.x * s, p.y * s, 9, 0, Math.PI * 2); g.fill(); g.stroke();
        g.fillStyle = '#000';
        g.font = 'bold 12px system-ui, sans-serif';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(LABELS[i], p.x * s, p.y * s + 0.5);
      });
    };
    const redraw = () => { solve(); draw(); };

    const toImage = (e) => {
      const r = canvas.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(st.imageWidth, ((e.clientX - r.left) / r.width) * st.imageWidth)),
        y: Math.max(0, Math.min(st.imageHeight, ((e.clientY - r.top) / r.height) * st.imageHeight)),
      };
    };
    canvas.addEventListener('pointerdown', (e) => {
      if (!img) return;
      const p = toImage(e);
      const hitR = 14 / view.scale;
      drag = st.points.findIndex((q) => Math.hypot(q.x - p.x, q.y - p.y) < hitR);
      if (drag < 0 && st.points.length < 4) { st.points.push(p); drag = st.points.length - 1; }
      if (drag >= 0) canvas.setPointerCapture(e.pointerId);
      redraw();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (drag < 0) {
        const p = img ? toImage(e) : null;
        canvas.style.cursor = p && st.points.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 14 / view.scale) ? 'grab' : 'crosshair';
        return;
      }
      st.points[drag] = toImage(e);
      redraw();
    });
    const endDrag = () => { drag = -1; };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    fileInput.addEventListener('change', async () => {
      const file = fileInput.files[0];
      if (!file) return;
      try {
        const d = await downscale(file);
        Object.assign(st, d, { points: [] });
        img = await loadImage(d.image);
        redraw();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    // Placement inputs (re-created when "use the dance floor" fills them).
    const inputs = h('div', { class: 'grid2' });
    const renderInputs = () => {
      inputs.innerHTML = '';
      const num = (key, label, opts) => field(label, numberInput(st[key], (v) => { st[key] = v; redraw(); }, opts));
      inputs.append(
        num('width', tr('Lățime dreptunghi (m) – A→B'), { min: 0.5, max: 200, step: 0.1 }),
        num('depth', tr('Adâncime dreptunghi (m) – B→C'), { min: 0.5, max: 200, step: 0.1 }),
        num('x', tr('Centru X în scenă (m)'), { min: -200, max: 200, step: 0.1 }),
        num('z', tr('Centru Z în scenă (m)'), { min: -200, max: 200, step: 0.1 }),
        num('rotation', tr('Rotire (°)'), { min: -180, max: 180, step: 1 }),
      );
    };
    renderInputs();
    const floor = app.project.props.find((p) => p.type === 'dancefloor');
    const useFloor = floor ? h('button', {
      onclick: () => {
        Object.assign(st, { width: floor.params.width || 8, depth: floor.params.depth || 6, x: floor.position.x, z: floor.position.z, rotation: floor.rotation.y || 0 });
        renderInputs();
        redraw();
      },
    }, tr('Folosește ringul de dans din scenă')) : null;
    const room = app.project.room;
    const useRoom = h('button', {
      onclick: () => { Object.assign(st, { width: room.width, depth: room.depth, x: 0, z: 0, rotation: 0 }); renderInputs(); redraw(); },
    }, tr('Folosește toată sala ({w} × {d} m)', { w: room.width, d: room.depth }));

    const content = h('div', { class: 'form photo-match' },
      h('div', { class: 'row' },
        h('button', { class: 'primary', onclick: () => fileInput.click() }, tr('📂 Alege poza')),
        h('button', { onclick: () => { st.points = []; redraw(); } }, tr('Resetează punctele')),
        fileInput),
      h('div', { class: 'muted small' }, tr('Click pe cele 4 colțuri ale unui dreptunghi de pe podea (ringul de dans, mocheta, toată sala), în ordine: A = stânga-spate (spre DJ), B = dreapta-spate, C = dreapta-față, D = stânga-față. Trage de puncte ca să le ajustezi.')),
      h('div', { class: 'photo-stage' }, empty, canvas),
      status,
      h('div', { class: 'row' }, useFloor, useRoom),
      inputs,
      h('label', { class: 'inline' }, h('input', { type: 'checkbox', checked: st.hideRoom, onchange: (e) => { st.hideRoom = e.target.checked; } }), tr('Ascunde sala virtuală (se vede poza în loc de podea și pereți)')),
    );
    const buttons = [{ label: tr('Anulează'), value: null }];
    if (old) buttons.push({ label: tr('🗑 Șterge potrivirea'), danger: true, value: 'delete' });
    buttons.push({
      label: tr('Aplică'), primary: true, value: 'apply',
      onClick: () => {
        solve();
        if (!st.image || st.points.length !== 4) { toast(tr('Alege poza și pune toate cele 4 colțuri.'), 'error'); return false; }
        if (!pose || !pose.ok) { toast(pose ? REASONS[pose.reason]() : tr('Alege poza și pune toate cele 4 colțuri.'), 'error', 6000); return false; }
        return true;
      },
    });
    setTimeout(redraw, 0);
    const res = await openModal(tr('📷 Potrivește cu o poză'), content, buttons, { width: 'min(940px, calc(100vw - 40px))' });
    if (res === 'delete') {
      app.checkpoint();
      app.project.photoMatch = null;
      await this.sync();
      app.saveSoon();
      return;
    }
    if (res !== 'apply') return;
    app.checkpoint();
    app.project.photoMatch = {
      image: st.image, imageWidth: st.imageWidth, imageHeight: st.imageHeight, points: st.points.map((p) => ({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 })),
      width: st.width, depth: st.depth, x: st.x, z: st.z, rotation: st.rotation, hideRoom: st.hideRoom,
    };
    this.active = true;
    await this.sync();
    app.saveSoon();
    toast(tr('Gata: vezi scena din locul de unde s-a făcut poza. Apasă 📷 ca să revii la vederea normală.'), 'info', 6000);
  }
}
