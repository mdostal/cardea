// @vitest-environment node
// A signed-in browser may call the operations the screens call, and no others (PANT-2312). The server
// holds the list; this test reads the screens' source and fails when a screen calls an operation the
// browser would be refused, or when the list names one that no screen calls.
import { describe, expect, it } from 'vitest';
import {
  BROWSER_LIVE_ROUTES,
  BROWSER_OPERATIONS,
  browserRefusal,
} from '../../../receptionist/src/control/ui/browser-operations.ts';
import { LINK, MARKER, meetingsHome, SPARE_JOINER } from '../../../receptionist/test/operations/meetings-home.ts';
import { signInBrowser } from '../../../receptionist/test/support/browser-session.ts';
import { SLUG } from '../../../receptionist/test/support/fake-providers.ts';

/**
 * Listed although no screen calls it: the settings show the command to type instead. Asked for from a
 * browser it only stores a pending approval, which the second test proves.
 */
const ASKED_ONLY = 'meetings.joiners.add';
/**
 * Listed although no screen calls it: "Who takes a booking" saves with `value.policy.propose`, which from a browser
 * stores this one as the pending approval (PANT-3506). Asked for directly, it only waits too.
 */
const ASKED_AS = 'value.policy.apply';
/** The start page of PANT-3527 calls these; its branch is built on them. */
const START_PAGE = ['knowledge.scan', 'knowledge.publish'];

const SOURCES = import.meta.glob<string>('../../src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true });

describe('what a signed-in browser may call', () => {
  it('is what the screens call, and nothing else', () => {
    const called = new Set<string>();
    for (const source of Object.values(SOURCES)) {
      for (const match of source.matchAll(/\.call\(\s*'([a-z_.]+)'/g)) called.add(match[1] ?? '');
    }
    expect(called.has(ASKED_ONLY)).toBe(false);
    expect(called.has(ASKED_AS)).toBe(false);
    expect([...new Set([...called, ASKED_ONLY, ASKED_AS, ...START_PAGE])].sort()).toEqual(
      Object.keys(BROWSER_OPERATIONS).sort(),
    );
  });

  it('only asks for a character for an assistant (PANT-3380)', () => {
    // "Wear this" and "Change" on the Characters screen store a pending approval and change nothing.
    expect(BROWSER_OPERATIONS['assistants.set']).toBe('request');
  });

  it('imports from Flayr into the library and only asks for a refresh (s20-flayr-pick-import)', () => {
    // The import runs after its confirmation; the server refuses it onto a receptionist, and more than one
    // source. A folder on Cardea's machine is allowed from the Customize page and always asks (PANT-3532).
    expect(BROWSER_OPERATIONS['character.import']).toBe('run');
    expect(browserRefusal({ name: 'character.import' } as never, { flayr: 'two' })).toBeUndefined();
    for (const input of [{ default: true }, { folder: 'characters/desk' }])
      expect(browserRefusal({ name: 'character.import' } as never, input)).toBeUndefined();
    for (const input of [
      { path: 'characters/desk' },
      { flayr: 'two', slug: SLUG },
      { folder: 'characters/desk', slug: SLUG },
      { default: true, flayr: 'two' },
    ])
      expect(browserRefusal({ name: 'character.import' } as never, input)).toBeDefined();
    // A refresh stores a pending approval.
    expect(BROWSER_OPERATIONS['character.refresh']).toBe('request');
  });

  it('reads the live picture and sound routes the list names, and no others (s20-live-layout)', () => {
    const read = new Set<string>();
    for (const source of Object.values(SOURCES)) {
      for (const match of source.matchAll(/\/api\/live\/\$\{[^}]+\}\/([a-z]+)/g))
        read.add(`/api/live/:session/${match[1]}`);
    }
    expect([...read].sort()).toEqual([...BROWSER_LIVE_ROUTES].sort());
  });

  it('the meetings screen can do what it shows', async () => {
    const home = await meetingsHome();
    try {
      await home.addJoiner();
      // Later today, so that the meeting joined by hand below has the present to itself.
      const soon = Date.now() + 5 * 3_600_000;
      const later = { startsAt: new Date(soon).toISOString(), endsAt: new Date(soon + 1_800_000).toISOString() };
      const [letIn, keptOut] = [await home.hold(later), await home.hold(later)];
      await home.start();
      const operatorUrl = home.started.at(-1)?.operatorUrl ?? '';
      const browser = await signInBrowser({ operatorUrl, h: home });

      const listed = await browser.call('meetings.list', { slug: SLUG, limit: 100 });
      expect(listed.status).toBe(200);
      expect(listed.body.data.meetings).toHaveLength(2);
      expect((await browser.call('meetings.show', { slug: SLUG, id: letIn })).status).toBe(200);

      const approved = await browser.confirmed('meetings.approve', { slug: SLUG, id: letIn });
      expect([approved.status, approved.body.data.state]).toEqual([200, 'scheduled']);
      const declined = await browser.confirmed('meetings.decline', { slug: SLUG, id: keptOut });
      expect([declined.status, declined.body.data.state]).toEqual([200, 'declined']);

      const opened = await browser.call('meetings.open', { slug: SLUG, id: letIn });
      expect([opened.status, opened.body.untrusted.link.text]).toEqual([200, expect.stringContaining(MARKER)]);

      const joined = await browser.confirmed('meetings.join', { slug: SLUG, way_in: LINK });
      expect(joined.status).toBe(200);
      const left = await browser.call('meetings.leave', { slug: SLUG, id: joined.body.data.id });
      expect(left.status).toBe(200);

      // Nothing reads a calendar here, so the operation answers with its own refusal, not the door's.
      const synced = await browser.call('meetings.sync', { slug: SLUG });
      expect([200, 400]).toContain(synced.status);
      expect(synced.body.error?.code).not.toBe('forbidden');

      // A saved chat is imported as a new meeting and read back as outside text (PANT-2758).
      const chat = { name: 'pasted.txt', text: 'Ada Example\n6:01 PM\nHello, ada@example.com' };
      const imported = await browser.confirmed('meetings.chat.import', {
        slug: SLUG,
        chat,
        title: 'Example networking',
        date: '2026-12-10',
        time_zone: 'UTC',
      });
      expect([imported.status, imported.body.data.added]).toEqual([200, 1]);
      const read = await browser.call('meetings.chat.list', { slug: SLUG, id: imported.body.data.meeting });
      expect(read.status).toBe(200);
      expect(read.body.untrusted['messages[0].text'].text).toBe('Hello, ada@example.com');

      // A way in is only asked for: an approval waits for the terminal and nothing was added.
      const before = await browser.call('settings.show', { slug: SLUG });
      const asked = await browser.confirmed(ASKED_ONLY, { slug: SLUG, adapter: SPARE_JOINER });
      expect(asked.status).toBe(202);
      const approvals = await browser.call('approvals.list', {});
      expect(approvals.body.data.approvals).toHaveLength(1);
      expect((await browser.call('settings.show', { slug: SLUG })).body.data).toEqual(before.body.data);
      // There is no operation that approves it, from here or anywhere but the terminal.
      const id = approvals.body.data.approvals[0].id;
      expect((await browser.call('approvals.approve', { id })).status).toBe(404);
    } finally {
      await home.close();
    }
  });
});
