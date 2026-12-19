/* The iOS 26 tab bar "lens". Press the bar and the selected pill lifts into a piece of glass that follows the finger on a
   spring, stretches with its speed like a drop of water, and magnifies the icons under it. On release it settles onto the
   nearest tab. The magnifier is a clipped window onto a second, scaled copy of the bar, so it needs no SVG filter and looks
   the same in Safari. Pure DOM and transforms; the physics is a damped spring run once per frame. */
import { reduceAnim } from '../core/motion.js';

const MAG = 1.12;                /* magnification inside the lens */
const K = 380, C = 26;           /* position spring: slightly underdamped, so it overshoots and settles */
const KL = 300, CL = 21;         /* lift spring: the lens grows out of the pill with a small pop */
const KE = 330, CE = 25;         /* the upright bar opening to show its names: passes its size slightly, then settles */
const CATCH = 60;                /* px the finger travels before the lens sits exactly under it (see aim) */
/** The lens still at work on each bar, so a new press can take over from it. @type {WeakMap<HTMLElement, () => void>} */
const working = new WeakMap();

/** @param {number} v @param {number} a @param {number} b */
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
/** A pointer x position in the bar's own (unscaled) pixels. @param {HTMLElement} c @param {number} clientX */
export const toLocal = (c, clientX) => { const r = c.getBoundingClientRect(); return (clientX - r.left) / (r.width / (c.offsetWidth || 1)); };
/** A pointer y position in the bar's own (unscaled) pixels. @param {HTMLElement} c @param {number} clientY */
export const toLocalY = (c, clientY) => { const r = c.getBoundingClientRect(); return (clientY - r.top) / (r.height / (c.offsetHeight || 1)); };

/**
 * @typedef {object} Lens
 * @property {(clientX: number, clientY?: number) => void} move
 * @property {(clientX: number, clientY?: number, cancel?: boolean) => HTMLButtonElement | null} release the tab to settle on
 * @property {() => void} abort
 */
/**
 * @param {HTMLElement} c the tab bar
 * @param {number} clientX
 * @param {number} [clientY]
 * @returns {Lens | null}
 */
export function createLens(c, clientX, clientY = 0) {
  const items = /** @type {HTMLButtonElement[]} */ (Array.from(c.querySelectorAll(':scope > button'))).filter(b => !b.disabled && b.offsetWidth);
  if (!items.length) return null;
  working.get(c)?.();
  const vert = c.offsetHeight > c.offsetWidth;
  /* folded iPhone Duo: the upright, icon-only bar opens while it is held. --e goes from 0 (icons) to 1 (names, wider); wide.css does the rest */
  const bar = vert && document.documentElement.classList.contains('side-col') ? /** @type {HTMLElement | null} */ (c.closest('nav.tabs')) : null;
  const back = bar && document.getElementById('backBar'); /* it stands on top of the bar, so it moves with it */
  const sel = items.find(b => b.getAttribute('aria-selected') === 'true' || b.getAttribute('aria-pressed') === 'true') || items[0];
  /** @param {HTMLElement} b */
  const centre = b => vert ? b.offsetTop + b.offsetHeight / 2 : b.offsetLeft + b.offsetWidth / 2;
  /** @param {number} p */
  const nearest = p => items.reduce((a, b) => Math.abs(p - centre(b)) < Math.abs(p - centre(a)) ? b : a);
  /** @param {number} x @param {number} y */
  const toAxis = (x, y) => vert ? toLocalY(c, y) : toLocal(c, x);
  /* the bar can change size while it is held, so it is measured on every frame: first = centre of the first tab, step = distance between tabs */
  const measure = () => {
    const first = centre(items[0]), last = centre(items[items.length - 1]);
    return {itemW: sel.offsetWidth, itemH: sel.offsetHeight, cw: c.offsetWidth, ch: c.offsetHeight, first, step: (last - first) / Math.max(1, items.length - 1) || 1,
      fixedX: sel.offsetLeft + sel.offsetWidth / 2, fixedY: sel.offsetTop + sel.offsetHeight / 2};
  };
  let g = measure();

  const lens = document.createElement('div'), inner = /** @type {HTMLElement} */ (c.cloneNode(true));
  lens.className = 'lens'; lens.setAttribute('aria-hidden', 'true');
  inner.querySelectorAll('.thumb, .lens').forEach(n => n.remove());
  inner.removeAttribute('id'); inner.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
  inner.classList.remove('has-thumb', 'dragging', 'lensing'); inner.classList.add('lensin'); inner.inert = true;
  inner.querySelectorAll('button').forEach(b => { b.removeAttribute('aria-selected'); b.removeAttribute('aria-pressed'); b.tabIndex = -1; });
  Object.assign(inner.style, {position: 'absolute', left: '0', top: '0', margin: '0', width: g.cw + 'px', height: g.ch + 'px', maxWidth: 'none', transformOrigin: '0 0'});
  const copies = Array.from(inner.querySelectorAll(':scope > button')).filter((b, i) => items[i]);
  lens.appendChild(inner); c.appendChild(lens); c.classList.add('lensing', 'swell');

  const S = {x: centre(sel), v: 0, L: 0, vL: 0, tx: centre(sel), Lt: 1, released: false, done: false, on: -1, last: performance.now(), raf: 0,
    e: bar ? parseFloat(bar.style.getPropertyValue('--e')) || 0 : 0, ve: 0, et: bar ? 1 : 0, px: clientX, py: clientY};
  /** @type {HTMLButtonElement | null} */
  let target = null;
  /** @param {number} p */
  const limit = p => { const span = vert ? g.ch : g.cw, item = vert ? g.itemH : g.itemW; return clamp(p, item / 2 - 6, span - item / 2 + 6); };
  /** The tab a point is over, as a number that runs smoothly from the first tab (0) to the last. @param {number} x @param {number} y */
  const over = (x, y) => (toAxis(x, y) - g.first) / g.step;
  const began = over(clientX, clientY);
  /* Where the lens should be. When the bar opens, the tabs move up from under the finger. The tab that was pressed stays the chosen one,
     and as the finger moves the lens catches up until it is right under it. */
  const aim = () => {
    const gone = Math.hypot(S.px - clientX, S.py - clientY), slip = began - over(clientX, clientY);
    return limit(g.first + (over(S.px, S.py) + slip * Math.max(0, 1 - gone / CATCH)) * g.step);
  };

  /** @param {number} now */
  const frame = now => {
    const dt = Math.min(0.032, (now - S.last) / 1000) || 0.016; S.last = now;
    if (bar) {
      S.ve += (-KE * (S.e - S.et) - CE * S.ve) * dt; S.e += S.ve * dt;
      if (reduceAnim()) { S.e = S.et; S.ve = 0; }
      const e = Math.max(0, S.e).toFixed(4);
      bar.style.setProperty('--e', e); back?.style.setProperty('--e', e);
      const was = g; g = measure();
      S.x = g.first + (S.x - was.first) / was.step * g.step; /* the same place on the bar at its new size */
      inner.style.width = g.cw + 'px'; inner.style.height = g.ch + 'px';
    }
    const {itemW, itemH, cw, ch, fixedX, fixedY} = g;
    S.tx = target ? centre(target) : aim();
    S.v += (-K * (S.x - S.tx) - C * S.v) * dt; S.x += S.v * dt;
    S.vL += (-KL * (S.L - S.Lt) - CL * S.vL) * dt; S.L += S.vL * dt;
    const l = clamp(S.L, 0, 1.12), l1 = Math.min(l, 1), speed = Math.abs(S.v);
    const w = vert
      ? itemW * (1 + (.2 - .12 * Math.min(1, Math.max(0, S.e))) * l) - Math.min(speed / 110, 7) * l1
      : itemW * (1 + .1 * l) + Math.min(speed / 10, 56) * l1;
    const h = vert
      ? itemH * (1 + .1 * l) + Math.min(speed / 10, 56) * l1
      : itemH * (1 + .2 * l) - Math.min(speed / 110, 7) * l1;
    const cx = vert ? fixedX : clamp(S.x, w / 2 - 12, cw - w / 2 + 12);
    const cy = vert ? clamp(S.x, h / 2 - 12, ch - h / 2 + 12) : fixedY;
    const lx = cx - w / 2, ly = cy - h / 2, M = 1 + (MAG - 1) * l;
    const a = Math.min(1, l * 1.7);
    lens.style.cssText = 'width:' + w + 'px;height:' + h + 'px;opacity:' + a + ';transform:translate3d(' + lx + 'px,' + ly + 'px,0)';
    inner.style.transform = 'translate(' + (-lx + cx - M * cx) + 'px,' + (-ly + cy - M * cy) + 'px) scale(' + M + ')';
    c.style.setProperty('--thumb-o', String(1 - a)); c.style.setProperty('--lens-a', String(a));
    const i = items.indexOf(nearest(vert ? cy : cx)); if (i !== S.on) { S.on = i; copies.forEach((b, j) => b.classList.toggle('on', j === i)); items.forEach((b, j) => b.classList.toggle('lensunder', j === i)); }
    if (S.released && S.L < 0.015 && Math.abs(S.x - S.tx) < 0.35 && Math.abs(S.v) < 8 && Math.abs(S.vL) < 0.05 && S.e < 0.004) return end();
    S.raf = requestAnimationFrame(frame);
  };
  const end = () => { if (S.done) return; S.done = true; working.delete(c); if (bar && S.e < 0.004) { bar.style.removeProperty('--e'); back?.style.removeProperty('--e'); } items.forEach(b => b.classList.remove('lensunder')); cancelAnimationFrame(S.raf); lens.remove(); c.classList.remove('lensing', 'swell'); c.style.removeProperty('--thumb-o'); c.style.removeProperty('--lens-a'); };
  S.raf = requestAnimationFrame(frame);
  S.tx = aim();
  working.set(c, end);

  return {
    move(clientX, clientY = 0) { S.px = clientX; S.py = clientY; },
    /* lift the finger: settle on the nearest tab (or back on the one that was selected) and hand it back */
    release(clientX, clientY = 0, cancel = false) {
      if (S.done) return null;
      S.px = clientX; S.py = clientY;
      target = cancel ? sel : nearest(aim());
      S.released = true; S.Lt = 0; S.et = 0; c.classList.remove('swell');
      return target;
    },
    abort() { S.e = 0; end(); }
  };
}
