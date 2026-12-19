import { reduceAnim } from '../core/motion.js';
import { createLens } from './lens.js';

/**
 * @typedef {{
 *   kind: 'tab' | 'seg',
 *   c: HTMLElement,
 *   vert: boolean,
 *   id: number,
 *   x0: number,
 *   y0: number,
 *   x: number,
 *   y: number,
 *   lens: import('./lens.js').Lens | null,
 *   timer?: ReturnType<typeof setTimeout>,
 * }} DragState
 */

/** @type {DragState | null} */
let drag = null;
let dropClickUntil = 0;

document.addEventListener(
  'pointerdown',
  (e) => {
    if (e.button > 0) return;
    dropClickUntil = 0; /* a new press: its click counts */
    const t = /** @type {Element | null} */ (e.target);
    if (!t) return;
    const c = /** @type {HTMLElement | null} */ (t.closest('.seg, nav.tabs .in'));
    if (!c) return;
    const b = /** @type {HTMLButtonElement | null} */ (t.closest('button'));
    if (!b || !c.contains(b) || b.disabled) return;
    const kind = c.matches('nav.tabs .in') ? 'tab' : 'seg';
    const vert = c.offsetHeight > c.offsetWidth;
    /** @type {DragState} */
    const d = { kind, c, vert, id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, lens: null };
    if (kind === 'tab' && !reduceAnim()) {
      d.timer = setTimeout(() => {
        if (drag === d && !d.lens) d.lens = createLens(c, d.x, d.y);
      }, vert ? 200 : 110); /* the upright bar opens to show its names, so a quick tap must not start it */
    }
    drag = d;
  },
  true,
);

document.addEventListener('pointermove', (e) => {
  const d = drag;
  if (!d || e.pointerId !== d.id) return;
  d.x = e.clientX;
  d.y = e.clientY;
  if (!d.lens) {
    const dx = Math.abs(e.clientX - d.x0);
    const dy = Math.abs(e.clientY - d.y0);
    const primary = d.vert ? dy : dx;
    const cross = d.vert ? dx : dy;
    if (d.kind === 'seg' && cross > primary && cross >= 6) {
      drag = null;
      return;
    }
    if (primary >= 6) d.lens = createLens(d.c, e.clientX, e.clientY);
  }
  if (d.lens) d.lens.move(e.clientX, e.clientY);
});

document.addEventListener(
  'click',
  (e) => {
    if (!e.isTrusted || performance.now() > dropClickUntil) return;
    if (e.target instanceof Element && e.target.closest('nav.tabs')) {
      e.stopPropagation();
      e.preventDefault();
    }
  },
  true,
);

/** @param {PointerEvent} e @param {boolean} cancel */
const end = (e, cancel) => {
  const d = drag;
  if (!d || e.pointerId !== d.id) return;
  drag = null;
  clearTimeout(d.timer);
  if (!d.lens) return;
  const chosen = d.lens.release(e.clientX, e.clientY, cancel);
  if (d.kind === 'tab' && d.vert) {
    /* the upright bar grew while it was held, so another tab may now be under the finger: the browser's own click is dropped and
       the tab the lens showed is opened */
    dropClickUntil = performance.now() + 400;
    if (!cancel && chosen) chosen.click();
    return;
  }
  if (
    !cancel &&
    chosen &&
    chosen.getAttribute('aria-selected') !== 'true' &&
    chosen.getAttribute('aria-pressed') !== 'true'
  ) {
    chosen.click();
  }
};

/* belt and braces for iOS: prevent page scroll on tab bar or once a .seg lens is active */
document.addEventListener(
  'touchmove',
  (e) => {
    if (drag && (drag.kind === 'tab' || drag.lens) && e.cancelable) e.preventDefault();
  },
  { passive: false, capture: true },
);
document.addEventListener('pointerup', (e) => end(e, false), true);
document.addEventListener('pointercancel', (e) => end(e, true), true);
