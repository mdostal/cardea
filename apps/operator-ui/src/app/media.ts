import { useSyncExternalStore } from 'react';

/** The width from which a screen lays out wide (the live panel beside the talk, PANT-2739). */
export const WIDE = '(min-width: 900px)';

/** The width from which the shell shows the menu beside the screen: a rail of icons until FULL_MENU (PANT-3645). */
export const PANES = '(min-width: 700px)';

/** The width from which the menu beside the screen is the full side menu, with its names beside the icons. */
export const FULL_MENU = '(min-width: 1024px)';

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}
