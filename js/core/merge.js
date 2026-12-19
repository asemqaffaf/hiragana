import { isObject } from '../util.js';
import { LETTERS } from './store.js';

/** Stable text for comparing two plain values regardless of key order. @param {unknown} value */
export const canon = (value) =>
  JSON.stringify(value, (_key, x) =>
    isObject(x) && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x,
  );

/** @template {string} K @template T
 * @param {Partial<Record<K, T>>} a @param {Partial<Record<K, T>>} b @param {(x: T, y: T) => T} pick
 * @returns {Partial<Record<K, T>>}
 */
function mergeMap(a, b, pick) {
  /** @type {Partial<Record<K, T>>} */
  const out = { ...a };
  for (const key of /** @type {K[]} */ (Object.keys(b))) {
    const x = a[key];
    const y = /** @type {T} */ (b[key]);
    out[key] = x === undefined ? y : pick(x, y);
  }
  return out;
}
/** Like mergeMap, for entries a learner can also change back or remove. With the copy both devices last agreed on (`base`), the side
 * that changed an entry since then decides, so undoing something is not undone by the other device.
 * @template T
 * @param {Partial<Record<string, T>>} a @param {Partial<Record<string, T>>} b @param {Partial<Record<string, T>> | undefined} base
 * @param {(x: T, y: T) => T} pick
 * @returns {Partial<Record<string, T>>}
 */
function mergeEdits(a, b, base, pick) {
  if (!base) return mergeMap(a, b, pick);
  /** @type {Partial<Record<string, T>>} */
  const out = {};
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[key], y = b[key], was = canon(base[key]);
    const value = canon(x) === was ? y : canon(y) === was ? x : x === undefined ? y : y === undefined ? x : pick(x, y);
    if (value !== undefined) out[key] = value;
  }
  return out;
}
/** @param {number} x @param {number} y */
const larger = (x, y) => Math.max(x, y);
/** @param {string} x @param {string} y */
const earlier = (x, y) => (x <= y ? x : y);
/** Both lists without repeats, in a fixed order so every device ends up with the same list. @param {string[]} x @param {string[]} y */
const union = (x, y) => {
  const rank = (/** @type {string} */ item) => LETTERS().indexOf(item);
  return Array.from(new Set([...x, ...y])).sort((p, q) => rank(p) - rank(q) || (p < q ? -1 : p > q ? 1 : 0));
};

/**
 * Combines two normalized progress records from different devices without losing either side's work.
 * Progress only grows (attempts, days studied, letters met), so each field keeps the larger or earlier value.
 * The result does not depend on argument order, so every device converges on the same record.
 * @param {import('../../types/app').Progress} a
 * @param {import('../../types/app').Progress} b
 * @param {import('../../types/app').Progress} [last] the copy both sides last agreed on, when known
 * @returns {import('../../types/app').Progress}
 */
export function mergeProgress(a, b, last) {
  // A reset is deliberate: whatever was saved before it, on any device, is dropped rather than merged back in.
  if (a.reset !== b.reset) return a.reset > b.reset ? a : b;
  const base = last && last.reset === a.reset ? last : undefined;
  const newer = a.updated >= b.updated ? a : b;
  /** @type {Partial<Record<string, import('../../types/app').LessonProgress>>} */
  const les = { ...a.les };
  for (const [day, y] of Object.entries(b.les)) {
    const x = a.les[day], was = base?.les[day];
    if (!y) continue;
    les[day] = x ? mergeLesson(x, y, was) : y;
  }
  /** @param {import('../../types/app').LessonProgress} x @param {import('../../types/app').LessonProgress} y @param {import('../../types/app').LessonProgress} [was] */
  function mergeLesson(x, y, was) {
    const writing = mergeEdits(x.writing || {}, y.writing || {}, was && (was.writing || {}), (p, q) => (q.completed > p.completed ? q : p));
    return {
      m: union(x.m, y.m),
      // A letter sent back for more practice on one device leaves the list on the other too.
      w: union(x.w, y.w).filter((kana) => !was?.w.includes(kana) || (x.w.includes(kana) && y.w.includes(kana))),
      q: Math.max(x.q, y.q),
      r: x.r || y.r,
      d: union(x.d, y.d),
      dd: x.dd || y.dd,
      ...(Object.keys(writing).length ? { writing } : {}),
    };
  }
  // The resume marker is a pointer, not progress: keep the one from the device used most recently.
  for (const day of Object.keys(les)) {
    const marker = newer.les[day]?.writingResume || (newer === a ? b : a).les[day]?.writingResume;
    const entry = les[day];
    if (marker && entry) entry.writingResume = marker;
  }
  const rounds = [...a.rounds, ...b.rounds]
    .filter((round, i, all) => all.findIndex((other) => canon(other) === canon(round)) === i)
    .sort((x, y) => (x.d < y.d ? -1 : x.d > y.d ? 1 : 0))
    .slice(-50);
  return {
    v: 1,
    start: a.start === base?.start ? b.start : b.start === base?.start ? a.start : earlier(a.start, b.start),
    done: mergeEdits(a.done, b.done, base?.done, earlier),
    stats: mergeMap(a.stats, b.stats, (x, y) => {
      // More attempts means newer; a tie goes to the higher mastery step, then to a fixed order.
      const order = x.c + x.w - (y.c + y.w) || x.b - y.b || (canon(x) < canon(y) ? -1 : 1);
      return order >= 0 ? x : y;
    }),
    ws: mergeMap(a.ws, b.ws, (x, y) => ({ n: larger(x.n, y.n), p: larger(x.p, y.p) })),
    act: mergeMap(a.act, b.act, larger),
    heard: mergeMap(a.heard, b.heard, larger),
    cl: mergeEdits(a.cl, b.cl, base?.cl, earlier),
    time: mergeMap(a.time, b.time, larger),
    mix: mergeMap(a.mix, b.mix, larger),
    les,
    badges: mergeMap(a.badges, b.badges, earlier),
    rounds,
    updated: larger(a.updated, b.updated),
    reset: a.reset,
  };
}

/** The profile fields that travel between devices. The photo and the last-opened time stay on each one. */
const PROFILE = /** @type {const} */ (['name', 'color', 'created', 'lang', 'age', 'native', 'jlevel', 'rate', 'theme', 'goal', 'av']);
/** A student without what never leaves this device. @param {import('../../types/app').Student} student @returns {import('../../types/app').Student} */
export const sharedProfile = (student) => ({ ...student, last: 0, av: { ...student.av, img: '' } });
/**
 * Each profile field comes from whichever device changed it since they last agreed; this device wins if both did.
 * Without an agreed copy, `preferLocal` says whose profile to keep.
 * @param {import('../../types/app').Student} local @param {import('../../types/app').Student} remote
 * @param {import('../../types/app').Student | undefined} base @param {boolean} preferLocal
 * @returns {import('../../types/app').Student}
 */
export function mergeProfile(local, remote, base, preferLocal) {
  const mine = sharedProfile(local), theirs = sharedProfile(remote), was = base && sharedProfile(base);
  const out = { ...mine };
  for (const field of PROFILE) {
    const keepMine = was ? canon(mine[field]) !== canon(was[field]) : preferLocal;
    if (!keepMine) Object.assign(out, { [field]: theirs[field] });
  }
  return out;
}
