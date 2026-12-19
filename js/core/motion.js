import {$, $$} from '../util.js';
import { sideColumn } from '../ui/side-column.js';

/* ---------- motion ---------- */
export const reduceAnim = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };
/** @type {ReturnType<typeof setTimeout> | undefined} */
let enterTimer;
let firstTab = true;
/* A copy of the page that is being left, fixed where it was on screen. The new page slides over it (push) or
   it slides away to reveal the new page (back), the way iOS navigation works. Plain DOM, no View Transitions,
   so the page underneath is already updated when showTab returns. */
/**
 * @param {HTMLElement | null} el the page being left
 * @param {import('../../types/app').ShowTabOptions} opts
 * @returns {HTMLElement | null}
 */
export function pageSnapshot(el, opts) {
  if (!el || el.hidden || reduceAnim() || opts.initial || opts.root) return null;
  if (/test/.test(location.hash) && !window.__hiraSnap) return null; /* the test pages look for one copy of each element */
  const r = el.getBoundingClientRect(); if (r.height < 40 || r.bottom < 0) return null;
  /* the slide copies the old page beside the new one, so it only works when a page fills the screen (a phone); on a wide window the copy would show next to the page */
  if (r.width < innerWidth - sideColumn() - 40) return null;
  const c = /** @type {HTMLElement} */ (el.cloneNode(true));
  c.removeAttribute('id'); $$('[id]', c).forEach(n => n.removeAttribute('id')); $$('[for]', c).forEach(n => n.removeAttribute('for'));
  c.className = 'pagesnap' + (opts.fromHistory ? ' pop' : ' push'); c.hidden = false; c.inert = true; c.setAttribute('aria-hidden', 'true');
  c.style.cssText = 'left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + Math.max(0, Math.min(r.height, innerHeight - r.top)) + 'px';
  ['--tab-top', '--flow'].forEach((v) => c.style.setProperty(v, getComputedStyle(el).getPropertyValue(v))); /* keeps the copy laid out as the page was */
  document.body.appendChild(c);
  c.addEventListener('animationend', (e) => { if (e.target === c) c.remove(); });
  setTimeout(() => c.remove(), 700);
  return c;
}
/**
 * @param {import('../../types/app').TabName} name
 * @param {import('../../types/app').ShowTabOptions} opts
 * @param {import('../../types/app').TabName} prevTab
 * @param {HTMLElement | null} snap
 */
export function enterAnim(name, opts, prevTab, snap) {
  const el = $('#tab-' + name); if (!el) return;
  const first = firstTab; firstTab = false;
  if (reduceAnim() || (name === prevTab && !first && !opts.fromHistory)) return;
  el.classList.remove('enter', 'rev', 'first', 'slide', 'push', 'pop'); void el.offsetWidth;
  /* give map and calendar cells their wave order */
  $$('.cmap, .cal', el).forEach(g => Array.from(g.children).forEach((c, i) => /** @type {HTMLElement} */ (c).style.setProperty('--i', String(Math.min(i, 40)))));
  el.classList.add('enter'); if (opts.fromHistory) el.classList.add('rev'); if (first || opts.initial) el.classList.add('first');
  if (snap) {
    el.classList.add('slide', opts.fromHistory ? 'pop' : 'push');
    /* the old page's copy starts where the new page starts, so it never covers the top bar or the gap under it */
    const cut = el.getBoundingClientRect().top - parseFloat(snap.style.top || '0');
    if (cut > 0) snap.style.clipPath = 'inset(' + cut + 'px 0 0 0)';
  }
  if (name === 'progress') countUp(el);
  clearTimeout(enterTimer);
  enterTimer = setTimeout(() => $$('.tab.enter').forEach(x => x.classList.remove('enter', 'rev', 'first', 'slide', 'push', 'pop')), 1900);
}
/** @param {HTMLElement} root */
function countUp(root) {
  $$('.pstat b', root).forEach(b => {
    const m = /^(\d+)(%?)$/.exec((b.textContent || '').trim()); if (!m) return;
    const to = +m[1], suf = m[2], t0 = performance.now(), dur = 800;
    if (!to) return;
    /** @param {number} now */ const step = now => { const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3); b.textContent = String(Math.round(to * e)) + suf; if (k < 1) requestAnimationFrame(step); else b.textContent = to + suf; };
    b.textContent = '0' + suf; requestAnimationFrame(step);
  });
}
/* restart a one-shot animation class on an element (next question, next card) */
/** @param {HTMLElement | null} el @param {string} cls */
export function replay(el, cls) { if (!el || reduceAnim()) return; el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); }
