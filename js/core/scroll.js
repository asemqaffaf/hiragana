/* What scrolls. In a browser it is the page. In the app installed on an iPhone or iPad the page itself never moves and <body> scrolls inside it
   (html.app-scroll, set in index.html, css/ios.css): after the screen turns, iOS can stop holding fixed parts in place while the page
   scrolls, and the tab bar then slides up with the content. With a page that cannot scroll there is nothing to slide with. */
const root = document.documentElement;
const inside = root.classList.contains('app-scroll');

export const scrollPos = () => (inside ? document.body.scrollTop : window.scrollY);
export const scrollMax = () =>
  Math.max(0, inside ? document.body.scrollHeight - document.body.clientHeight : root.scrollHeight - window.innerHeight);
/** @param {number} top @param {boolean} [smooth] */
export const scrollToPos = (top, smooth = false) =>
  (inside ? document.body : window).scrollTo({ top, left: 0, behavior: smooth ? 'smooth' : 'auto' });
/** @param {() => void} fn */
export const onScroll = (fn) => (inside ? document.body : window).addEventListener('scroll', fn, { passive: true });

if (inside) {
  /* Turning the screen or closing the keyboard can leave iOS showing the page a little lower than its start. */
  const settle = () => {
    const typing = document.activeElement instanceof HTMLElement && document.activeElement.matches('input:not([type=checkbox]):not([type=radio]),textarea');
    if (!typing && (window.scrollY || window.scrollX)) window.scrollTo(0, 0);
  };
  const soon = () => { settle(); setTimeout(settle, 350); setTimeout(settle, 1000); };
  for (const name of ['resize', 'orientationchange', 'pageshow']) window.addEventListener(name, soon);
  document.addEventListener('focusout', soon);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') soon(); });
  window.visualViewport?.addEventListener('resize', soon);
}
