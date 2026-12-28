// PANT-2766: the Meet joiner posts the operator's intro through the chat composer, and nothing else.
import { Window } from 'happy-dom';
import type { Page } from 'playwright-core';
import { afterEach, expect, it, vi } from 'vitest';
import { panelWriter, type writePanel } from '../../../src/adapters/channel/meet-browser/chat.js';

const room = 'abc-defg-hij';
const link = `https://meet.google.com/${room}`;
const PANEL =
  '<button data-panel-id="2" aria-pressed="true" aria-label="Chat with everyone"></button>' +
  '<textarea aria-label="Send a message"></textarea><button aria-label="Send a message">Send</button>';

afterEach(() => {
  vi.unstubAllGlobals();
});

function tab(url: string, html: string) {
  const win = new Window({ url });
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('location', win.location);
  vi.stubGlobal('Event', win.Event);
  win.document.body.innerHTML = html;
  const sent: string[] = [];
  const box = win.document.querySelector('textarea');
  win.document.querySelector('button[aria-label="Send a message"]')?.addEventListener('click', () => {
    sent.push((box as unknown as { value: string }).value);
  });
  const page = {
    evaluate: (fn: typeof writePanel, args: Parameters<typeof writePanel>[0]) => fn(args),
  } as unknown as Page;
  return { win, sent, page };
}

it('types the text into the composer and sends it', async () => {
  const t = tab(link, PANEL);
  try {
    const send = panelWriter(t.page, room);
    await send('Hi all, I am the front desk of Example Studio.\nhttps://example.com/studio');
    expect(t.sent).toEqual(['Hi all, I am the front desk of Example Studio.\nhttps://example.com/studio']);
  } finally {
    await t.win.happyDOM.close();
  }
});

it('rejects without a composer, or in another meeting', async () => {
  const bare = tab(link, '<div></div>');
  try {
    await expect(panelWriter(bare.page, room)('Hi all')).rejects.toThrow('Meet chat unavailable');
  } finally {
    await bare.win.happyDOM.close();
  }
  const other = tab('https://meet.google.com/zzz-zzzz-zzz', PANEL);
  try {
    await expect(panelWriter(other.page, room)('Hi all')).rejects.toThrow('Meet chat unavailable');
    expect(other.sent).toEqual([]);
  } finally {
    await other.win.happyDOM.close();
  }
});
