// Moving between screens (PANT-3424): the new screen fades in over the old one and the mark in the menu slides to
// its new place, through the browser's own view transitions (`src/styles/motion.css`). Where the browser has none,
// or the person asked for less motion, or the page is only being redirected, the screen changes at once.
import { flushSync } from 'react-dom';
import type { AroundNavHandler } from 'wouter';

const STILL = '(prefers-reduced-motion: reduce)';

export const aroundNav: AroundNavHandler = (navigate, to, options) => {
  const start = document.startViewTransition?.bind(document);
  if (!start || options?.replace || document.visibilityState !== 'visible' || window.matchMedia?.(STILL).matches) {
    navigate(to, options);
    return;
  }
  const transition = start(() => flushSync(() => navigate(to, options)));
  // A second press while the first still runs skips it; that is not an error.
  transition.ready?.catch(() => undefined);
  transition.finished?.catch(() => undefined);
};
