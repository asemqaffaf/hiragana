/* Cloud sync. This device is always the working copy: everything is saved here first, and the cloud copy follows.
   Nothing is queued. For each student the device keeps the copy it and the cloud last agreed on (`agreed`). Anything different from
   that is unsent work, however it came about, so a lost reply, a closed app or a failed save can never lose or repeat a change.
   When another device saved first, the agreed copy also shows which side changed what (see merge.js). */
import { SYNC_URL } from './cloud-config.js';
import {
  readAgreed, readCloudVersion, readPendingPassword, readSyncedAt, readSyncQueue, readSyncSecret,
  writeAgreed, writePendingPassword, writeSyncedAt, writeSyncQueue, writeSyncSecret,
} from './storage.js';
import { codePassword, passwordSecret, rememberPassword } from './passwords.js';
import { rememberLogin } from './remembered-login.js';
import {
  adoptStored, cleanStudent, isGuest, loadProgress, me, normalize, restoreStudent, state, students, subscribeProgress, subscribeStudents,
} from './store.js';
import { canon, mergeProfile, mergeProgress, sharedProfile } from './merge.js';
import { isObject } from '../util.js';

/** @typedef {import('../../types/app').Student} Student */
/** @typedef {import('../../types/app').Progress} Progress */
/** @typedef {{student: Student, progress: Progress}} Copy */
/** `sent` is a save whose reply has not arrived: if the cloud turns out to hold it, that is what both sides agree on.
 * @typedef {{version: string | null, copy?: Copy, sent?: Copy}} Agreed */
/** @typedef {'local' | 'pending' | 'saving' | 'saved' | 'offline' | 'error'} SyncState */
/** @typedef {{state: SyncState, error?: string, at?: number}} SyncStatus */

export const syncOn = SYNC_URL.startsWith('https://');
const validId = (/** @type {string} */ id) => /^[A-Za-z0-9_-]{1,64}$/.test(id) && !isGuest(id) &&
  !['__proto__', 'constructor', 'prototype'].includes(id);

/* Apps Script takes 1 to 3 seconds per request and allows 30 a minute per student, across all their devices. */
const QUIET = 2500; // wait this long after a change, so a burst of answers is one save
const SPACING = 15000; // and leave this long between automatic saves
const POLL = 20000; // look for other devices' changes this often while the app is in view
const TIMEOUT = 25000;
/** Problems that trying again cannot fix. Everything else is retried until it works. */
const NEEDS_PERSON = new Set(['not yours', 'locked', 'deleted', 'too large', 'bad record', 'bad id', 'bad secret', 'local storage']);

/** @type {Map<string, SyncStatus>} */
const statuses = new Map();
/** @type {Set<() => void>} */
const listeners = new Set();
/** @type {Set<(id: string) => void>} */
const appliedListeners = new Set();
/** Students with a problem only a person can solve: left alone until the Sync button, a new sign-in or a new launch. @type {Set<string>} */
const stopped = new Set();
/** Students deleted here whose cloud copy is still to be deleted. @type {Set<string>} */
const deletes = new Set();
/** Used when the browser refuses to store the agreed copy. @type {Map<string, Agreed>} */
const agreedInMemory = new Map();
/** Students with changes since their last save. @type {Set<string>} */
const touched = new Set();

let started = false;
/** One request at a time, in order. @type {Promise<void>} */
let line = Promise.resolve();
/** @type {{controller: AbortController, since: number} | undefined} */
let inFlight;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer;
let timerAt = 0;
let lastRun = 0;
let lastPull = 0;
/** Failed tries in a row, and when the next one may start. */
let failures = 0;
let notBefore = 0;

const savedQueue = readSyncQueue();
if (Array.isArray(savedQueue))
  for (const job of savedQueue)
    if (isObject(job) && job.action === 'delete' && typeof job.id === 'string' && validId(job.id)) deletes.add(job.id);
const saveDeletes = () => writeSyncQueue(Array.from(deletes, (id) => ({ id, action: 'delete' })));

/** @param {string} id @returns {SyncStatus} */
export function cloudStatus(id) {
  const time = readSyncedAt(id);
  return {
    ...(statuses.get(id) || { state: /** @type {SyncState} */ (syncOn ? 'pending' : 'local') }),
    at: typeof time === 'number' ? time : undefined,
  };
}
export const pendingCloudDeletes = () => deletes.size;
/** @param {() => void} listener */
export function subscribeCloud(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
/** Called after another device's changes have been brought into this student. @param {(id: string) => void} listener */
export function subscribeCloudApplied(listener) {
  appliedListeners.add(listener);
  return () => appliedListeners.delete(listener);
}
/** @param {string} id @param {SyncState} next @param {string} [error] */
function status(id, next, error) {
  statuses.set(id, { state: next, error });
  listeners.forEach((listener) => listener());
}
const messageOf = (/** @type {unknown} */ error) => (error instanceof Error ? error.message : 'network');

/** The first save claims the id; this secret is never placed in a URL. @param {string} id */
function secretFor(id) {
  const saved = readSyncSecret(id);
  if (typeof saved === 'string' && saved.length >= 16 && saved.length <= 256) return saved;
  const secret = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('');
  if (!writeSyncSecret(id, secret)) throw new Error('local storage');
  return secret;
}

/** Plain-text POST avoids preflight. Only a readable JSON answer counts as an answer.
 * @param {string} action @param {string} id @param {Record<string, unknown>} [data] @param {string} [credential]
 * @returns {Promise<Record<string, unknown>>}
 */
export async function requestCloud(action, id, data = {}, credential) {
  const body = JSON.stringify({ ...data, action, id, secret: credential || secretFor(id) });
  const bytes = new TextEncoder().encode(body).length;
  if (bytes > 200000) throw new Error('too large');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT);
  inFlight = { controller, since: Date.now() };
  try {
    const response = await fetch(SYNC_URL, {
      method: 'POST', mode: 'cors', credentials: 'omit', redirect: 'follow', cache: 'no-store',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body, signal: controller.signal,
      // Only a save sent while the app is closing needs to outlive the page.
      keepalive: document.visibilityState === 'hidden' && bytes < 60000,
    });
    if (!response.ok) throw new Error('network');
    let result;
    try { result = JSON.parse(await response.text()); }
    // Google answers with an error page now and then; the next try usually works.
    catch (error) { throw new Error(error instanceof SyntaxError ? 'deployment' : 'network'); }
    if (!isObject(result) || Array.isArray(result) || typeof result.ok !== 'boolean') throw new Error('deployment');
    if (!result.ok) throw new Error(typeof result.error === 'string' ? result.error : 'invalid');
    return result;
  } catch (error) {
    if (error instanceof TypeError || (error instanceof Error && error.name === 'AbortError')) throw new Error('network');
    throw error;
  } finally {
    clearTimeout(timeout);
    inFlight = undefined;
  }
}

/* ---------- what this device has, and what it last agreed on with the cloud ---------- */
/** @param {string} id @returns {Copy | null} */
function localCopy(id) {
  const student = students.list.find((p) => p.id === id);
  if (!student) return null;
  return {
    student: sharedProfile(cleanStudent(student)),
    progress: normalize(JSON.parse(JSON.stringify(students.current === id ? state : loadProgress(id)))),
  };
}
/** @param {unknown} copy @param {string} id @returns {Copy | null} */
function readCopy(copy, id) {
  if (!isObject(copy) || !isObject(copy.student) || copy.student.id !== id || typeof copy.student.name !== 'string' ||
      !copy.student.name.trim() || !isObject(copy.progress) || Array.isArray(copy.progress)) return null;
  return {
    student: sharedProfile(cleanStudent({ ...copy.student, id, name: copy.student.name })),
    progress: normalize(copy.progress),
  };
}
/** @param {string} id @returns {Agreed} */
function agreedCopy(id) {
  const held = agreedInMemory.get(id);
  if (held) return held;
  const saved = readAgreed(id);
  if (!isObject(saved)) return { version: null };
  const copy = readCopy(saved.copy, id);
  const sent = readCopy(saved.sent, id) || undefined;
  return copy && typeof saved.version === 'string' ? { version: saved.version, copy, sent } : { version: null, sent };
}
/** @param {string} id @param {Agreed} record */
function agree(id, record) {
  if (writeAgreed(id, record)) agreedInMemory.delete(id);
  else agreedInMemory.set(id, record);
}
/** The saved-at stamp alone is not a change worth sending. @param {Copy} a @param {Copy | null | undefined} b */
const same = (a, b) => !!b && canon({ ...a.student, p: { ...a.progress, updated: 0 } }) === canon({ ...b.student, p: { ...b.progress, updated: 0 } });
/** @param {string} id */
function hasUnsent(id) {
  const local = localCopy(id);
  return !!local && !same(local, agreedCopy(id).copy);
}

/* ---------- one student, one exchange ---------- */
/** Bring the cloud copy into this device. Runs without a pause, so nothing studied meanwhile can slip between. @param {string} id @param {Record<string, unknown>} result */
function bringIn(id, result) {
  const remote = readCopy(result, id);
  if (!remote || typeof result.savedAt !== 'string') throw new Error('invalid');
  const local = localCopy(id);
  if (!local) return;
  const version = result.savedAt;
  const agreed = agreedCopy(id);
  // Older than what this device already saw (a restored backup, or a slow disk): add to it, take nothing away.
  const older = !!agreed.version && version < agreed.version;
  const base = older ? undefined : agreed.sent && same(remote, agreed.sent) ? agreed.sent : agreed.copy;
  const merged = {
    student: mergeProfile(local.student, remote.student, base?.student, older || readCloudVersion(id) === version),
    progress: mergeProgress(local.progress, remote.progress, base?.progress),
  };
  const changed = !same(merged, local);
  // In this order: if the app dies in between, the next exchange simply does this again.
  if (changed) restoreStudent(merged.student, merged.progress);
  agree(id, { version, copy: remote });
  if (changed) appliedListeners.forEach((listener) => listener(id));
}

/** A profile can move to code-only sign-in on another device. The code is enough to follow it. @param {string} id @returns {Promise<boolean>} */
async function followCode(id) {
  const waiting = readPendingPassword(id);
  const next = typeof waiting === 'string' && waiting ? waiting : await passwordSecret(id, codePassword(id));
  if (next === readSyncSecret(id)) return false;
  try { await requestCloud('read', id, {}, next); }
  catch (error) {
    if (messageOf(error) === 'not yours') return false;
    throw error;
  }
  await rememberPassword(id, next);
  if (students.current === id) rememberLogin(id);
  return true;
}

/**
 * Make this device and the cloud hold the same copy. A save names the version it builds on, and the server refuses it if another
 * device saved since; so an accepted save also proves there was nothing to fetch.
 * @param {string} id @param {boolean} look ask the cloud even when there is nothing to send
 */
async function exchange(id, look) {
  // After a lost reply, or before replacing a password, first see what the cloud really holds.
  let mustRead = !!agreedCopy(id).sent || !!readPendingPassword(id);
  let followed = false;
  for (let step = 0; step < 8; step++) {
    const local = localCopy(id);
    if (!local || deletes.has(id)) return;
    const agreed = agreedCopy(id);
    const newSecret = readPendingPassword(id) || undefined;
    const clean = same(local, agreed.copy) && !newSecret;
    if (clean && !look && !mustRead) break;
    try {
      if (mustRead || clean) {
        const result = await requestCloud('read', id);
        bringIn(id, result);
        mustRead = look = false;
        continue;
      }
      touched.delete(id);
      agree(id, { ...agreed, sent: local });
      const result = await requestCloud(newSecret ? 'password' : 'save', id, {
        ...local, ...(newSecret ? { newSecret } : { base: agreed.version }),
      });
      if (typeof result.savedAt !== 'string') throw new Error('deployment');
      if (typeof newSecret === 'string') {
        writeSyncSecret(id, newSecret);
        writePendingPassword(id, null);
      }
      agree(id, { version: result.savedAt, copy: local });
      look = false;
      break;
    } catch (error) {
      const message = messageOf(error);
      if (message === 'conflict') mustRead = true;
      else if (message === 'not found') {
        // The cloud has no copy (yet, or any more): the next step creates it.
        agree(id, { version: null });
        mustRead = look = false;
      } else if (message === 'not yours' && !followed && await followCode(id)) followed = true;
      else throw error;
    }
  }
  if (hasUnsent(id)) touched.add(id);
  else touched.delete(id);
  writeSyncedAt(id, Date.now());
  status(id, touched.has(id) ? 'pending' : 'saved');
}

/* ---------- when to run ---------- */
/** @param {number} time run no later than this, unless a failure says to wait longer */
function wake(time) {
  if (!started) return;
  const at = Math.max(time, notBefore, Date.now());
  if (timer && timerAt <= at) return;
  clearTimeout(timer);
  timerAt = at;
  timer = setTimeout(() => {
    timer = undefined;
    void run();
  }, at - Date.now());
}
/** @param {string} message */
function failed(message) {
  failures++;
  const wait = message === 'rate limited' ? 61000 - (Date.now() % 60000) : Math.min(60000, 2000 * 2 ** Math.min(failures, 5));
  notBefore = Date.now() + wait * (0.85 + Math.random() * 0.3);
  wake(0);
}

/**
 * Everything waiting, one after another.
 * @param {{look?: string, all?: boolean}} [options] `look`: a student to check for other devices' changes; `all`: include students that are stopped
 * @returns {Promise<void>}
 */
function run({ look, all } = {}) {
  if (!syncOn) return Promise.resolve();
  const next = line.then(async () => {
    // Offline: wait for the connection to come back. The Sync button tries anyway, in case the browser is wrong about it.
    if (navigator.onLine === false && !all) {
      for (const id of touched) if (!stopped.has(id)) status(id, 'offline');
      return;
    }
    lastRun = Date.now();
    for (const id of deletes) {
      try { await requestCloud('delete', id); }
      catch (error) {
        const message = messageOf(error);
        if (!NEEDS_PERSON.has(message) || message === 'locked') { failed(message); continue; }
      }
      deletes.delete(id);
      saveDeletes();
      status(id, 'saved');
    }
    for (const id of new Set([...(look ? [look] : []), ...touched])) {
      if (stopped.has(id) && !all) continue;
      if (touched.has(id)) status(id, 'saving');
      try {
        await exchange(id, look === id);
        failures = 0;
        notBefore = 0;
      } catch (error) {
        const message = messageOf(error);
        if (students.list.some((p) => p.id === id) && hasUnsent(id)) touched.add(id);
        if (NEEDS_PERSON.has(message)) {
          stopped.add(id);
          status(id, 'error', message);
        } else {
          failed(message);
          // One failed try is normal on a phone. It is a problem worth showing when it keeps happening.
          status(id, navigator.onLine === false ? 'offline' : failures > 2 ? 'error' : touched.has(id) ? 'pending' : 'saved', message);
        }
      }
    }
    if (Array.from(touched).some((id) => !stopped.has(id))) wake(lastRun + SPACING);
  });
  line = next.catch(() => {});
  return line;
}

/** Something about this student changed here. @param {string} id */
export function queueCloudSave(id) {
  if (!syncOn || !validId(id) || deletes.has(id) || !students.list.some((p) => p.id === id)) return;
  touched.add(id);
  if (stopped.has(id)) return;
  if (statuses.get(id)?.state !== 'saving') status(id, navigator.onLine === false ? 'offline' : 'pending');
  wake(Math.max(Date.now() + QUIET, lastRun + SPACING));
}
/** Survives closing the app while offline. @param {string} id */
function queueDelete(id) {
  if (!syncOn || !validId(id)) return;
  touched.delete(id);
  stopped.delete(id);
  deletes.add(id);
  saveDeletes();
  status(id, 'pending');
  wake(0);
}

/** Send what is waiting now. */
export const flushCloud = () => run();
/** @param {string} id */
export async function saveCloudNow(id) {
  if (!validId(id)) return;
  stopped.delete(id);
  touched.add(id);
  await run({ all: true });
}
/** Bring in what other devices saved. @param {string} [id] */
export async function pullCloud(id = me()?.id) {
  if (!id || !validId(id) || stopped.has(id)) return;
  await run({ look: id });
}
/** The Sync button: both ways, at once, whatever happened before. @param {string} id */
export async function syncNow(id) {
  if (!validId(id)) return;
  stopped.delete(id);
  failures = 0;
  notBefore = 0;
  status(id, 'saving');
  await run({ look: id, all: true });
  // Something was studied, or a reply was lost, during the exchange.
  for (let i = 0; i < 2 && !stopped.has(id) && (touched.has(id) || failures); i++) await run({ look: id, all: true });
  if (failures && !stopped.has(id)) status(id, navigator.onLine === false ? 'offline' : 'error', statuses.get(id)?.error || 'network');
}

/** Try a request a person is waiting for up to three times. @template T @param {() => Promise<T>} request @returns {Promise<T>} */
async function persistently(request) {
  for (let attempt = 0; ; attempt++) {
    try { return await request(); }
    catch (error) {
      if (attempt === 2 || !['network', 'deployment', 'busy', 'storage', 'invalid'].includes(messageOf(error))) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1200 * (attempt + 1)));
    }
  }
}

/** Open a student's cloud copy with their code or password. A copy already on this device is combined with it, not replaced.
 * @param {string} id @param {string} password @returns {Promise<Copy>}
 */
export async function signInCloud(id, password) {
  if (!syncOn || !validId(id)) throw new Error('credentials');
  if (deletes.has(id)) throw new Error('pending');
  const secret = await passwordSecret(id, password);
  const result = await persistently(() => requestCloud('read', id, {}, secret));
  const remote = readCopy(result, id);
  if (!remote || typeof result.savedAt !== 'string') throw new Error('invalid');
  await rememberPassword(id, secret);
  stopped.delete(id);
  if (students.list.some((p) => p.id === id)) bringIn(id, result);
  else agree(id, { version: result.savedAt, copy: remote });
  return remote;
}

/** Set a new password with a one-time code from the teacher. Sign in afterwards to load the data.
 * @param {string} id @param {string} code @param {string} password
 */
export async function recoverCloud(id, code, password) {
  if (!syncOn || !validId(id) || deletes.has(id)) throw new Error(deletes.has(id) ? 'pending' : 'credentials');
  if (password.length < 10 || password.length > 256) throw new Error('length');
  await requestCloud('recover', id, { code: code.trim() }, await passwordSecret(id, password));
}

/** Check with the cloud now, unless this happened a moment ago or the app is out of view. @param {boolean} [force] */
export function pullSoon(force = false) {
  const student = me();
  if (!started || !syncOn || !student || !validId(student.id) || document.visibilityState === 'hidden') return;
  if (!force && (Date.now() - lastPull < 5000 || Date.now() < notBefore)) return;
  lastPull = Date.now();
  void pullCloud(student.id);
}

/** Called when a student is signed in or restored: look for their latest cloud copy right away. */
export function cloudSessionStarted() {
  const student = me();
  if (student) stopped.delete(student.id);
  failures = 0;
  notBefore = 0;
  pullSoon(true);
}

/** Subscribe once. */
export function startCloudSync() {
  if (!syncOn || started) return;
  started = true;
  subscribeProgress(() => {
    const student = me();
    if (student) queueCloudSave(student.id);
  });
  subscribeStudents(({ id, action }) => {
    if (action === 'delete') queueDelete(id);
    // Opening a student is announced as a change too; only a real one is worth sending.
    else if (hasUnsent(id)) queueCloudSave(id);
  });
  // Work a closed app did not get to send, for anyone on this device.
  for (const student of students.list)
    if (validId(student.id) && readSyncSecret(student.id) && hasUnsent(student.id)) touched.add(student.id);
  // Open twice in one browser: use what the other tab saved, so this one does not write its older copy over it.
  const otherTab = () => {
    const student = me();
    if (student && adoptStored()) appliedListeners.forEach((listener) => listener(student.id));
  };
  const back = () => {
    // iOS freezes a hidden app: a request that was under way may never finish.
    if (inFlight && Date.now() - inFlight.since > 8000) inFlight.controller.abort();
    failures = 0;
    notBefore = 0;
    otherTab();
    pullSoon();
  };
  window.addEventListener('storage', otherTab);
  window.addEventListener('online', () => { lastPull = 0; back(); if (touched.size || deletes.size) wake(0); });
  window.addEventListener('offline', () => { for (const id of touched) status(id, 'offline'); });
  window.addEventListener('pageshow', back);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') back();
    else if (touched.size) void run();
  });
  setInterval(() => pullSoon(), POLL);
  if (touched.size || deletes.size) wake(0);
}
