// "🚶 Plimbare": see the hall as a guest does, from the dance floor or any table, and walk through it.
// W A S D / arrows walk, the mouse looks round (click to capture it; Esc gives it back), Shift runs,
// the wheel zooms. On a touch screen: drag to look, the pad at the bottom left walks.
// The collisions (tables with their chairs, head table, DJ booth, walls) are in walk.js.
import { h } from './dom.js';
import { tr } from './i18n.js';
import { walkObstacles, walkSpots, moveWalker, resolvePosition, EYE_HEIGHT, WALK_SPEED, RUN_SPEED } from './walk.js';

const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'KeyQ', 'KeyE', 'Escape']);
const SPOT_LABELS = {
  dancefloor: () => tr('Ringul de dans'),
  headtable: () => tr('În fața mirilor'),
  table: () => tr('La o masă'),
  entrance: () => tr('La intrare'),
};

export class WalkViewController {
  constructor(app) {
    this.app = app;
    this.active = false;
    this.pos = { x: 0, z: 0 };
    this.yaw = 0;
    this.pitch = -0.05;
    this.keys = new Set();
    this.pad = { x: 0, y: 0 };
    this.bar = null;
    this.walked = 0;
    this._obstacles = null;
    this._drag = null;
  }

  bind() {
    const app = this.app;
    app.actions['walk-view'] = () => this.toggle();
    app.vis.onWalkView = (on) => { if (!on && this.active) this._left(); };
    const el = app.vis.renderer.domElement;
    el.addEventListener('pointerdown', (e) => this._down(e));
    el.addEventListener('pointermove', (e) => this._move(e));
    el.addEventListener('pointerup', (e) => this._up(e));
    el.addEventListener('pointercancel', (e) => this._up(e));
    document.addEventListener('mousemove', (e) => this._locked(e));
    window.addEventListener('keydown', (e) => this._key(e, true), true);
    window.addEventListener('keyup', (e) => this._key(e, false), true);
    window.addEventListener('blur', () => this.keys.clear());
    this._updateUi();
  }

  /** Is this key the walk's (main.js leaves it alone while walking)? */
  ownsKey(e) {
    return this.active && MOVE_KEYS.has(e.code);
  }

  spots() {
    const p = this.app.project;
    return walkSpots(p.props, p.room);
  }

  /** Start walking (from a named spot: dancefloor / headtable / table / entrance, or the first). */
  enter(spotId) {
    const app = this.app;
    if (app.photoView && app.photoView.active) app.photoView.exit();
    if (app.panoView && app.panoView.active) app.panoView.exit();
    const spots = this.spots();
    const spot = spots.find((s) => s.id === spotId) || spots[0];
    this._obstacles = walkObstacles(app.project.props, app.project.room);
    this.pos = { x: spot.x, z: spot.z };
    this.yaw = spot.yaw;
    this.pitch = -0.05;
    this.walked = 0;
    app.vis.setWalkCamera();
    this.active = true;
    this._apply(0);
    this._updateUi();
    return spot;
  }

  exit() {
    if (!this.active) return;
    this.active = false;
    if (document.pointerLockElement) document.exitPointerLock();
    this.app.vis.clearWalkCamera();
    this._left();
  }

  _left() {
    this.active = false;
    this.keys.clear();
    this.pad = { x: 0, y: 0 };
    if (document.pointerLockElement) document.exitPointerLock();
    this._updateUi();
  }

  toggle() {
    if (this.active) this.exit(); else this.enter();
  }

  /** Called by main.js every frame. */
  update(dt) {
    if (!this.active) return;
    // The project may have changed (undo, a table moved): obstacles follow.
    this._since = (this._since || 0) + dt;
    if (this._since > 0.5) { this._since = 0; this.refresh(); }
    const k = this.keys;
    let fwd = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0) + this.pad.y;
    let side = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0) + this.pad.x;
    const turn = (k.has('ArrowRight') || k.has('KeyE') ? 1 : 0) - (k.has('ArrowLeft') || k.has('KeyQ') ? 1 : 0);
    this.yaw -= turn * 1.6 * dt;
    const len = Math.hypot(fwd, side);
    if (len > 1) { fwd /= len; side /= len; }
    if (fwd || side) {
      const speed = (k.has('ShiftLeft') || k.has('ShiftRight') ? RUN_SPEED : WALK_SPEED) * dt;
      const s = Math.sin(this.yaw); const c = Math.cos(this.yaw);
      // Forward = (-sin yaw, -cos yaw); right = (cos yaw, -sin yaw).
      const dx = (-s * fwd + c * side) * speed;
      const dz = (-c * fwd - s * side) * speed;
      const next = moveWalker(this.pos, dx, dz, this._obstacles);
      this.walked += Math.hypot(next.x - this.pos.x, next.z - this.pos.z);
      this.pos = next;
    }
    this._apply(dt);
  }

  _apply() {
    // A light step bob while walking.
    const bob = Math.sin(this.walked * Math.PI * 1.6) * 0.018;
    this.app.vis.setWalkPose(this.pos.x, EYE_HEIGHT + bob, this.pos.z, this.yaw, this.pitch);
  }

  /** Recompute what is in the way (props moved while walking). */
  refresh() {
    if (!this.active) return;
    this._obstacles = walkObstacles(this.app.project.props, this.app.project.room);
    this.pos = resolvePosition(this.pos, this._obstacles);
  }

  goTo(spotId) {
    const spot = this.spots().find((s) => s.id === spotId);
    if (!spot) return null;
    this.pos = { x: spot.x, z: spot.z };
    this.yaw = spot.yaw;
    this.pitch = -0.05;
    this._apply();
    return spot;
  }

  // ------------------------------------------------------------------ input
  _look(dx, dy, k = 0.0032) {
    this.yaw -= dx * k;
    this.pitch = Math.max(-1.2, Math.min(1.2, this.pitch - dy * k));
    this._apply();
  }

  _down(e) {
    if (!this.active) return;
    // A mouse click captures the pointer (look round without holding a button); touch / pen drag.
    if (e.pointerType === 'mouse' && e.button === 0 && !document.pointerLockElement) {
      try { const r = e.target.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch (_) { /* not allowed: drag instead */ }
    }
    this._drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
  }

  _move(e) {
    if (!this.active || !this._drag || this._drag.id !== e.pointerId || document.pointerLockElement) return;
    this._look(e.clientX - this._drag.x, e.clientY - this._drag.y, e.pointerType === 'mouse' ? 0.0032 : 0.005);
    this._drag.x = e.clientX; this._drag.y = e.clientY;
  }

  _up(e) {
    if (this._drag && this._drag.id === e.pointerId) this._drag = null;
  }

  _locked(e) {
    if (!this.active || document.pointerLockElement !== this.app.vis.renderer.domElement) return;
    this._look(e.movementX || 0, e.movementY || 0, 0.0024);
  }

  _key(e, down) {
    if (!this.active) return;
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable) return;
    if (!MOVE_KEYS.has(e.code)) return;
    if (e.code === 'Escape') {
      if (down && !document.pointerLockElement) { this.exit(); e.preventDefault(); e.stopPropagation(); }
      return;
    }
    if (down) this.keys.add(e.code); else this.keys.delete(e.code);
    e.preventDefault();
    e.stopPropagation();
  }

  // ------------------------------------------------------------------ UI
  _updateUi() {
    const btn = document.getElementById('walkViewBtn');
    if (btn) btn.classList.toggle('active', this.active);
    const vp = document.getElementById('viewport');
    if (!vp) return;
    if (!this.bar) {
      this.spotSelect = h('select', { title: tr('Mergi direct în alt loc din sală') });
      this.spotSelect.addEventListener('change', () => { this.goTo(this.spotSelect.value); this.spotSelect.blur(); });
      this.bar = h('div', { class: 'photo-bar walk-bar hidden' },
        h('span', { class: 'muted small walk-help' }, tr('🚶 Plimbare · W A S D / săgeți = mergi · click + mouse = privești · Shift = mai repede · Esc = ieși')),
        this.spotSelect,
        h('button', { onclick: () => this.exit() }, tr('✕ Vedere normală')));
      vp.appendChild(this.bar);
      // Touch pad: drag inside to walk.
      this.padEl = h('div', { class: 'walk-pad hidden' }, h('div', { class: 'walk-knob' }));
      vp.appendChild(this.padEl);
      this._bindPad();
    }
    if (this.active) {
      const spots = this.spots();
      this.spotSelect.replaceChildren(h('option', { value: '', disabled: true, selected: true }, tr('Du-mă la…')),
        ...spots.map((s) => h('option', { value: s.id }, (SPOT_LABELS[s.id] || (() => s.id))())));
    }
    this.bar.classList.toggle('hidden', !this.active);
    const touch = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    this.padEl.classList.toggle('hidden', !this.active || !touch);
  }

  _bindPad() {
    const el = this.padEl; const knob = el.firstChild;
    let id = null;
    const set = (e) => {
      const r = el.getBoundingClientRect();
      const x = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
      const y = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1));
      this.pad = { x, y: -y };
      knob.style.transform = `translate(${x * 30}px, ${y * 30}px)`;
    };
    el.addEventListener('pointerdown', (e) => { id = e.pointerId; el.setPointerCapture(id); set(e); e.stopPropagation(); });
    el.addEventListener('pointermove', (e) => { if (e.pointerId === id) set(e); });
    const end = (e) => { if (e.pointerId !== id) return; id = null; this.pad = { x: 0, y: 0 }; knob.style.transform = ''; };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }
}
