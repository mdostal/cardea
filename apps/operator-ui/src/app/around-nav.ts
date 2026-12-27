// Moving between screens (PANT-3424): the new screen fades in over the old one and the mark in the menu slides to
// its new place, through the browser's own view transitions (`src/styles/motion.css`). Where the browser has none,
// or the person asked for less motion, or the page is only being redirected, the screen changes at once.
import { flushSync } from 'react-dom';
import type { AroundNavHandler } from 'wouter';

const STILL = '(prefers-reduced-motion: reduce)';

function toTop() {
  document.documentElement.scrollTop = 0;
  // While a live call is controlled the screen scrolls by itself, inside the frame.
  const main = document.getElementById('main');
  if (main) main.scrollTop = 0;
}

export const aroundNav: AroundNavHandler = (navigate, to, options) => {
  const start = document.startViewTransition?.bind(document);
  const before = window.location.pathname;
  // A page that was gone to starts at its top; Back and Forward keep the place the browser remembers.
  const go = () => {
    navigate(to, options);
    if (!options?.replace && window.location.pathname !== before && !window.location.hash) toTop();
  };
  if (!start || options?.replace || document.visibilityState !== 'visible' || window.matchMedia?.(STILL).matches) {
    go();
    return;
  }
  const transition = start(() => flushSync(go));
  // A second press while the first still runs skips it; that is not an error.
  transition.ready?.catch(() => undefined);
  transition.finished?.catch(() => undefined);
};
