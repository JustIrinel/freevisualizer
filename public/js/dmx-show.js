// DMX show recorder / player panel: record the live (or demo) DMX into a .fvshow file,
// play it back later (optionally with the song) and render it to a video clip.
import { h, toast, pickFile, safeFileName } from './dom.js';
import { tr } from './i18n.js';
import {
  ShowRecorder, ShowPlayer, parseShow, encodeShow, decodeShow, serializeShow, formatTime, SHOW_EXTENSION,
} from './dmx-recorder.js';
import { recordDialog } from './recorder.js';

function download(bytes, name, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type }));
  a.download = safeFileName(name, 'show');
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}

export class DmxShowController {
  constructor(app) {
    this.app = app;
    this.recorder = null;   // ShowRecorder while recording
    this.player = null;     // ShowPlayer of the loaded / last recorded show
    this.show = null;       // that show (parsed)
    this.showName = '';
    this.unsaved = false;
    this.engaged = false;   // the show drives the DMX buffers (playing or paused on a frame)
    this.playing = false;
    this.loop = false;
    this.audio = null;
    this.audioFile = null;
    this.panel = null;
  }

  bind() {
    this.app.actions['dmx-show'] = () => this.togglePanel();
    this.app.dmx.onLiveFrame = (u, buf) => {
      const dmx = this.app.dmx;
      if (this.recorder && !dmx.useDemo && !dmx.playback) this.recorder.capture(u, buf, performance.now());
    };
  }

  // ------------------------------------------------------------------ render-loop hooks
  /** Before the DMX frame is merged: advance the show and hand its buffers to the DMX store. */
  update(dt) {
    const dmx = this.app.dmx;
    if (!this.player || !this.engaged) { dmx.playback = null; return; }
    if (this.playing && !this.app.offlineRender) {
      const dur = this.player.duration;
      const audio = this.audio;
      // The song is the master clock while it plays; otherwise the frame time.
      let t = audio && this.withAudio && !audio.paused && !audio.ended ? audio.currentTime * 1000 : this.player.time + dt * 1000;
      if (t >= dur) {
        if (this.loop && dur > 0) { t = 0; this._seekAudio(0); this.player.seek(0); } else { t = dur; this.pause(); }
      }
      this.player.advanceTo(t);
    }
    dmx.playback = this.player.state;
  }

  /** After the merge: in demo mode the recorder takes what the visualizer shows. */
  afterFrame() {
    const dmx = this.app.dmx;
    if (!this.recorder || !dmx.useDemo || dmx.playback) return;
    const now = performance.now();
    for (const [u, buf] of dmx.frame) this.recorder.capture(u, buf, now);
  }

  // ------------------------------------------------------------------ recording
  startRecording() {
    if (this.recorder) return;
    if (this.engaged) this.stopPlayback();
    this.recorder = new ShowRecorder();
    this._recStarted = performance.now();
    const dmx = this.app.dmx;
    if (!dmx.useDemo && !dmx.receiving) toast(tr('Înregistrez – aștept date DMX de la SoundSwitch (sau pornește ▶ Demo).'), 'info', 5000);
    else toast(tr('Înregistrez show-ul DMX…'));
    this.refresh();
  }

  stopRecording() {
    if (!this.recorder) return;
    const rec = this.recorder;
    this.recorder = null;
    if (!rec.frameCount) { toast(tr('Nu am primit niciun cadru DMX – nimic de salvat.'), 'error'); this.refresh(); return; }
    const raw = rec.finish(performance.now());
    this._load(parseShow(raw), `${this.app.project.name || 'show'} – ${new Date().toLocaleString().replace(/[/:]/g, '-')}`);
    this.unsaved = true;
    toast(tr('Show înregistrat: {t}, {n} cadre. Salvează-l cu 💾.', { t: formatTime(raw.duration), n: raw.frames.length }), 'info', 5000);
    this.refresh();
  }

  async save() {
    if (!this.show) { toast(tr('Nu există un show de salvat. Înregistrează sau deschide unul.'), 'error'); return; }
    const bytes = await encodeShow(serializeShow(this.show));
    download(bytes, `${this.showName.replace(/\.fvshow$/i, '')}${SHOW_EXTENSION}`, 'application/octet-stream');
    this.unsaved = false;
    toast(tr('Show salvat ({kb} KB).', { kb: Math.max(1, Math.round(bytes.length / 1024)) }));
    this.refresh();
  }

  // ------------------------------------------------------------------ playback
  async open() {
    if (this.recorder) this.stopRecording();
    const file = await pickFile(`${SHOW_EXTENSION},.json,application/gzip,application/json`);
    if (!file) return;
    try {
      const show = await decodeShow(await file.arrayBuffer());
      this._load(show, file.name);
      toast(tr('Show deschis: „{name}” ({t})', { name: file.name, t: formatTime(show.duration) }));
    } catch (err) {
      toast(tr('Nu pot deschide show-ul: {err}', { err: err.message }), 'error', 6000);
    }
    this.refresh();
  }

  _load(show, name) {
    this.stopPlayback();
    this.show = show;
    this.showName = name;
    this.unsaved = false;
    this.player = new ShowPlayer(show);
  }

  play({ withAudio = true } = {}) {
    if (!this.player) return;
    if (this.recorder) this.stopRecording();
    if (this.player.ended) this.player.seek(0);
    this.engaged = true;
    this.playing = true;
    this.withAudio = withAudio;
    if (this.audio && withAudio) {
      this.audio.currentTime = this.player.time / 1000;
      this.audio.play().catch(() => {});
    }
    this.refresh();
  }

  pause() {
    this.playing = false;
    if (this.audio) this.audio.pause();
    this.refresh();
  }

  togglePlay() {
    if (this.playing) this.pause(); else this.play();
  }

  /** Back to live input. */
  stopPlayback() {
    this.playing = false;
    this.engaged = false;
    if (this.audio) this.audio.pause();
    if (this.player) this.player.seek(0);
    this.app.dmx.playback = null;
    this.refresh();
  }

  seek(ms) {
    if (!this.player) return;
    this.engaged = true;
    this.player.seek(ms);
    this._seekAudio(this.player.time);
    this.app.dmx.playback = this.player.state;
  }

  /** Offline rendering: put the show exactly at `ms` (no clock, no audio). */
  renderAt(ms) {
    if (!this.player) return;
    this.engaged = true;
    this.player.advanceTo(ms);
    this.app.dmx.playback = this.player.state;
  }

  _seekAudio(ms) {
    if (this.audio && Number.isFinite(this.audio.duration)) this.audio.currentTime = Math.min(this.audio.duration, ms / 1000);
  }

  setAudio(file) {
    if (this.audio) { this.audio.pause(); URL.revokeObjectURL(this.audio.src); }
    this.audio = null;
    this.audioFile = file || null;
    if (file) {
      this.audio = new Audio(URL.createObjectURL(file));
      this.audio.preload = 'auto';
      if (this.playing) { this._seekAudio(this.player.time); this.audio.play().catch(() => {}); }
    }
    this.refresh();
  }

  // ------------------------------------------------------------------ panel
  togglePanel() {
    if (this.panel && !this.panel.classList.contains('hidden')) { this.panel.classList.add('hidden'); clearInterval(this._timer); return; }
    if (!this.panel) this._buildPanel();
    this.panel.classList.remove('hidden');
    this.refresh();
    clearInterval(this._timer);
    this._timer = setInterval(() => this.refresh(), 200);
  }

  _buildPanel() {
    const musicInput = h('input', { type: 'file', accept: 'audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac', class: 'hidden' });
    musicInput.addEventListener('change', () => this.setAudio(musicInput.files[0] || null));
    const el = {};
    el.rec = h('button', { class: 'rec', onclick: () => this.startRecording(), title: tr('Înregistrează tot ce vine pe DMX (SoundSwitch sau Demo)') }, tr('⏺ Înregistrează DMX'));
    el.stop = h('button', { onclick: () => (this.recorder ? this.stopRecording() : this.stopPlayback()), title: tr('Oprește înregistrarea / redarea (revine la DMX live)') }, tr('⏹ Stop'));
    el.save = h('button', { onclick: () => this.save() }, tr('💾 Salvează show-ul'));
    el.open = h('button', { onclick: () => this.open() }, tr('📂 Deschide show'));
    el.play = h('button', { class: 'primary', onclick: () => this.togglePlay() }, tr('▶ Redă'));
    el.loop = h('button', { onclick: () => { this.loop = !this.loop; this.refresh(); }, title: tr('Reia show-ul de la început când se termină') }, tr('🔁 Repetă'));
    el.music = h('button', { onclick: () => musicInput.click(), title: tr('Melodia show-ului: pornește sincron cu înregistrarea') }, tr('🎵 Muzică (opțional)'));
    el.musicClear = h('button', { class: 'icon', onclick: () => { musicInput.value = ''; this.setAudio(null); }, title: tr('Fără muzică') }, '✕');
    el.clip = h('button', { onclick: () => recordDialog(this.app, { fromShow: true }), title: tr('Clip video din show, randat cadru cu cadru (fluid și pe un laptop slab)') }, tr('● Clip din show'));
    el.scrub = h('input', { type: 'range', min: 0, max: 1, step: 10, value: 0, class: 'show-scrub' });
    el.scrub.addEventListener('pointerdown', () => { this._scrubbing = true; });
    el.scrub.addEventListener('pointerup', () => { this._scrubbing = false; });
    el.scrub.addEventListener('input', () => this.seek(Number(el.scrub.value)));
    el.time = h('span', { class: 'show-time' }, '00:00 / 00:00');
    el.info = h('div', { class: 'show-info muted small' });
    el.status = h('span', { class: 'show-status' });
    this.el = el;
    this.panel = h('section', { class: 'show-panel hidden', 'aria-label': tr('Show DMX') },
      h('header', {}, h('b', {}, tr('🎬 Show DMX')), el.status, h('span', { class: 'spacer' }),
        h('button', { class: 'icon', onclick: () => this.togglePanel(), title: tr('Închide') }, '✕')),
      h('div', { class: 'show-row' }, el.rec, el.stop, el.save, el.open),
      h('div', { class: 'show-row' }, el.play, el.loop, el.music, el.musicClear, el.clip, musicInput),
      h('div', { class: 'show-row' }, el.scrub, el.time),
      el.info);
    document.getElementById('viewport').appendChild(this.panel);
  }

  refresh() {
    const el = this.el;
    if (!el || this.panel.classList.contains('hidden')) return;
    const p = this.player;
    const rec = this.recorder;
    el.rec.disabled = !!rec;
    el.rec.classList.toggle('on', !!rec);
    el.stop.disabled = !rec && !this.engaged;
    el.save.disabled = !this.show || !!rec;
    el.play.disabled = !p || !!rec;
    el.play.textContent = this.playing ? tr('⏸ Pauză') : tr('▶ Redă');
    el.loop.classList.toggle('active', this.loop);
    el.music.textContent = this.audioFile ? `🎵 ${this.audioFile.name}` : tr('🎵 Muzică (opțional)');
    el.music.title = this.audioFile ? this.audioFile.name : tr('Melodia show-ului: pornește sincron cu înregistrarea');
    el.musicClear.classList.toggle('hidden', !this.audioFile);
    el.clip.disabled = !p || !!rec;
    el.scrub.disabled = !p || !!rec;
    if (rec) {
      const t = performance.now() - this._recStarted;
      el.time.textContent = `${formatTime(t)} / ${formatTime(t)}`;
      el.status.textContent = '● REC';
      el.status.className = 'show-status rec';
      el.info.textContent = tr('{n} cadre · universuri: {u}', { n: rec.frameCount, u: rec.universes.join(', ') || '–' });
      return;
    }
    if (p) {
      el.scrub.max = Math.max(1, p.duration);
      if (!this._scrubbing) el.scrub.value = p.time;
      el.time.textContent = `${formatTime(p.time)} / ${formatTime(p.duration)}`;
      el.status.textContent = this.playing ? tr('▶ redă') : this.engaged ? tr('⏸ pauză') : '';
      el.status.className = `show-status ${this.playing ? 'play' : ''}`;
      el.info.textContent = `${this.showName}${this.unsaved ? ` · ${tr('nesalvat')}` : ''} · ${tr('{n} cadre · universuri: {u}', { n: this.show.frames.length, u: this.show.universes.join(', ') })}`;
    } else {
      el.time.textContent = '00:00 / 00:00';
      el.status.textContent = '';
      el.info.textContent = tr('Înregistrează show-ul din SoundSwitch (sau Demo), salvează-l ca .fvshow și redă-l oricând, fără SoundSwitch.');
    }
  }
}

