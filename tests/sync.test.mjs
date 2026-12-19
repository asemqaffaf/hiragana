// Several devices share one student through the real Apps Script code. Requests get lost, replies get lost, apps are closed and reopened.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { setMaxListeners } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { appsScriptFixture } from './apps-script-fixture.mjs';

const root = mkdtempSync(join(tmpdir(), 'hiragana-sync-'));
process.on('exit', () => rmSync(root, { recursive: true, force: true }));
globalThis.window = new EventTarget();
setMaxListeners(0, window);
window.matchMedia = () => ({ matches: false });
globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
setMaxListeners(0, document);
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
globalThis.devices = {};
const realInterval = globalThis.setInterval;
globalThis.setInterval = (...args) => realInterval(...args).unref();
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (...args) => realTimeout(...args).unref();

let copies = 0;
/** Start the app on a device. The same storage again means the app was closed and reopened. */
async function open(storage, net, signedIn = true) {
  const n = ++copies;
  const dir = join(root, 'd' + n);
  cpSync(new URL('../js', import.meta.url), join(dir, 'js'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  writeFileSync(join(dir, 'js/core/cloud-config.js'), "export const SYNC_URL = 'https://script.google.test/macros/s/TEST/exec';\n");
  globalThis.devices[n] = { fetch: net, localStorage: {
    getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: (key) => storage.delete(key),
  } };
  // Each copy of the app gets its own storage and network.
  for (const [file, name] of [['storage.js', 'localStorage'], ['cloud.js', 'fetch']]) {
    const path = join(dir, 'js/core', file);
    writeFileSync(path, `const ${name} = globalThis.devices[${n}].${name};\n` + readFileSync(path, 'utf8'));
  }
  const load = (path) => import(pathToFileURL(join(dir, 'js', path)).href);
  const app = { storage, store: await load('core/store.js'), cloud: await load('core/cloud.js'), passwords: await load('core/passwords.js') };
  app.cloud.startCloudSync();
  if (signedIn && app.store.students.list.length) app.store.selectStudent(app.store.students.list[0].id);
  return app;
}
function cloudServer() {
  const api = appsScriptFixture();
  const net = { random: Math.random, fail: 0, log: [] };
  const send = async (_url, options) => {
    const data = JSON.parse(options.body);
    api.cache().clear(); // these histories take no real time, so the per-minute limits do not apply
    if (net.random() < net.fail) throw new TypeError('request lost');
    const reply = api.post(data);
    net.log.push(data.action + ' ' + (reply.ok ? 'ok' : reply.error));
    if (net.random() < net.fail) throw new TypeError('reply lost');
    return new Response(JSON.stringify(reply));
  };
  return { api, net, send };
}
const seeded = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
};
const ID = 'K7M2QX9R';
const view = ({ store }) => JSON.parse(JSON.stringify({ name: store.me().name, pace: store.me().goal.pace, tint: store.me().theme.tint, start: store.state.start,
  done: Object.keys(store.state.done).sort(), count: Object.fromEntries(Object.entries(store.state.stats).map(([k, v]) => [k, v.c]).sort()) }));
const answer = ({ store }, kana) => store.updateProgress((p) => {
  const was = p.stats[kana] || { b: 0, c: 0, w: 0, t: 0 };
  p.stats[kana] = { ...was, c: was.c + 1 };
});
async function first(server) {
  const app = await open(new Map(), server.send);
  await app.passwords.setPassword(ID, app.passwords.codePassword(ID));
  app.store.addStudent({ id: ID, name: 'Amal' }, { start: '2026-12-01' });
  await app.cloud.flushCloud();
  return app;
}
async function another(server) {
  const app = await open(new Map(), server.send);
  const data = await app.cloud.signInCloud(ID, app.passwords.codePassword(ID));
  app.store.addStudent(data.student, data.progress);
  return app;
}
/** Send and fetch, as the app does while it is open. */
async function sync(app) {
  for (let i = 0; i < 3; i++) await app.cloud.pullCloud(ID);
}
async function settle(server, apps) {
  server.net.fail = 0;
  for (let i = 0; i < 3; i++) for (const app of apps) await sync(app);
}

test('opening the app on a second device never undoes what the first one changed', async () => {
  const server = cloudServer();
  const phone = await first(server);
  let laptop = await another(server);
  phone.store.updateStudent(ID, { name: 'Amal Q', goal: { pace: 14, min: 10, reason: 'jlpt' } });
  phone.store.updateProgress((p) => { p.start = '2026-12-25'; p.done = { 1: '2026-12-02', 2: '2026-12-03' }; });
  await phone.cloud.flushCloud();
  laptop = await open(laptop.storage, server.send); // reopened, nothing changed on it
  await laptop.cloud.pullCloud(ID);
  assert.deepEqual(view(laptop), view(phone));
  assert.equal(server.api.db()[ID].student.name, 'Amal Q');
  phone.store.updateProgress((p) => { delete p.done[2]; });
  answer(laptop, 'あ');
  await laptop.cloud.flushCloud();
  await settle(server, [phone, laptop]);
  for (const app of [phone, laptop]) {
    assert.deepEqual(view(app).done, ['1'], 'a day marked not done stays that way');
    assert.equal(view(app).count['あ'], 1);
  }
});

test('an app waiting at its sign-in screen never sends an empty record', async () => {
  const server = cloudServer();
  const phone = await first(server);
  answer(phone, 'あ');
  await phone.cloud.flushCloud();
  server.net.log.length = 0;
  const waiting = await open(phone.storage, server.send, false);
  assert.equal(waiting.cloud.cloudStatus(ID).state, 'saved');
  await waiting.cloud.flushCloud();
  assert.deepEqual(server.net.log, []);
  await waiting.cloud.pullCloud(ID);
  assert.equal(server.api.db()[ID].progress.stats['あ'].c, 1);
  assert.equal(waiting.store.loadProgress(ID).stats['あ'].c, 1);
});

test('opening the app with nothing new sends nothing', async () => {
  const server = cloudServer();
  const phone = await first(server);
  server.net.log.length = 0;
  const again = await open(phone.storage, server.send);
  await again.cloud.pullCloud(ID);
  await again.cloud.flushCloud();
  assert.deepEqual(server.net.log, ['read ok']);
  answer(again, 'い');
  await again.cloud.pullCloud(ID);
  assert.deepEqual(server.net.log, ['read ok', 'save ok'], 'an accepted save also proves nothing was waiting in the cloud');
});

test('a profile that moves to code-only sign-in keeps syncing on the other device', async () => {
  const server = cloudServer();
  const phone = await open(new Map(), server.send);
  await phone.passwords.setPassword(ID, 'an old password');
  phone.store.addStudent({ id: ID, name: 'Amal' }, {});
  await phone.cloud.flushCloud();
  const laptop = await open(new Map(), server.send);
  const data = await laptop.cloud.signInCloud(ID, 'an old password');
  laptop.store.addStudent(data.student, data.progress);
  answer(laptop, 'う');
  await laptop.cloud.flushCloud();
  await phone.passwords.setPassword(ID, phone.passwords.codePassword(ID));
  await phone.cloud.saveCloudNow(ID);
  assert.equal(view(phone).count['う'], 1, 'the password change does not write over the other device');
  answer(laptop, 'え');
  await laptop.cloud.flushCloud();
  assert.equal(laptop.cloud.cloudStatus(ID).state, 'saved');
  assert.equal(server.api.db()[ID].progress.stats['え'].c, 1);
});

test('signing in on a device that already has unsent work keeps that work', async () => {
  const server = cloudServer();
  const phone = await first(server);
  answer(phone, 'あ');
  await phone.cloud.flushCloud();
  const laptop = await another(server);
  answer(laptop, 'い');
  await laptop.cloud.signInCloud(ID, laptop.passwords.codePassword(ID));
  assert.deepEqual(view(laptop).count, { あ: 1, い: 1 });
});

test('a restored older backup never removes work from a device', async () => {
  const server = cloudServer();
  const phone = await first(server);
  const backup = server.api.createBackup();
  phone.store.updateProgress((p) => { p.done[1] = '2026-12-02'; });
  phone.store.updateStudent(ID, { name: 'Later name' });
  await phone.cloud.flushCloud();
  server.api.restoreBackup(backup.id);
  await settle(server, [phone]);
  assert.deepEqual(view(phone).done, ['1']);
  assert.equal(server.api.db()[ID].student.name, 'Later name');
});

test('a student deleted elsewhere stays usable here and stops asking', async () => {
  const server = cloudServer();
  const phone = await first(server);
  const laptop = await another(server);
  phone.store.removeStudent(ID);
  await phone.cloud.flushCloud();
  assert.equal(phone.cloud.pendingCloudDeletes(), 0);
  answer(laptop, 'あ');
  await laptop.cloud.flushCloud();
  assert.deepEqual([laptop.cloud.cloudStatus(ID).state, laptop.cloud.cloudStatus(ID).error], ['error', 'deleted']);
  const asked = server.net.log.length;
  answer(laptop, 'あ');
  await laptop.cloud.flushCloud();
  assert.equal(server.net.log.length, asked);
  assert.equal(view(laptop).count['あ'], 2);
});

test('a problem that needs a person is tried again by itself, without a button', async () => {
  const server = cloudServer();
  const phone = await first(server);
  const now = Date.now;
  try {
    for (let i = 0; i < 10; i++) server.api.post({ id: ID, secret: 'f'.repeat(64), action: 'read' }); // someone guesses until the id locks
    answer(phone, 'あ');
    await phone.cloud.flushCloud();
    assert.equal(phone.cloud.cloudStatus(ID).error, 'locked');
    const asked = server.net.log.length;
    await phone.cloud.pullCloud(ID);
    assert.equal(server.net.log.length, asked, 'it does not keep asking meanwhile');
    Date.now = () => now() + 17 * 60000;
    server.api.unlock();
    await phone.cloud.pullCloud(ID);
    assert.equal(phone.cloud.cloudStatus(ID).state, 'saved');
    assert.equal(server.api.db()[ID].progress.stats['あ'].c, 1);
  } finally { Date.now = now; }
});

const EDITS = [
  (app, r) => app.store.updateStudent(ID, { name: 'Name ' + Math.floor(r() * 1000) }),
  (app, r) => app.store.updateStudent(ID, { goal: { pace: [7, 14, 21][Math.floor(r() * 3)], min: 10, reason: 'jlpt' } }),
  (app, r) => app.store.updateStudent(ID, { theme: { mode: 'dark', tint: ['sand', 'sky', 'rose'][Math.floor(r() * 3)] } }),
  (app, r) => app.store.updateProgress((p) => { p.start = '2026-12-' + (10 + Math.floor(r() * 19)); }),
  (app, r) => app.store.updateProgress((p) => {
    const day = 1 + Math.floor(r() * 6);
    if (p.done[day]) delete p.done[day]; else p.done[day] = '2026-12-19';
  }),
];
test('taking turns: each device always sees exactly what the last one left, however bad the network', async () => {
  for (let seed = 1; seed <= 30; seed++) {
    const r = seeded(seed), server = cloudServer();
    server.net.random = r;
    const apps = [await first(server), await another(server)];
    let expected;
    for (let turn = 0; turn < 8; turn++) {
      const who = turn % 2;
      server.net.fail = 0.3;
      if (r() < 0.4) apps[who] = await open(apps[who].storage, server.send);
      for (let i = 0; i < 9 && apps[who].cloud.cloudStatus(ID).state !== 'saved'; i++) await sync(apps[who]);
      server.net.fail = 0;
      await sync(apps[who]);
      if (expected) assert.deepEqual(view(apps[who]), expected, `seed ${seed}, turn ${turn}`);
      server.net.fail = 0.3;
      for (let i = 0; i < 4; i++) {
        if (r() < 0.5) answer(apps[who], 'あいう'[Math.floor(r() * 3)]);
        else EDITS[Math.floor(r() * EDITS.length)](apps[who], r);
        if (r() < 0.5) await apps[who].cloud.flushCloud();
        if (r() < 0.2) apps[who] = await open(apps[who].storage, server.send); // closed without warning
      }
      expected = view(apps[who]);
      server.net.fail = 0;
      await sync(apps[who]);
      assert.deepEqual(view(apps[who]), expected, `seed ${seed}, turn ${turn}: syncing changed this device's own work`);
    }
  }
});

test('at the same time: three devices end up identical and no answer is lost', async () => {
  for (let seed = 1; seed <= 30; seed++) {
    const r = seeded(seed * 7919), server = cloudServer();
    server.net.random = r;
    const apps = [await first(server), await another(server), await another(server)];
    const given = [0, 0, 0];
    server.net.fail = 0.25;
    for (let i = 0; i < 40; i++) {
      const who = Math.floor(r() * 3), roll = r();
      if (roll < 0.45) { answer(apps[who], 'かきく'[who]); given[who]++; }
      else if (roll < 0.6) EDITS[Math.floor(r() * EDITS.length)](apps[who], r);
      else if (roll < 0.75) await apps[who].cloud.flushCloud();
      else if (roll < 0.9) await apps[who].cloud.pullCloud(ID);
      else if (roll < 0.95) void apps[who].cloud.pullCloud(ID); // and keep studying meanwhile
      else apps[who] = await open(apps[who].storage, server.send);
    }
    await settle(server, apps);
    const [a, b, c] = apps.map(view);
    assert.deepEqual(a, b, 'seed ' + seed);
    assert.deepEqual(b, c, 'seed ' + seed);
    assert.deepEqual(['か', 'き', 'く'].map((k) => a.count[k] || 0), given, 'seed ' + seed);
    assert.equal(server.api.db()[ID].student.name, a.name);
  }
});

test('the cloud is contacted when the app opens and when it closes, and never in between', async () => {
  const server = cloudServer();
  const RealDate = Date, realNow = Date.now;
  let offset = 0;
  const clock = () => realNow() + offset;
  globalThis.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : [clock()])); } static now() { return clock(); } };
  const minutes = (n) => { offset += n * 60000; };
  const show = async (state) => {
    document.visibilityState = state;
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((resolve) => realTimeout(resolve, 5));
  };
  const took = () => server.net.log.splice(0);
  try {
    const phone = await first(server);
    await show('hidden');
    minutes(600);
    took();
    await show('visible');
    assert.deepEqual(took(), ['read ok'], 'opening looks once');
    phone.store.updateProgress(() => {});
    assert.equal(phone.cloud.cloudStatus(ID).state, 'saved', 'writing the same again is not new work');
    for (let i = 0; i < 90; i++) { answer(phone, 'あ'); minutes(1); }
    assert.deepEqual(took(), [], 'nothing while studying for 90 minutes');
    await show('hidden');
    assert.deepEqual(took(), ['save ok'], 'closing saves once');
    assert.equal(server.api.db()[ID].progress.stats['あ'].c, 90);
    for (let i = 0; i < 10; i++) { await show('visible'); await show('hidden'); }
    assert.deepEqual(took(), [], 'jumping between apps asks nothing');
    minutes(11);
    await show('visible');
    await show('hidden');
    assert.deepEqual(took(), ['read ok'], 'closing with nothing new sends nothing');

    // A dead server is not hammered, and the work goes out when it is back.
    let asked = 0;
    server.net.random = () => { asked++; return 0; };
    server.net.fail = 1;
    for (let i = 0; i < 100; i++) { answer(phone, 'い'); minutes(2); await show('hidden'); await show('visible'); }
    // three tries, then half an hour of rest
    assert.ok(asked <= 21, 'tries in 200 minutes: ' + asked);
    server.net.fail = 0;
    minutes(31);
    await show('visible');
    assert.equal(server.api.db()[ID].progress.stats['い'].c, 100);
  } finally { globalThis.Date = RealDate; document.visibilityState = 'visible'; }
});
