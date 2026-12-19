/* iPhone Duo open and held sideways: the app is laid out as an open book, with the fold as its spine (css/book.css). Most screens only
   need CSS for that. Today also changes what it shows (the curriculum on one page, a lesson on the other), so it asks here. */
const mq = matchMedia('(min-width:760px) and (max-width:1100px) and (min-height:500px) and (orientation:landscape)');
export const isSpread = () => mq.matches;
/** @param {() => void} fn called when the book opens or closes */
export const onSpread = (fn) => mq.addEventListener('change', fn);
