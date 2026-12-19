/* iPhone Duo, folded or open and sideways: iOS keeps a column on the right edge for the clock and camera and reports it as a safe-area inset.
   <html class="side-col"> is set while that column is there, so wide.css can stand Back and the tab bar in it, as iOS does.
   An element as wide as the inset is watched, because iOS can report the new inset after the resize event when folding. */
import { isSpread, onSpread } from './spread.js';

const root = document.documentElement,
  upright = matchMedia('(max-width:600px) and (orientation:portrait)'),
  probe = document.createElement('div');
probe.setAttribute('aria-hidden', 'true');
probe.style.cssText =
  'position:fixed;top:0;left:0;height:1px;width:env(safe-area-inset-right,0px);visibility:hidden;pointer-events:none';
document.body.appendChild(probe);
/** How wide the column is right now; 0 when there is none. */
export const sideColumn = () => (root.classList.contains('side-col') ? probe.offsetWidth : 0);
const update = () => root.classList.toggle('side-col', (upright.matches || isSpread()) && probe.offsetWidth >= 60);
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(update).observe(probe);
upright.addEventListener('change', update);
onSpread(update);
update();
