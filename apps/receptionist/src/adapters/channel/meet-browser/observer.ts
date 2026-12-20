import type { Browser } from 'playwright-core';
import type { LiveChatLine } from '../../../meetings/chat/types.js';
import { panelReader } from './chat.js';

function roomOf(raw: string) {
  if (!URL.canParse(raw)) return;
  const url = new URL(raw);
  if (url.origin === 'https://meet.google.com') return /^\/([a-z]{3}-[a-z]{4}-[a-z]{3})\/?$/.exec(url.pathname)?.[1];
}

// Bind once. Never follow a subsequent navigation into a different meeting.
export async function observeTab(
  browser: Pick<Browser, 'contexts'>,
  signal: AbortSignal,
  write: (room: string, messages: LiveChatLine[]) => Promise<void>,
  wait: () => Promise<void>,
) {
  const tabs = browser
    .contexts()
    .flatMap((context) => context.pages())
    .filter((page) => roomOf(page.url()));
  const tab = tabs[0];
  if (!tab || tabs.length !== 1) throw new Error('Open exactly one Meet room');
  const room = roomOf(tab.url());
  if (!room) return;
  const read = panelReader(tab, room, (messages) => write(room, messages));
  while (!signal.aborted && !tab.isClosed() && roomOf(tab.url()) === room) {
    await read(signal);
    await wait();
  }
}
