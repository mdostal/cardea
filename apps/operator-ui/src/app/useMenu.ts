import { useEffect, useRef } from 'react';
import { useLocation } from 'wouter';
export function useMenu() {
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
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', away);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', away);
    };
  }, []);
  return menu;
}
