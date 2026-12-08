// Assistant tools for everything the user can do from the interface besides building the rig:
// groups, locks, duplicate / align / distribute, aiming presets, DMX re-addressing,
// view settings, camera views, demo mode and projects (new / open / save / list).
// They call the same App methods (main.js) as the buttons, so locks, undo and saving
// behave exactly as by hand. The whole assistant reply stays one undo step (beginBatch).
import { h, openModal } from './dom.js';
import { listServerProjects, loadServerProject, saveServerProject, weddingProject, demoProject, emptyProject } from './project.js';
import { nightShowPatch } from './night-show.js';
import { QUALITY_LEVELS } from './quality.js';
import { tr, tp } from './i18n.js';

const r2 = (v) => Math.round(v * 100) / 100;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const AXES = ['x', 'y', 'z'];
const allItems = (app) => [...app.project.fixtures, ...app.project.props];
const groupsOf = (app) => app.project.groups || [];
const membersOf = (app, gid) => allItems(app).filter((it) => it.groupId === gid).map((it) => it.id);
const nameOf = (app, id) => app.findItem(id)?.name || id;

function findGroupRef(app, ref) {
  const key = String(ref || '').trim();
  return groupsOf(app).find((g) => g.id === key) || groupsOf(app).find((g) => g.name.toLowerCase() === key.toLowerCase()) || null;
}

/**
 * Item references → ids. A reference is a fixture / prop id or name, or a group id or name
 * (which stands for all of its members). Order is kept, duplicates dropped.
 */
export function resolveItems(app, refs) {
  const ids = []; const missing = []; const seen = new Set();
  const push = (id) => { if (!seen.has(id)) { seen.add(id); ids.push(id); } };
  for (const ref of refs || []) {
    const item = app.findItem(ref) || allItems(app).find((it) => it.name === ref);
    if (item) { push(item.id); continue; }
    const g = findGroupRef(app, ref);
    if (g) { membersOf(app, g.id).forEach(push); continue; }
    missing.push(ref);
  }
  return { ids, missing };
}

function need(app, refs, min = 1, what = 'items') {
  const r = resolveItems(app, refs);
  if (r.ids.length < min) {
    const base = r.missing.length ? `Not found: ${r.missing.join(', ')}. Use ids, names or group names from get_scene.` : '';
    throw new Error(`${base} This needs at least ${min} ${what}.`.trim());
  }
  return r;
}

const lockedOf = (app, ids) => ids.filter((id) => app.isLocked(id));
const extra = (missing, locked) => ({ ...(missing.length ? { not_found: missing } : {}), ...(locked.length ? { locked_not_moved: locked } : {}) });

// ------------------------------------------------------------------ confirmation
/** Asks the user in the page (yes / no or a few choices); tests replace it with app.askUser. */
function ask(app, title, text, buttons) {
  if (app.askUser) return app.askUser(title, text, buttons);
  return openModal(title, h('p', {}, text), buttons);
}

const hasContent = (p) => p.fixtures.length > 0 || p.props.length > 0;

/** Before replacing the open project: ask, and save it to Projects first if the user wants. */
async function confirmReplace(app, title, text) {
  const cur = app.project;
  if (!hasContent(cur)) {
    const ok = await ask(app, title, text, [{ label: tr('Continuă'), primary: true, value: 'go' }, { label: tr('Anulează'), value: null }]);
    return ok ? { saved: false } : null;
  }
  const choice = await ask(app, title, `${text} ${tr('Proiectul deschis acum („{name}”) poate fi salvat întâi în Proiecte.', { name: cur.name })}`, [
    { label: tr('Salvează-l și continuă'), primary: true, value: 'save' },
    { label: tr('Continuă fără salvare'), value: 'go' },
    { label: tr('Anulează'), value: null },
  ]);
  if (!choice) return null;
  if (choice === 'save') {
    cur.camera = app.vis.getCamera?.() || cur.camera;
    await saveServerProject(cur);
  }
  return { saved: choice === 'save', previous: cur.name };
}

const DECLINED = 'The user declined in the confirmation dialog. Nothing changed; ask what they want instead.';

// ------------------------------------------------------------------ projects
const TEMPLATES = { empty: emptyProject, wedding: weddingProject, demo: demoProject };

async function newProject(app, input) {
  const template = TEMPLATES[input.template] ? input.template : 'empty';
  const name = String(input.name || '').trim();
  const ok = await confirmReplace(app, tr('Proiect nou'), name
    ? tr('Asistentul vrea să înceapă un proiect nou: „{name}”.', { name })
    : tr('Asistentul vrea să înceapă un proiect nou.'));
  if (!ok) throw new Error(DECLINED);
  const p = TEMPLATES[template]();
  if (name) p.name = name;
  app.checkpoint();
  app.loadProject(p);
  return { project: app.project.name, template, ...(ok.saved ? { previous_saved_as: ok.previous } : {}), note: 'The previous project is closed; ids from earlier get_scene calls are no longer valid.' };
}

async function listProjects(app) {
  const list = await listServerProjects();
  return { current: app.project.name, projects: list.map((p) => ({ name: p.name, modified: new Date(p.modified).toISOString().slice(0, 16).replace('T', ' ') })) };
}

async function openProject(app, input) {
  const want = String(input.name || '').trim();
  if (!want) throw new Error('Give the project name (list_projects).');
  const list = await listServerProjects();
  const hit = list.find((p) => p.name === want) || list.find((p) => p.name.toLowerCase() === want.toLowerCase())
    || list.find((p) => p.name.toLowerCase().includes(want.toLowerCase()));
  if (!hit) throw new Error(`No saved project "${want}". Saved: ${list.map((p) => p.name).join(', ') || 'none'}.`);
  const ok = await confirmReplace(app, tr('Deschide proiect'), tr('Asistentul vrea să deschidă proiectul „{name}”.', { name: hit.name }));
  if (!ok) throw new Error(DECLINED);
  const p = await loadServerProject(hit.name);
  app.checkpoint();
  app.loadProject(p);
  return { opened: hit.name, fixtures: app.project.fixtures.length, props: app.project.props.length, ...(ok.saved ? { previous_saved_as: ok.previous } : {}), note: 'Call get_scene for the new ids.' };
}

async function saveProject(app, input) {
  const name = String(input.name || '').trim();
  if (name && name !== app.project.name) { app.checkpoint(); app.project.name = name; }
  app.project.camera = app.vis.getCamera?.() || app.project.camera;
  await saveServerProject(app.project);
  app.saveSoon();
  return { saved_as: app.project.name };
}

// ------------------------------------------------------------------ groups & locks
function groupItems(app, input) {
  const { ids, missing } = need(app, input.ids, 2, 'objects (fixtures and/or props)');
  app.setSelection(ids);
  const g = app.groupSelection(String(input.name || '').trim() || undefined);
  if (!g) throw new Error('Could not make the group.');
  return { group_id: g.id, name: g.name, members: membersOf(app, g.id).length, ...extra(missing, []) };
}

function ungroupItems(app, input) {
  const refs = [...(input.ids || []), ...(input.group_id ? [input.group_id] : [])];
  const { ids, missing } = need(app, refs, 1);
  const before = groupsOf(app).length;
  app.setSelection(ids);
  app.ungroupSelection();
  const removed = before - groupsOf(app).length;
  if (!removed) throw new Error('These objects are not in a group.');
  return { groups_removed: removed, ...extra(missing, []) };
}

function renameGroup(app, input) {
  const g = findGroupRef(app, input.group_id);
  if (!g) throw new Error(`No group "${input.group_id}". Groups: ${groupsOf(app).map((x) => `${x.id} (${x.name})`).join(', ') || 'none'}.`);
  const name = String(input.name || '').trim();
  if (!name) throw new Error('Give the new name.');
  app.renameGroup(g.id, name);
  return { group_id: g.id, name: g.name };
}

function lockItems(app, input) {
  const { ids, missing } = need(app, input.ids, 1);
  const on = input.locked !== false;
  app.setLocked(ids, on);
  return { [on ? 'locked' : 'unlocked']: ids.length, ...extra(missing, []) };
}

function selectItems(app, input) {
  const { ids, missing } = resolveItems(app, input.ids);
  app.setSelection(ids);
  return { selected: ids.length, ...(missing.length ? { not_found: missing } : {}) };
}

// ------------------------------------------------------------------ arrange
function duplicateItems(app, input) {
  const { ids, missing } = need(app, input.ids, 1);
  const off = input.offset && AXES.every((a) => isNum(input.offset[a])) ? input.offset : { x: 0.5, y: 0, z: 0 };
  const before = new Set(allItems(app).map((it) => it.id));
  app.duplicateMany(ids);
  const copies = allItems(app).filter((it) => !before.has(it.id)).map((it) => it.id);
  // duplicateMany puts copies 0.5 m to the right: move them to the asked offset instead.
  const d = { x: off.x - 0.5, y: off.y, z: off.z };
  if (copies.length && (d.x || d.y || d.z)) {
    app.updateItems(copies, (it) => ({ position: { x: r2(it.position.x + d.x), y: r2(Math.max(0, it.position.y + d.y)), z: r2(it.position.z + d.z) } }));
  }
  return {
    copies: copies.map((id) => {
      const it = app.findItem(id);
      return { id, name: it.name, position: it.position, ...(it.universe ? { universe: it.universe, address: it.address } : {}) };
    }),
    ...extra(missing, []),
  };
}

function alignItems(app, input) {
  const axis = AXES.includes(input.axis) ? input.axis : null;
  if (!axis) throw new Error('axis must be x, y or z.');
  const { ids, missing } = need(app, input.ids, isNum(input.value) ? 1 : 2);
  const value = isNum(input.value) ? r2(input.value) : app.findItem(ids[ids.length - 1]).position[axis];
  const locked = lockedOf(app, ids);
  app.setSelection(ids);
  app.updateItems(ids, (it) => ({ position: { ...it.position, [axis]: axis === 'y' ? Math.max(0, value) : value } }));
  return { aligned: ids.length - locked.length, axis, value, ...extra(missing, locked) };
}

function distributeItems(app, input) {
  const axis = AXES.includes(input.axis) ? input.axis : null;
  if (!axis) throw new Error('axis must be x, y or z.');
  const { ids, missing } = need(app, input.ids, 3);
  const locked = lockedOf(app, ids);
  app.setSelection(ids);
  app.distributeSelection(axis);
  return { distributed: ids.length, axis, ...extra(missing, locked) };
}

function fixtureIds(app, refs) {
  const { ids, missing } = resolveItems(app, refs);
  const fx = ids.filter((id) => app.isFixture(id));
  if (!fx.length) throw new Error(`No fixtures among: ${(refs || []).join(', ')}.`);
  return { ids: fx, missing };
}

function aimPreset(app, input) {
  const presets = ['floor', 'fan', 'cross'];
  if (!presets.includes(input.preset)) throw new Error(`preset must be one of ${presets.join(', ')}.`);
  const { ids, missing } = fixtureIds(app, input.fixture_ids);
  const locked = lockedOf(app, ids);
  app.setSelection(ids);
  app.aimSelectionPreset(input.preset);
  return { aimed: ids.length - locked.length, preset: input.preset, ...extra(missing, locked) };
}

function readdress(app, input) {
  const { ids, missing } = fixtureIds(app, input.fixture_ids);
  const universe = Math.round(clamp(Number(input.universe) || 1, 1, 32768));
  const start = Math.round(clamp(Number(input.start_address) || 1, 1, 512));
  app.setSelection(ids);
  app.readdressSelection(universe, start);
  const conflicts = app.conflicts();
  const clash = app.project.fixtures.filter((f) => conflicts.has(f.id) && !ids.includes(f.id)).map((f) => `${f.name} (U${f.universe}.${f.address})`);
  return {
    fixtures: ids.map((id) => { const f = app.findItem(id); return { id, name: f.name, universe: f.universe, address: f.address }; }),
    ...(missing.length ? { not_found: missing } : {}),
    ...(clash.length ? { warning: `DMX addresses now overlap with: ${clash.join(', ')}.` } : {}),
  };
}

// ------------------------------------------------------------------ view settings
const RANGES = {
  haze: ['haze', 0, 1], house_light: ['houseLight', 0, 1], bloom: ['bloom', 0, 2],
  haze_uniformity: ['hazeUniformity', 0, 1], air_motion: ['airMotion', 0, 1], light_power: ['lightPower', 0, 3],
};
const FLAGS = { work_lights: 'workLights', show_labels: 'showLabels' };

/** The view settings as the assistant sees them (same names as set_settings). */
export function settingsView(app) {
  const s = app.project.settings;
  const out = {};
  for (const [k, [key]] of Object.entries(RANGES)) out[k] = s[key];
  for (const [k, key] of Object.entries(FLAGS)) out[k] = !!s[key];
  return { ...out, night_show: !!s.nightShow, quality: s.quality };
}

function setSettings(app, input) {
  const s = app.project.settings;
  const changed = [];
  // Night show first: it sets haze / house light / bloom, which the other fields may then adjust.
  if (typeof input.night_show === 'boolean' && input.night_show !== !!s.nightShow) {
    Object.assign(s, nightShowPatch(s, input.night_show));
    changed.push('night_show');
  }
  for (const [k, [key, lo, hi]] of Object.entries(RANGES)) {
    if (!isNum(input[k])) continue;
    s[key] = r2(clamp(input[k], lo, hi));
    changed.push(k);
  }
  for (const [k, key] of Object.entries(FLAGS)) {
    if (typeof input[k] !== 'boolean') continue;
    s[key] = input[k];
    changed.push(k);
  }
  if (input.quality != null) {
    if (!QUALITY_LEVELS.includes(input.quality)) throw new Error(`quality must be one of ${QUALITY_LEVELS.join(', ')}.`);
    s.quality = input.quality;
    changed.push('quality');
  }
  if (!changed.length) throw new Error(`Nothing to change. Settings: ${[...Object.keys(RANGES), ...Object.keys(FLAGS), 'night_show', 'quality'].join(', ')}.`);
  app.setSetting('nightShow', !!s.nightShow); // applies everything and saves
  return { changed, settings: settingsView(app) };
}

// ------------------------------------------------------------------ camera views & demo
const VIEWS = ['perspective', 'front', 'top', 'side', 'dj', 'crowd'];

function setView(app, input) {
  if (input.saved_name) {
    const want = String(input.saved_name).trim().toLowerCase();
    const views = app.project.views || [];
    const v = views.find((x) => x.name.toLowerCase() === want) || views.find((x) => x.name.toLowerCase().includes(want));
    if (!v) throw new Error(`No saved view "${input.saved_name}". Saved: ${views.map((x) => x.name).join(', ') || 'none'}.`);
    app.vis.flyTo(v);
    return { view: v.name };
  }
  if (input.view === 'panorama') {
    const pv = app.panoView;
    if (!pv || !pv.pano) throw new Error('No 360° panorama in this project: the user adds one from Scenă → 🌐 Panoramă 360°.');
    if (!pv.image) throw new Error('The 360° panorama image is still loading or missing on this computer.');
    if (!pv.enter()) throw new Error('Could not enter the 360° view.');
    return { view: 'panorama' };
  }
  if (input.view === 'guest') {
    const wv = app.walkView;
    if (!wv) throw new Error('The guest view is not available here.');
    const spots = wv.spots().map((s) => s.id);
    if (input.spot && !spots.includes(input.spot)) throw new Error(`spot must be one of ${spots.join(', ')}`);
    const spot = wv.active && input.spot ? wv.goTo(input.spot) : wv.enter(input.spot);
    return { view: 'guest', spot: spot && spot.id, spots, note: 'The user now sees the hall at a guest\'s eye height and can walk with W A S D / arrows and look with the mouse.' };
  }
  if (!VIEWS.includes(input.view)) throw new Error(`view must be one of ${VIEWS.join(', ')}, panorama, guest, or give saved_name.`);
  if (app.panoView && app.panoView.active) app.panoView.exit();
  app.vis.setView(input.view);
  return { view: input.view };
}

function saveView(app, input) {
  const views = (app.project.views = app.project.views || []);
  const name = String(input.name || '').trim() || tr('Vederea {n}', { n: views.length + 1 });
  const cam = app.vis.getCamera();
  const at = views.findIndex((v) => v.name === name);
  if (at >= 0) views[at] = { name, ...cam }; else views.push({ name, ...cam });
  app.saveSoon();
  return { saved: name, replaced: at >= 0, views: views.map((v) => v.name) };
}

function demo(app, input) {
  if (isNum(input.bpm)) app.demoBpm = Math.round(clamp(input.bpm, 60, 200));
  app.toggleDemo(input.on !== false);
  return { demo: !!app.dmx.useDemo, bpm: app.demoBpm, ...(app.dmx.receiving ? { note: 'Live DMX from SoundSwitch is also arriving.' } : {}) };
}

// ------------------------------------------------------------------ registry
export const APP_TOOLS = {
  new_project: newProject,
  list_projects: listProjects,
  open_project: openProject,
  save_project: saveProject,
  group_items: groupItems,
  ungroup_items: ungroupItems,
  rename_group: renameGroup,
  lock_items: lockItems,
  select_items: selectItems,
  duplicate_items: duplicateItems,
  align_items: alignItems,
  distribute_items: distributeItems,
  aim_preset: aimPreset,
  readdress_fixtures: readdress,
  set_settings: setSettings,
  set_view: setView,
  save_view: saveView,
  demo,
};

const len = (list) => (Array.isArray(list) ? list.length : 0);
export const APP_TOOL_LABELS = {
  new_project: (i) => (i.name ? tr('📄 Proiect nou: „{name}”', { name: i.name }) : tr('📄 Proiect nou')),
  list_projects: () => tr('📂 Citesc proiectele salvate'),
  open_project: (i) => tr('📂 Deschid „{name}”', { name: i.name || '' }),
  save_project: (i) => tr('💾 Salvez proiectul{name}', { name: i.name ? ` „${i.name}”` : '' }),
  group_items: (i) => tp(len(i.ids), '🔗 Grupez un obiect', '🔗 Grupez {n} obiecte'),
  ungroup_items: () => tr('⛓ Desfac grupul'),
  rename_group: (i) => tr('✏ Redenumesc grupul în „{name}”', { name: i.name || '' }),
  lock_items: (i) => (i.locked === false ? tp(len(i.ids), '🔓 Deblochez un obiect', '🔓 Deblochez {n} obiecte') : tp(len(i.ids), '🔒 Blochez un obiect', '🔒 Blochez {n} obiecte')),
  select_items: (i) => tp(len(i.ids), '☑ Selectez un obiect', '☑ Selectez {n} obiecte'),
  duplicate_items: (i) => tp(len(i.ids), '⧉ Duplic un obiect', '⧉ Duplic {n} obiecte'),
  align_items: (i) => tr('↹ Aliniez pe axa {axis}', { axis: String(i.axis || '').toUpperCase() }),
  distribute_items: (i) => tr('↔ Distribui pe axa {axis}', { axis: String(i.axis || '').toUpperCase() }),
  aim_preset: (i) => tr('🎯 Îndrept fixturile ({preset})', { preset: i.preset || '' }),
  readdress_fixtures: (i) => tr('🔢 Re-adresez de la {u}.{a}', { u: i.universe || 1, a: i.start_address || 1 }),
  set_settings: () => tr('🎚 Schimb setările de vizualizare'),
  set_view: (i) => tr('🎥 Vederea „{name}”', { name: i.saved_name || i.view || '' }),
  save_view: (i) => tr('★ Salvez vederea „{name}”', { name: i.name || '' }),
  demo: (i) => (i.on === false ? tr('⏹ Opresc demo') : tr('▶ Pornesc demo')),
};
