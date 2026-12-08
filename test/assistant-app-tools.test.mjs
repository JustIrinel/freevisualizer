// Assistant tools for what the user can do in the interface (assistant-app-tools.js), the server
// side of internet access (web tools, image limit, container) and the image proxy's guards.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { runTool, urlInConversation } from '../public/js/assistant.js';
import { resolveItems } from '../public/js/assistant-app-tools.js';
import { weddingProject } from '../public/js/project.js';
import { BUILTIN_PROFILES } from '../public/js/profiles.js';
import { PROP_TYPES } from '../public/js/props3d.js';
import { makeGroup, ungroup } from '../public/js/groups.js';

const require = createRequire(import.meta.url);
const server = require('../server/assistant.js');
const webImage = require('../server/web-image.js');

/** The App methods the tools call (main.js), with the same lock rules, on plain data. */
function fakeApp() {
  const project = weddingProject();
  const builtins = BUILTIN_PROFILES;
  const byId = Object.fromEntries([...builtins, ...project.profiles].map((p) => [p.id, p]));
  const log = { checkpoints: 0, loaded: [], views: [], answers: [] };
  let n = 0;
  const app = {
    project, builtins, profilesById: byId, propTypes: PROP_TYPES, log, selectedIds: [], demoBpm: 126,
    dmx: { useDemo: false, receiving: false },
    profile: (id) => byId[id] || builtins[0],
    vis: { addProp() {}, removeObject() {}, updateTransform() {}, refreshLabel() {}, setSelection() {}, getCamera: () => ({ position: [1, 2, 3], target: [0, 1, 0] }), setView: (v) => log.views.push(v), flyTo: (c) => log.views.push(c.name) },
    checkpoint() { log.checkpoints++; },
    saveSoon() {},
    findItem: (id) => project.fixtures.find((f) => f.id === id) || project.props.find((p) => p.id === id),
    isFixture: (id) => project.fixtures.some((f) => f.id === id),
    isLocked: (id) => !!app.findItem(id)?.locked,
    conflicts: () => new Set(),
    setSelection(ids) { app.selectedIds = ids.filter((id) => app.findItem(id)); },
    groupSelection(name) { app.checkpoint(); return makeGroup(project, app.selectedIds, name, `gr${++n}`); },
    ungroupSelection() { app.checkpoint(); ungroup(project, app.selectedIds); },
    renameGroup(id, name) { project.groups.find((g) => g.id === id).name = name; },
    setLocked(ids, on) { for (const id of ids) { const it = app.findItem(id); if (on) it.locked = true; else delete it.locked; } },
    updateItems(ids, patchFor) {
      app.checkpoint();
      for (const id of ids) {
        const it = app.findItem(id);
        let patch = patchFor(it);
        if (it.locked) { const { position, rotation, ...rest } = patch; patch = rest; }
        Object.assign(it, patch);
      }
    },
    distributeSelection(axis) {
      const items = app.selectedIds.map(app.findItem).sort((a, b) => a.position[axis] - b.position[axis]);
      const lo = items[0].position[axis]; const hi = items[items.length - 1].position[axis];
      items.forEach((it, i) => { it.position = { ...it.position, [axis]: lo + ((hi - lo) * i) / (items.length - 1) }; });
    },
    duplicateMany(ids) {
      for (const id of ids) {
        const copy = JSON.parse(JSON.stringify(app.findItem(id)));
        copy.id = `copy${++n}`;
        copy.position.x += 0.5;
        (app.isFixture(id) ? project.fixtures : project.props).push(copy);
      }
    },
    readdressSelection(u, a) {
      let addr = a;
      for (const id of app.selectedIds) { const f = app.findItem(id); f.universe = u; f.address = addr; addr += app.profile(f.profileId).channels.length; }
    },
    setSetting(k, v) { project.settings[k] = v; },
    toggleDemo(on) { app.dmx.useDemo = on; },
    loadProject(p) { log.loaded.push(p.name); app.project = p; },
    askUser(title, text, buttons) { log.answers.push(text); return Promise.resolve(app.answer === undefined ? buttons[0].value : app.answer); },
  };
  return app;
}

test('items can be named by id, name or group (= its members)', () => {
  const app = fakeApp();
  const [a, b, c] = app.project.fixtures;
  makeGroup(app.project, [b.id, c.id], 'Stânga', 'grL');
  const r = resolveItems(app, [a.name, 'Stânga', 'nimic', a.id]);
  assert.deepEqual(r.ids, [a.id, b.id, c.id]);
  assert.deepEqual(r.missing, ['nimic']);
});

test('group_items / rename_group / ungroup_items, and get_scene lists the groups', async () => {
  const app = fakeApp();
  const ids = app.project.fixtures.slice(0, 3).map((f) => f.id);
  const g = await runTool(app, 'group_items', { ids, name: 'Truss față' });
  assert.equal(g.members, 3);
  let scene = await runTool(app, 'get_scene', {});
  assert.deepEqual(scene.groups, [{ id: g.group_id, name: 'Truss față', members: ids }]);
  await runTool(app, 'rename_group', { group_id: 'Truss față', name: 'Front' });
  assert.equal(app.project.groups[0].name, 'Front');
  await runTool(app, 'ungroup_items', { group_id: 'Front' });
  scene = await runTool(app, 'get_scene', {});
  assert.deepEqual(scene.groups, []);
  await assert.rejects(runTool(app, 'group_items', { ids: [ids[0]] }), /at least 2/);
  await assert.rejects(runTool(app, 'ungroup_items', { ids }), /not in a group/);
});

test('lock_items, align_items (locked stay), distribute_items', async () => {
  const app = fakeApp();
  const fx = app.project.fixtures.slice(0, 3);
  await runTool(app, 'lock_items', { ids: [fx[0].id], locked: true });
  assert.equal(fx[0].locked, true);
  const z0 = fx[0].position.z;
  const out = await runTool(app, 'align_items', { ids: fx.map((f) => f.id), axis: 'z', value: -5 });
  assert.deepEqual(out.locked_not_moved, [fx[0].id]);
  assert.equal(fx[0].position.z, z0);
  assert.equal(fx[1].position.z, -5);
  assert.equal(fx[2].position.z, -5);
  await runTool(app, 'lock_items', { ids: [fx[0].id], locked: false });
  assert.equal(fx[0].locked, undefined);
  fx[0].position.x = -4; fx[1].position.x = 3.7; fx[2].position.x = 4;
  await runTool(app, 'distribute_items', { ids: fx.map((f) => f.id), axis: 'x' });
  assert.deepEqual(fx.map((f) => f.position.x).sort((a, b) => a - b), [-4, 0, 4]);
  await assert.rejects(runTool(app, 'align_items', { ids: [fx[0].id], axis: 'q' }), /axis/);
});

test('duplicate_items honours the offset; readdress_fixtures gives consecutive addresses', async () => {
  const app = fakeApp();
  const f = app.project.fixtures[0];
  const out = await runTool(app, 'duplicate_items', { ids: [f.id], offset: { x: 0, y: 0, z: 2 } });
  assert.equal(out.copies.length, 1);
  assert.equal(out.copies[0].position.x, f.position.x);
  assert.equal(out.copies[0].position.z, Math.round((f.position.z + 2) * 100) / 100);
  const two = app.project.fixtures.slice(0, 2);
  const r = await runTool(app, 'readdress_fixtures', { fixture_ids: two.map((x) => x.id), universe: 2, start_address: 100 });
  assert.equal(r.fixtures[0].universe, 2);
  assert.equal(r.fixtures[0].address, 100);
  assert.equal(r.fixtures[1].address, 100 + app.profile(two[0].profileId).channels.length);
});

test('set_settings: clamps, night show remembers the previous view, bad quality refused', async () => {
  const app = fakeApp();
  const s = app.project.settings;
  const before = { haze: s.haze, houseLight: s.houseLight };
  const out = await runTool(app, 'set_settings', { night_show: true, bloom: 9, show_labels: true });
  assert.equal(s.nightShow, true);
  assert.equal(s.houseLight, 0);
  assert.equal(s.bloom, 2);
  assert.equal(out.settings.show_labels, true);
  await runTool(app, 'set_settings', { night_show: false });
  assert.equal(s.haze, before.haze);
  assert.equal(s.houseLight, before.houseLight);
  await assert.rejects(runTool(app, 'set_settings', { quality: 'ultra' }), /quality/);
  await assert.rejects(runTool(app, 'set_settings', {}), /Nothing/);
});

test('views and demo', async () => {
  const app = fakeApp();
  await runTool(app, 'save_view', { name: 'Intrare miri' });
  await runTool(app, 'save_view', { name: 'Intrare miri' });
  assert.equal(app.project.views.length, 1);
  await runTool(app, 'set_view', { saved_name: 'intrare' });
  await runTool(app, 'set_view', { view: 'top' });
  assert.deepEqual(app.log.views, ['Intrare miri', 'top']);
  await assert.rejects(runTool(app, 'set_view', { view: 'moon' }));
  const d = await runTool(app, 'demo', { on: true, bpm: 400 });
  assert.deepEqual(d, { demo: true, bpm: 200 });
  assert.deepEqual((await runTool(app, 'get_scene', {})).views, ['Intrare miri']);
});

test('new_project asks first and does nothing when the user says no', async () => {
  const app = fakeApp();
  app.answer = null;
  await assert.rejects(runTool(app, 'new_project', { name: 'Nuntă Ana', template: 'empty' }), /declined/);
  assert.deepEqual(app.log.loaded, []);
  app.answer = 'go';
  const out = await runTool(app, 'new_project', { name: 'Nuntă Ana', template: 'wedding' });
  assert.equal(out.project, 'Nuntă Ana');
  assert.deepEqual(app.log.loaded, ['Nuntă Ana']);
  assert.equal(app.log.answers.length, 2);
  assert.match(app.log.answers[0], /Nuntă Ana/);
});

test('server: every tool schema is valid JSON schema; web tools only when internet is on', () => {
  const names = server.TOOLS.map((t) => t.name);
  for (const t of server.APP_TOOLS) {
    assert.ok(names.includes(t.name), t.name);
    assert.equal(t.input_schema.type, 'object');
    assert.equal(t.input_schema.additionalProperties, false);
    for (const r of t.input_schema.required || []) assert.ok(r in t.input_schema.properties, `${t.name}.${r}`);
  }
  assert.equal(new Set(names).size, names.length, 'tool names are unique');
  const msgs = [{ role: 'user', content: 'salut' }];
  const off = server.buildParams('claude-opus-5-5', msgs, { web: false });
  assert.ok(!off.tools.some((t) => t.type || t.name === 'view_web_image'));
  assert.ok(!off.system[0].text.includes('web_search'));
  const on = server.buildParams('claude-opus-5-5', msgs, { web: true, container: 'cntr_1' });
  assert.deepEqual(on.tools.filter((t) => t.type).map((t) => t.type), ['web_search_20260318', 'web_fetch_20260318']);
  assert.ok(on.tools.some((t) => t.name === 'view_web_image'));
  assert.ok(on.system[0].text.includes('Privacy'));
  assert.equal(on.container, 'cntr_1');
  assert.deepEqual(on.cache_control, { type: 'ephemeral' });
});

test('server: at most 20 pictures per conversation, tool-result pictures included', () => {
  const img = { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } };
  const msgs = [{ role: 'user', content: [img, { type: 'text', text: 'x' }] }];
  for (let i = 0; i < 19; i++) msgs.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: [img] }] });
  assert.doesNotThrow(() => server.validateImages(msgs, 'ro'));
  msgs.push({ role: 'user', content: [img] });
  assert.throws(() => server.validateImages(msgs, 'en'), /at most 20/);
});

test('view_web_image: only links that appeared in the conversation (not the call itself)', () => {
  const url = 'https://sala.example.ro/galerie/1.jpg';
  const call = { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'view_web_image', input: { url } }] };
  assert.equal(urlInConversation([{ role: 'user', content: 'reprodu sala' }, call], url), false);
  const found = { role: 'assistant', content: [{ type: 'web_search_tool_result', content: [{ type: 'web_search_result', url }] }] };
  assert.equal(urlInConversation([found, call], url), true);
});

test('image proxy: private, loopback and non-http addresses are refused', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.10', '172.20.0.1', '169.254.169.254', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '100.64.0.1']) {
    assert.equal(webImage.isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '2a00:1450:4001::1', '93.184.216.34']) assert.equal(webImage.isPrivateAddress(ip), false, ip);
  for (const bad of ['file:///etc/passwd', 'ftp://x.ro/a.jpg', 'http://localhost/a.jpg', 'http://127.0.0.1/a.jpg', 'http://[::1]/a.jpg', 'http://intranet/a.jpg', 'http://u:p@site.ro/a.jpg', 'http://printer.local/a.jpg']) {
    assert.throws(() => webImage.checkUrl(bad), undefined, bad);
  }
  assert.equal(webImage.checkUrl('https://www.example.ro/a.jpg').hostname, 'www.example.ro');
  // A public-looking name that resolves to a private address is refused at connect time.
  const toLoopback = (h, o, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }]);
  await assert.rejects(webImage.fetchImage('http://rebind.example.ro/a.jpg', {
    lookup: (h, o, cb) => webImage.safeLookup(h, o, cb, toLoopback),
  }), /Private address/);
});
