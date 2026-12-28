// PANT-3236 (D96): a Google Meet join through the Cardea extension, from the prejoin screen to leaving, over
// recorded DOM fixtures and the real meeting runner. The extension is a stand-in that runs each page call
// from its table by name in the fixture tab, as the real one does in Chrome: join, captions, chat, breakout
// rooms and leave all go through it. This is the fixture result; a real Meet join is recorded on its own
// in docs/live-checks.yaml (meet-extension-join). Invented names only.
import { readFileSync } from 'node:fs';
import type { TtsAdapter } from '@cardea/conversation';
import { Window } from 'happy-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { panelWriter } from '../../../src/adapters/channel/meet-browser/chat.js';
import type { ExtensionLink, ExtensionTab } from '../../../src/adapters/channel/meet-browser/extension/bridge.js';
import { callName, PAGE_CALLS } from '../../../src/adapters/channel/meet-browser/extension/calls.js';
import { extensionMeetPage } from '../../../src/adapters/channel/meet-browser/extension/page.js';
import { googleMeet, type MeetBrowser } from '../../../src/adapters/channel/meet-browser/google-meet.js';
import { createMeetBrowserJoiner } from '../../../src/adapters/channel/meet-browser/joiner.js';
import { MEETING_ID, meetingClock, meetingRig, settle } from '../../meetings/rig.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/breakout-${name}.html`, import.meta.url), 'utf8');
const MAIN = fixture('main');
const PROMPT = fixture('prompt');
const ROOM = fixture('room');
const CLOSING = fixture('closing');
const PANEL =
  '<button data-panel-id="2" aria-pressed="true" aria-label="Chat with everyone"></button>' +
  '<div data-sender-name="Visitor" data-sender-id="7" data-timestamp="1700000000000">' +
  '<div jsname="dTKtvb">Is there parking at the studio?</div></div>' +
  '<textarea aria-label="Send a message"></textarea><button aria-label="Send a message">Send</button>';
const PREJOIN = '<button aria-label="Turn on microphone">mic_off</button><button>Join now</button>';
const GUEST = '<input type="text" aria-label="Your name"><button>Ask to join</button>';
const DENIED = "<h1>You can't join this video call</h1>";
const room = 'abc-defg-hij';
const link = `https://meet.google.com/${room}`;
const target = { platform: 'google_meet' as const, link, displayName: 'Example Desk' };

afterEach(() => vi.unstubAllGlobals());

/** A Meet tab over happy-dom, and the extension acting in it by page call name only. */
function extension(html: string, opts: { voice?: boolean; fail?: string } = {}) {
  const win = new Window({ url: link });
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('location', win.location);
  vi.stubGlobal('window', win);
  vi.stubGlobal('Event', win.Event);
  const pressed: string[] = [];
  const sent: string[] = [];
  const calls: string[] = [];
  const opened: { url: string; inject: string[]; relay: boolean }[] = [];
  let closed = 0;
  const name = (el: { getAttribute(n: string): string | null; textContent: string | null }) =>
    (el.getAttribute('aria-label') ?? el.textContent ?? '').trim();
  const show = (next: string) => {
    win.document.body.innerHTML = next;
    for (const button of Array.from(win.document.querySelectorAll('button')))
      button.addEventListener('click', () => {
        pressed.push(name(button));
        // Meet lets the signed-in receptionist straight in, with the chat panel open.
        if (name(button) === 'Join now') show(MAIN + PANEL);
        if (name(button) === 'Send a message')
          sent.push((win.document.querySelector('textarea') as unknown as { value: string }).value);
      });
  };
  show(html);
  const ext: ExtensionLink = {
    state: () => 'connected',
    waitFor: async () => 'connected',
    probe: async () => 'signed_in',
    async open(url, inject, relay) {
      opened.push({ url, inject: inject.map((step) => callName(step.fn)), relay });
      if (opts.voice !== false)
        Object.assign(win, { cardeaVoice: { play: async () => undefined, stop: async () => undefined } });
      const gone = new AbortController();
      const tab: ExtensionTab = {
        gone: gone.signal,
        // biome-ignore lint/suspicious/noExplicitAny: the stand-in runs whatever the table has under that name.
        evaluate: async (fn: any, arg?: unknown) => {
          const called = callName(fn);
          calls.push(called);
          if (opts.fail) throw new Error(opts.fail);
          return (PAGE_CALLS[called] as (value: unknown) => unknown)(arg) as never;
        },
        onFrame() {},
        async close() {
          closed++;
          gone.abort();
        },
      };
      return tab;
    },
  };
  // Virtual time for the join's own waits: a refused join takes no real seconds.
  let at = 0;
  const pause = async (ms: number) => {
    at += ms;
    await new Promise((resolve) => setImmediate(resolve));
  };
  const page = extensionMeetPage(ext, false, pause, () => at);
  return { win, show, pressed, sent, calls, opened, closed: () => closed, page };
}

it('joins, hears captions, reads and writes chat, follows breakout rooms and leaves, all through the extension', async () => {
  const x = extension(PREJOIN);
  const spoken: string[] = [];
  const voice: TtsAdapter = {
    id: 'fake',
    formats: ['wav'],
    maxChars: 4000,
    async speak({ text }) {
      spoken.push(text);
      return { audio: Buffer.from(text), format: 'wav' };
    },
  };
  let browserClosed = 0;
  const browser: MeetBrowser = {
    newPage: () => Promise.reject(new Error('extension mode opens the meeting itself')),
    openMeet: () => ({ tab: x.page.tab as never, page: x.page as never }),
    close: async () => {
      browserClosed++;
    },
  };
  const chats: unknown[] = [];
  const clock = meetingClock();
  const meet = googleMeet(
    '/desk',
    async () => voice,
    clock,
    async () => browser,
    {
      onChat: async (_id, lines) => void chats.push(lines),
    },
  );
  const joiner = createMeetBrowserJoiner({ botUrl: 'http://127.0.0.1:8765', clock, meet });
  const rig = meetingRig([{ id: 'channel.meet-browser', joiner }], { clock });
  const run = rig.runner.start({ meetingId: MEETING_ID, source: { eventUid: 'example' }, target });
  const pass = async (ms: number) => {
    for (let n = 0; n < ms / 200; n++) {
      clock.elapse(200);
      await settle(10);
    }
  };
  try {
    await settle();
    await pass(2000);
    // The room only, no account selector; the voice goes in before Meet's code; the mic on, then Join now.
    expect(x.opened).toEqual([{ url: link, inject: ['installVoice'], relay: false }]);
    expect(x.pressed.slice(0, 2)).toEqual(['Turn on microphone', 'Join now']);
    expect(spoken[0]).toMatch(/^Hello, this is Example Desk/);
    expect(rig.fake.conversations[0]?.turns.map((turn) => turn.parts)).toEqual([
      [{ type: 'text', text: 'Is anyone from the studio here?', origin: 'party' }],
    ]);
    expect(x.calls).toContain('readPanel');
    await panelWriter(x.page.tab, room)('Hi all, I am the front desk of Example Studio.');
    expect(x.sent).toEqual(['Hi all, I am the front desk of Example Studio.']);

    x.show(PROMPT);
    await pass(1200);
    expect(x.pressed).toContain('Join breakout room');
    x.show(ROOM);
    await pass(3000);
    expect(x.pressed).toContain('Turn on captions');
    expect(rig.fake.conversations[1]?.turns.map((turn) => turn.parts[0])).toEqual([
      { type: 'text', text: 'Can we book a time next week?', origin: 'party' },
    ]);
    x.show(CLOSING);
    await pass(1200);
    expect(x.pressed).toContain('Return to main call now');
    x.show(MAIN);
    await pass(2000);

    await run.leave('operator');
    await joiner.dispose();
    expect(x.pressed.at(-1)).toBe('Leave call');
    expect(x.closed()).toBe(1);
    expect(browserClosed).toBe(1);
    expect(rig.events.map((event) => [event.data.state, event.data.room])).toEqual([
      ['joining', undefined],
      ['in_meeting', undefined],
      ['changing_room', undefined],
      ['in_room', 1],
      ['changing_room', undefined],
      ['in_room', 0],
      ['left', undefined],
    ]);
    expect(rig.store.rows.map((row) => row.state)).toEqual(['joining', 'in_meeting', 'ended']);
    // Every step was a page call from the extension's own table.
    for (const called of new Set(x.calls)) expect(Object.keys(PAGE_CALLS)).toContain(called);
    expect(chats[0]).toEqual([
      { author: 'Visitor', at: '2023-11-14T22:13:20.000Z', text: 'Is there parking at the studio?' },
    ]);
  } finally {
    await x.win.happyDOM.close();
  }
});

it('refuses to join as a guest: a signed-out profile is the operator to sign in again', async () => {
  for (const shown of [{ html: GUEST }, { html: PREJOIN, voice: false }]) {
    const x = extension(shown.html, { voice: shown.voice });
    try {
      expect(await x.page.enter(link, 'Example Desk', () => {})).toBe('sign_in_required');
      expect(x.pressed).toEqual([]);
    } finally {
      await x.page.leave();
      await x.win.happyDOM.close();
    }
  }
});

it('says sign in when Google sent the window off Meet, and not admitted when Meet said no', async () => {
  const away = extension(PREJOIN, {
    fail: 'Cannot access contents of the page. Extension manifest must request permission',
  });
  try {
    expect(await away.page.enter(link, 'Example Desk', () => {})).toBe('sign_in_required');
  } finally {
    await away.win.happyDOM.close();
  }
  const denied = extension(DENIED);
  try {
    expect(await denied.page.enter(link, 'Example Desk', () => {})).toBe('not_admitted');
    await denied.page.leave();
    expect(denied.closed()).toBe(1);
    expect(denied.pressed).toEqual([]);
  } finally {
    await denied.win.happyDOM.close();
  }
});

it('waits for queued voice to drain through the voiceDrained page call', async () => {
  const x = extension(PREJOIN);
  try {
    await x.page.enter(link, 'Example Desk', () => {});
    let began: number | undefined = 1234;
    Object.assign(x.win, {
      cardeaVoice: {
        play: async () => undefined,
        stop: async () => undefined,
        pcm: async () => undefined,
        drained: async () => began,
      },
    });
    expect(await x.page.drained()).toBe(1234);
    expect(x.calls.at(-1)).toBe('voiceDrained');
    began = undefined;
    expect(await x.page.drained()).toBeUndefined();
  } finally {
    await x.page.leave();
    await x.win.happyDOM.close();
  }
});

it('queues live microphone PCM in the page through the voicePcm page call', async () => {
  const x = extension(PREJOIN);
  try {
    await x.page.enter(link, 'Example Desk', () => {});
    const queued: string[] = [];
    Object.assign(x.win, {
      cardeaVoice: {
        play: async () => undefined,
        stop: async () => undefined,
        pcm: async (d: string) => void queued.push(d),
      },
    });
    const samples = Buffer.from(new Int16Array([0, 1000, -1000, 32767]).buffer);
    await x.page.pcm(samples);
    expect(x.calls.at(-1)).toBe('voicePcm');
    expect(queued).toEqual([samples.toString('base64')]);
  } finally {
    await x.page.leave();
    await x.win.happyDOM.close();
  }
});

it('tells why it is out of the call, as meetPage does, and never acts as host or joins LiveKit', async () => {
  const x = extension(PREJOIN);
  try {
    await x.page.enter(link, 'Example Desk', () => {});
    expect(x.page.admitted()).toBe(true);
    expect(await x.page.hosts()).toBe(false);
    await expect(x.page.joinLiveKit({ serverUrl: 'wss://example.test', accessToken: 'x' })).rejects.toThrow();
    for (const [html, why] of [
      ["<h1>You've been removed from the meeting</h1>", 'removed'],
      ['<h1>The meeting has ended</h1>', 'ended'],
      ['<div role="dialog">Something went wrong</div>', 'overlay'],
      ['<p>Loading</p>', 'lost'],
    ] as const) {
      x.show(html);
      expect(await x.page.read()).toBe(why);
    }
  } finally {
    await x.page.leave();
    await x.win.happyDOM.close();
  }
});

it('waits through Leave call in the host lobby and only admits with call controls after it clears', async () => {
  for (const next of [MAIN, DENIED, '<p>Gone</p>']) {
    const x = extension('<button>Switch here</button>');
    try {
      x.win.document
        .querySelector('button')
        ?.addEventListener('click', () =>
          x.show('<button>Leave call</button><div>Please wait until a meeting host brings you into the call</div>'),
        );
      const waiting = vi.fn(() => x.show(next));
      const result = await x.page.enter(link, 'Example Desk', waiting);
      expect(waiting).toHaveBeenCalledTimes(1);
      expect(result).toBe(next === MAIN ? undefined : 'not_admitted');
      expect(x.page.admitted()).toBe(next === MAIN);
    } finally {
      await x.page.leave();
      await x.win.happyDOM.close();
    }
  }
});
