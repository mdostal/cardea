import type { Page } from 'playwright-core';
import type { LiveChatLine } from '../../../meetings/chat/types.js';

interface Element {
  textContent: string | null;
  getAttribute(name: string): string | null;
  querySelector(selector: string): Element | null;
  querySelectorAll(selector: string): ArrayLike<Element>;
  click(): void;
}
interface Composer extends Element {
  value: string;
  focus(): void;
  dispatchEvent(event: unknown): boolean;
}
declare const document: Element;
declare const Event: new (type: string, init?: { bubbles?: boolean }) => unknown;
declare const location: { origin: string; pathname: string };

// Serialized into the tab. Read only grouped chat bodies, never captions or the composer.
// The operator tab is read-only. Only the joiner's admitted tab may open the chat panel.
export function readPanel({ room, open }: { room: string; open: boolean }): LiveChatLine[] {
  if (location.origin !== 'https://meet.google.com' || location.pathname.replace(/\/$/, '') !== `/${room}`) return [];
  if (open)
    document
      .querySelector('button[data-panel-id="2"][aria-pressed="false"][aria-label^="Chat with everyone"]')
      ?.click();
  const lines: LiveChatLine[] = [];
  const sent = (stamp: string | null, label: string | undefined) => {
    if (stamp && /^\d{13}$/.test(stamp)) return new Date(Number(stamp)).toISOString();
    const parts = label?.trim().match(/^(\d{1,2}):([0-5]\d)\s*(am|pm)?$/i);
    if (!parts) return;
    const hour = Number(parts[1]);
    if (hour > 23 || (parts[3] && (hour === 0 || hour > 12))) return;
    const day = new Date();
    const now = day.getTime();
    day.setHours(parts[3] ? (hour % 12) + (parts[3].toLowerCase() === 'pm' ? 12 : 0) : hour, Number(parts[2]), 0, 0);
    if (day.getTime() > now + 60000) day.setDate(day.getDate() - 1);
    return day.toISOString();
  };
  for (const group of Array.from(document.querySelectorAll('.Ss4fHf, .GDhqjd, [data-sender-id][data-timestamp]'))) {
    const name = group.getAttribute('data-sender-name') || group.querySelector('.poVWob,.YTbUzc')?.textContent;
    const author = Array.from(name?.trim() ?? '')
      .slice(0, 200)
      .join('');
    if (!author) continue;
    const label = group.querySelector('.MuzmKe')?.textContent?.trim();
    for (const body of Array.from(group.querySelectorAll('[jsname="dTKtvb"], .oIy2qc'))) {
      const at = sent(body.getAttribute('data-timestamp') ?? group.getAttribute('data-timestamp'), label);
      const text = Array.from((body.getAttribute('data-message-text') || body.textContent)?.trim() ?? '')
        .slice(0, 4000)
        .join('');
      if (at && text) lines.push({ author, at, text });
    }
  }
  return lines;
}

// A remounted panel can replace every node. Remember successful writes only. The
// store's unique key also covers reconnects, parallel readers and saved imports.
export function panelReader(
  page: Pick<Page, 'evaluate'>,
  room: string,
  write: (lines: LiveChatLine[]) => Promise<void>,
  open = false,
) {
  let visible = new Set<string>();
  return async (signal: AbortSignal) => {
    const lines = await page.evaluate(readPanel, { room, open });
    const current = new Set<string>();
    const batch: LiveChatLine[] = [];
    for (const line of lines) {
      const key = JSON.stringify(line);
      if (!visible.has(key) && !current.has(key)) batch.push(line);
      current.add(key);
    }
    for (let i = 0; i < batch.length && !signal.aborted; i += 20) await write(batch.slice(i, i + 20));
    visible = current;
  };
}

// Serialized into the tab. Posts the operator's own text (networking mode's intro, PANT-2766) through the
// chat composer of the joiner's admitted tab; false when the panel or its composer is not there.
export function writePanel({ room, text }: { room: string; text: string }): boolean {
  if (location.origin !== 'https://meet.google.com' || location.pathname.replace(/\/$/, '') !== `/${room}`) return false;
  document
    .querySelector('button[data-panel-id="2"][aria-pressed="false"][aria-label^="Chat with everyone"]')
    ?.click();
  const box = document.querySelector('textarea[aria-label^="Send a message"]') as Composer | null;
  if (!box) return false;
  box.focus();
  box.value = text;
  box.dispatchEvent(new Event('input', { bubbles: true }));
  const send = document.querySelector('button[aria-label^="Send a message"]:not([disabled])');
  if (!send) return false;
  send.click();
  return true;
}

/** Posts to the chat of `room`, one line at a time; rejects when it could not. */
export function panelWriter(page: Pick<Page, 'evaluate'>, room: string) {
  let queue: Promise<unknown> = Promise.resolve();
  return (text: string): Promise<void> => {
    const next = queue.then(async () => {
      if (!(await page.evaluate(writePanel, { room, text }))) throw new Error('Meet chat unavailable');
    });
    queue = next.catch(() => undefined);
    return next;
  };
}
