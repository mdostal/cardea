// PANT-3642: an edit made in the instant a card appears must stand. The card used to fill its box a
// second time just after it was drawn, so an edit made in between came back as "old draft + new words".
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { InboxThreadRow } from '../src/api/operations';
import { ServicesProvider } from '../src/app/services';
import { InboxCard } from '../src/inbox/InboxCard';
import { fakeServices } from './support/render';

const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let before: boolean | undefined;
beforeEach(() => {
  before = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = false;
});
afterEach(() => {
  env.IS_REACT_ACT_ENVIRONMENT = before;
});

const row: InboxThreadRow = {
  connection: 'channel.slack',
  account: null,
  session_id: 'sess-1',
  lane: 'waiting',
  route: 'escalate_or_book',
  held: false,
  verified: true,
  seller: false,
  known_contact: true,
  signals: [],
  notes: [],
  received_at: '2026-12-14T15:00:00.000Z',
  triaged_at: '2026-12-14T15:01:00.000Z',
  messages: 1,
  owner: 'cardea',
  owner_set_by: null,
  quarantine: null,
  reply: {
    id: 'rpl_client',
    state: 'held',
    sent_from: 'cardea',
    created_at: '2026-12-14T15:02:00.000Z',
    sent_at: null,
  },
};

const card = (draft: string) => (
  <ServicesProvider services={fakeServices()}>
    <InboxCard
      row={row}
      index={0}
      untrusted={{ 'threads[0].reply.draft_text': { text: draft, provenance: 'model' } } as never}
      busy={false}
      pending={null}
      onDecided={() => {}}
      outcome={null}
      act={async () => {}}
    />
  </ServicesProvider>
);

const settled = () => new Promise((resolve) => setTimeout(resolve, 50));

it('keeps an edit made the moment the box appears, and takes a new draft when one arrives', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const type = (box: HTMLTextAreaElement, text: string) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const appeared = new Promise<HTMLTextAreaElement>((resolve) => {
    const watch = new MutationObserver(() => {
      const box = host.querySelector('textarea');
      if (!box) return;
      watch.disconnect();
      type(box, '');
      resolve(box);
    });
    watch.observe(host, { childList: true, subtree: true });
  });
  try {
    root.render(card('Tuesday at 10 works.'));
    const box = await appeared;
    await settled();
    expect(box.value).toBe('');

    type(box, 'Tuesday at 11 instead.');
    root.render(card('Tuesday at 10 works.'));
    await settled();
    expect(box.value).toBe('Tuesday at 11 instead.');

    root.render(card('Wednesday at 9 works.'));
    await settled();
    expect(box.value).toBe('Wednesday at 9 works.');
  } finally {
    root.unmount();
    host.remove();
  }
});
