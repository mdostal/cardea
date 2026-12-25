// The browser tab's title follows the screen (PANT-3425), so two tabs, the history and a screen reader say where you
// are. The names come from the menu's own labels; nothing a caller wrote reaches the title.
import { useEffect } from 'react';
import { ALERT_TITLE_PREFIX } from '../notify/CallAlerts';

export function titleFor(label: string | undefined): string {
  return label ? `${label} · Cardea` : 'Cardea';
}

export function useDocumentTitle(label: string | undefined): void {
  useEffect(() => {
    const title = titleFor(label);
    // A call in progress keeps its mark in front of the title.
    document.title = document.title.startsWith(ALERT_TITLE_PREFIX) ? `${ALERT_TITLE_PREFIX}${title}` : title;
  }, [label]);
}
