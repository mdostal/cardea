import { type RefObject, useEffect, useRef } from 'react';
import { useLocation } from 'wouter';

/** A `details` menu of the top bar: a move, a press outside and Escape close it, and Escape gives the focus back. */
export function useMenu(): RefObject<HTMLDetailsElement | null> {
  const menu = useRef<HTMLDetailsElement>(null);
  const [location] = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a move to another screen closes the menu.
  useEffect(() => {
    menu.current?.removeAttribute('open');
  }, [location]);
  useEffect(() => {
    const away = (event: Event) => {
      const open = menu.current;
      if (!open?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== 'Escape') return;
        open.removeAttribute('open');
        open.querySelector('summary')?.focus();
      } else if (event.target instanceof Node && !open.contains(event.target)) open.removeAttribute('open');
    };
    // Tabbing past the last entry leaves the menu, so it does not stay open over the screen.
    const left = (event: FocusEvent) => {
      const open = menu.current;
      if (open?.open && event.relatedTarget instanceof Node && !open.contains(event.relatedTarget))
        open.removeAttribute('open');
    };
    const now = menu.current;
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', away);
    now?.addEventListener('focusout', left);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', away);
      now?.removeEventListener('focusout', left);
    };
  }, []);
  return menu;
}
