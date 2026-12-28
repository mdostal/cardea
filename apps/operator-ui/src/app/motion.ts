// Motion that needs a script (PANT-3618): a sheet that goes back before it is removed, a count that pops when it goes
// up, a loading line held back so a quick answer draws none. The look itself is in `styles/motion.css`; this part only
// says when. Everything here asks first whether the person wants motion: with less motion asked, or a browser that
// cannot say, nothing waits for an animation and nothing is marked to move.
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';

/** True only when the browser says the person has not asked for less motion. */
export function wantsMotion(): boolean {
  return (
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches === true
  );
}

/** How long a loading line is held back: an answer within this draws none. */
export const HOLD_BACK_MS = 150;

/** False for the first `ms`, then true; for a loading line that only shows when the answer is slow. */
export function useHeldBack(ms = HOLD_BACK_MS): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), ms);
    return () => clearTimeout(timer);
  }, [ms]);
  return shown;
}

/**
 * A number that changes each time `count` goes up, and stays when it goes down or holds: used as a `key` with a pop
 * class, so the pop plays once per rise. `ready` says the count is known: the first known value is where it starts,
 * so the count arriving when the app opens is not a rise.
 */
export function useRise(count: number, ready = true): number {
  const last = useRef<number | null>(null);
  const [rises, setRises] = useState(0);
  useEffect(() => {
    if (!ready) {
      last.current = null;
      return;
    }
    if (last.current !== null && count > last.current) setRises((n) => n + 1);
    last.current = count;
  }, [count, ready]);
  return rises;
}

/** The longest a leaving animation is waited for, in case its end is never reported. */
const LEAVE_MAX_MS = 400;

/**
 * Plays a dialog's way back, then runs `then`. The dialog gets `data-leaving` (the CSS plays the opening in reverse)
 * and becomes inert, so a second press during the way back does nothing. With less motion asked, `then` runs at once.
 */
export function useLeave(ref: RefObject<HTMLElement | null>): (then: () => void) => void {
  const leaving = useRef(false);
  return useCallback(
    (then: () => void) => {
      if (leaving.current) return;
      const element = ref.current;
      if (!element || !wantsMotion()) {
        then();
        return;
      }
      leaving.current = true;
      element.setAttribute('data-leaving', '');
      element.inert = true;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        element.removeEventListener('animationend', onEnd);
        then();
      };
      const onEnd = (event: AnimationEvent) => {
        if (event.target === element) finish();
      };
      element.addEventListener('animationend', onEnd);
      const timer = setTimeout(finish, LEAVE_MAX_MS);
    },
    [ref],
  );
}
