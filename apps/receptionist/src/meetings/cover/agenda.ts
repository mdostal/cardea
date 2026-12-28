// Only an explicitly labelled agenda, never the rest of a description, a booking
// note or research. Plain topic names can be repeated at hand-back.
import { speakableTitle } from '../behaviour/about.js';

export function invitationAgenda(text: string): string[] {
  const lines = text.slice(0, 4096).split(/\r?\n/);
  const start = lines.findIndex((line) => /^\s*agenda\s*:/i.test(line));
  if (start < 0) return [];
  const items = lines[start]?.split(':').slice(1).join(':').trim();
  const raw = items ? items.split(/[,;]/) : [];
  for (const line of lines.slice(start + 1)) {
    const bullet = /^\s*(?:[-*•]|\d{1,2}[.)])\s+(.+)$/.exec(line);
    if (!bullet?.[1]) break;
    raw.push(bullet[1]);
  }
  return raw.slice(0, 20).flatMap((part) => {
    const topic = speakableTitle(part);
    return topic && /^[\p{L}][\p{L}\p{M} '&-]{0,59}$/u.test(topic) ? [topic] : [];
  });
}
