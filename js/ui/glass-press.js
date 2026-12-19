/* The Back button answers a finger the way iOS 26 glass does: it swells, lights up where it is touched, leans and stretches
   toward the finger like gel, then springs back. The look and the springs are in wide.css; this only says where the finger is. */
import { reduceAnim } from '../core/motion.js';
import { must } from '../util.js';

const btn = must('#backBtn'),
  MAX = 7; /* how far the glass can lean, in px */
/** @type {number | null} */
let finger = null;
let cx = 0,
  cy = 0;

/** @param {PointerEvent} e */
function follow(e) {
  const dx = e.clientX - cx,
    dy = e.clientY - cy,
    d = Math.hypot(dx, dy),
    lean = MAX * (1 - Math.exp(-d / 60)), /* gives less the further it is pulled */
    half = btn.offsetWidth / 2,
    s = btn.style;
  s.setProperty('--gx', half + dx + 'px');
  s.setProperty('--gy', half + dy + 'px');
  s.setProperty('--lx', (d ? (dx / d) * lean : 0).toFixed(2) + 'px');
  s.setProperty('--ly', (d ? (dy / d) * lean : 0).toFixed(2) + 'px');
  s.setProperty('--la', d ? Math.atan2(dy, dx).toFixed(3) + 'rad' : '0rad');
  s.setProperty('--ls', ((lean / MAX) * 0.12).toFixed(3));
}
btn.addEventListener('pointerdown', (e) => {
  if (reduceAnim() || e.button) return;
  const r = btn.getBoundingClientRect();
  finger = e.pointerId;
  cx = r.left + r.width / 2;
  cy = r.top + r.height / 2;
  follow(e);
  btn.classList.add('held');
});
addEventListener('pointermove', (e) => {
  if (e.pointerId === finger) follow(e);
});
/** @param {PointerEvent} e */
const release = (e) => {
  if (e.pointerId !== finger) return;
  finger = null;
  btn.classList.remove('held');
  ['--lx', '--ly', '--ls'].forEach((v) => btn.style.removeProperty(v)); /* the angle stays, so it springs back along the pull */
};
addEventListener('pointerup', release);
addEventListener('pointercancel', release);
