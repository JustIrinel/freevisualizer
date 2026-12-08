// "🏠 Sala scanată": import a 3D scan of the real venue and line it up with the project.
// Every change shows at once in the 3D view; the whole dialog is one Ctrl+Z step.
import { h, openModal, toast } from './dom.js';
import { tr } from './i18n.js';
import { importScan } from './scan-import.js';
import { autoAlign, turnAlignment, turnsToBack, UP_AXES, UNITS } from './real-room.js';
import { scanPositions } from './real-room3d.js';

const ACCEPT = '.glb,.zip,.obj,.mtl,.jpg,.jpeg,.png';

function pickFiles() {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', multiple: true, accept: ACCEPT, style: 'display:none' });
    input.onchange = () => { resolve([...input.files]); input.remove(); };
    document.body.append(input);
    input.click();
  });
}

function slider(label, value, { min, max, step }, onInput, fmt = (v) => v) {
  const out = h('span', { class: 'muted small' }, fmt(value));
  const el = h('input', { type: 'range', min, max, step, value });
  el.addEventListener('input', () => { out.textContent = fmt(Number(el.value)); onInput(Number(el.value)); });
  return h('label', {}, h('span', {}, label, ' ', out), el);
}

export async function scanRoomDialog(app) {
  const room = app.project.room;
  app.beginBatch();
  const status = h('div', { class: 'muted small scan-status' });
  const body = h('div', { class: 'form scan-room' });
  let pickingWall = false;

  const scan = () => app.project.room.scan;
  const apply = (patch, source = 'scan') => app.setRoomScan(patch ? { ...scan(), ...patch } : scan(), source);
  const describe = () => {
    const s = scan();
    if (!s) return '';
    const st = app.vis.scanState;
    const size = `${s.bounds.width.toFixed(1)} × ${s.bounds.depth.toFixed(1)} × ${s.bounds.height.toFixed(1)} m`;
    const tris = s.triangles >= 1e6 ? tr('{n} mil. triunghiuri', { n: (s.triangles / 1e6).toFixed(2) }) : tr('{n} triunghiuri', { n: s.triangles.toLocaleString() });
    const state = !st || room.source !== 'scan' ? '' : st.status === 'loading' ? tr(' · se încarcă…') : st.status === 'error' ? tr(' · eroare: {err}', { err: st.error }) : '';
    return `„${s.name || tr('scanare')}” · ${tris} · ${size}${state}`;
  };
  const timer = setInterval(() => { if (scan() && !status.dataset.busy) status.textContent = describe(); }, 600);

  /** Re-run the automatic alignment keeping what the user fixed (up axis, unit). */
  const realign = (fixed) => {
    const src = app.vis.scanSource();
    if (!src) { toast(tr('Așteaptă să se încarce sala scanată.')); return; }
    const { positions, index } = scanPositions(src);
    const s = scan();
    const a = autoAlign(positions, index, { flip: s.flip, ...fixed });
    apply({ up: a.up, unit: a.unit, scale: a.scale, yaw: a.yaw, flip: a.flip, offset: a.offset, bounds: a.bounds });
    render();
  };

  const render = () => {
    body.innerHTML = '';
    const s = scan();
    body.append(
      h('p', {}, tr('Pune sala reală în locul celei virtuale: luminile, fumul și umbrele show-ului cad peste pereții și podeaua scanate, iar tu te vezi montat exact ca la eveniment.')),
      h('ul', { class: 'small' },
        h('li', {}, tr('iPhone / iPad Pro cu LiDAR: Polycam sau Scaniverse → Export → GLB.')),
        h('li', {}, tr('Matterport: arhiva MatterPak (.zip cu .obj, .mtl și .jpg) din contul tău.')),
        h('li', { class: 'muted' }, tr('Folosește doar scanări făcute de tine sau primite de la sală.'))),
      h('div', { class: 'row' },
        h('button', { class: s ? '' : 'primary', onclick: () => chooseFile() }, s ? tr('📂 Altă scanare…') : tr('📂 Alege scanarea (.glb / .zip)…'))),
      status,
    );
    if (!s) return;
    const upSel = h('select', {}, [h('option', { value: '' }, tr('automat')), ...UP_AXES.map((a) => h('option', { value: a, selected: false }, a.toUpperCase()))]);
    upSel.value = '';
    upSel.addEventListener('change', () => realign(upSel.value ? { up: upSel.value, unit: s.unit } : { unit: s.unit }));
    const unitSel = h('select', {}, [h('option', { value: '' }, tr('automat')), ...Object.keys(UNITS).map((u) => h('option', { value: u }, u))]);
    unitSel.value = '';
    unitSel.addEventListener('change', () => realign(unitSel.value ? { unit: unitSel.value, up: s.up } : { up: s.up }));
    const offset = (axis, label, range) => slider(label, s.offset[axis], range, (v) => apply({ offset: { ...scan().offset, [axis]: v } }), (v) => `${Number(v).toFixed(2)} m`);
    body.append(
      h('label', { class: 'inline' },
        h('input', { type: 'checkbox', checked: room.source === 'scan', onchange: (e) => { apply(null, e.target.checked ? 'scan' : 'virtual'); render(); } }),
        tr('Folosește sala scanată')),
      h('h4', {}, tr('Așezare')),
      h('div', { class: 'row wrap' },
        h('button', { title: tr('Rotește sala cu 90°'), onclick: () => { app.setRoomScan(turnAlignment(scan(), 1)); render(); } }, tr('⟲ 90°')),
        h('button', { title: tr('Rotește sala cu 90°'), onclick: () => { app.setRoomScan(turnAlignment(scan(), 3)); render(); } }, tr('⟳ 90°')),
        h('button', { title: tr('Oglindește stânga ↔ dreapta (unele exporturi ies în oglindă)'), onclick: () => realign({ flip: !scan().flip, up: scan().up, unit: scan().unit }) }, tr('↔ Oglindește')),
        h('button', { class: 'primary', title: tr('Închide fereastra, apoi dă click pe peretele din spatele DJ-ului: sala se întoarce ca DJ-ul să fie în spate, ca în proiect'), onclick: () => pickDjWall() }, tr('🎧 Click pe peretele DJ-ului'))),
      h('div', { class: 'grid2' },
        h('label', {}, tr('Sus (axa)'), upSel),
        h('label', {}, tr('Unitate'), unitSel)),
      h('h4', {}, tr('Reglaj fin')),
      slider(tr('Luminozitate'), s.brightness, { min: 0.3, max: 2, step: 0.05 }, (v) => apply({ brightness: v }), (v) => `${Math.round(v * 100)}%`),
      offset('y', tr('Nivel podea'), { min: s.offset.y - 0.5, max: s.offset.y + 0.5, step: 0.01 }),
      offset('x', tr('Mută stânga / dreapta'), { min: s.offset.x - 3, max: s.offset.x + 3, step: 0.05 }),
      offset('z', tr('Mută față / spate'), { min: s.offset.z - 3, max: s.offset.z + 3, step: 0.05 }),
      h('p', { class: 'muted small' }, tr('Pozele și fișierele scanării rămân doar pe acest calculator; exportul .json al proiectului nu include sala scanată.')),
    );
    status.textContent = describe();
  };

  const chooseFile = async () => {
    const files = await pickFiles();
    if (!files.length) return;
    status.dataset.busy = '1';
    try {
      const r = await importScan(files, { onProgress: (t) => { status.textContent = t; } });
      const s = { asset: r.asset, format: r.format, name: r.name, triangles: r.triangles, brightness: 1, ...r.align };
      delete s.autoYaw;
      app.setRoomScan(s, 'scan');
      for (const w of r.warnings) toast(w, 'info', 7000);
      toast(tr('Sala scanată e în proiect. Dacă DJ-ul nu e în spate, apasă „Click pe peretele DJ-ului”.'), 'info', 6000);
    } catch (err) {
      toast(err.message, 'error', 8000);
    } finally {
      delete status.dataset.busy;
      render();
    }
  };

  const pickDjWall = () => {
    pickingWall = true;
    document.getElementById('modal').close();
  };

  render();
  await openModal(tr('🏠 Sala scanată'), body, [{ label: tr('Gata'), primary: true, value: null }], { width: 'min(620px, calc(100vw - 40px))' });
  clearInterval(timer);
  app.endBatch();
  if (pickingWall) {
    toast(tr('🎧 Dă click pe peretele din spatele DJ-ului (Esc anulează).'), 'info', 6000);
    app.vis.startAim((point) => {
      const q = turnsToBack(point.x, point.z);
      if (q) app.setRoomScan(turnAlignment(scan(), q));
      scanRoomDialog(app);
    });
  }
}
