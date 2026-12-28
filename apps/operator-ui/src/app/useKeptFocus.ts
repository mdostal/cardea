// The focus is never lost (PANT-3620). When the control somebody just used goes away, because a change was decided,
// a question took its place or a step was finished, the browser drops the focus to the top of the document: a screen
// reader goes silent and the next Tab starts over. The focus then goes to the heading of the nearest part of the page
// that is still there, so the place is read out and Tab goes on from it.
import { useEffect } from 'react';

/** Long enough for a page, a question or a box to take the focus itself, which always wins. */
const WAIT_MS = 120;
const PARTS = 'section, article, form, [role="region"], main';

/** The heading of the nearest part that is still on the page, from the inside out. */
function nearest(places: readonly Element[]): HTMLElement | null {
  for (const place of places) {
    if (!place.isConnected || place.closest('[inert]') || !place.matches(PARTS)) continue;
    const title = place.querySelector<HTMLElement>('h1, h2, h3');
    if (title) return title;
  }
  return null;
}

export function useKeptFocus() {
  useEffect(() => {
    let last: { control: Element; places: Element[] } | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const lost = () => document.activeElement === null || document.activeElement === document.body;

    const took = (event: FocusEvent) => {
      const control = event.target;
      if (!(control instanceof Element) || !control.closest('#main')) {
        last = null;
        return;
      }
      const places: Element[] = [];
      for (let at = control.parentElement; at; at = at.parentElement) places.push(at);
      last = { control, places };
    };
    // A press on the bare page takes the focus away on purpose.
    const pressed = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        !event.target.closest('button, a, input, textarea, select, label, summary')
      )
        last = null;
    };
    const look = () => {
      if (!last || !lost()) return;
      const { control, places } = last;
      const gone = !control.isConnected || control.closest('[inert]') !== null;
      // Switched off while it works: it takes the focus back when it can be used again.
      if (!gone) {
        if (control instanceof HTMLElement && !control.matches(':disabled')) control.focus({ preventScroll: true });
        return;
      }
      const title = nearest(places);
      if (!title) return;
      if (!title.hasAttribute('tabindex')) title.tabIndex = -1;
      title.focus({ preventScroll: true });
    };
    const changed = new MutationObserver(() => {
      if (!last || !lost()) return;
      clearTimeout(timer);
      timer = setTimeout(look, WAIT_MS);
    });

    document.addEventListener('focusin', took);
    document.addEventListener('pointerdown', pressed);
    changed.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled', 'inert'],
    });
    return () => {
      clearTimeout(timer);
      changed.disconnect();
      document.removeEventListener('focusin', took);
      document.removeEventListener('pointerdown', pressed);
    };
  }, []);
}
