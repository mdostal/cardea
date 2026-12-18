// PANT-2851: the Google Meet joiner in attach mode, end to end in a real Chrome on this desktop, against a
// fake meeting page served by the test. No Google page is ever opened: every request of the tab is
// answered by the test or refused, and the browser resolves no host name.
//
// The browser is the installed Google Chrome Stable or, where there is none, the installed Chromium: never
// a test build. It opens a visible window, so it runs only when the operator sets CARDEA_DESKTOP_TESTS=1
// (PANT-2914): a desktop being present is not permission to use it. Otherwise, or without a browser or a
// desktop, the test is skipped.

import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { delimiter, join } from 'node:path';
import type { TtsAdapter } from '@cardea/conversation';
import { expect, it, vi } from 'vitest';
import { type AttachedChrome, attachChrome, PORT_FILE } from '../../src/adapters/channel/meet-browser/attach.js';
import { profileOf } from '../../src/adapters/channel/meet-browser/chrome.js';
import { googleMeet } from '../../src/adapters/channel/meet-browser/google-meet.js';
import { createMeetBrowserJoiner, type JoinerClock } from '../../src/adapters/channel/meet-browser/joiner.js';
import type { MeetingUtterance, TextMeetingMedia } from '../../src/contracts/meeting.js';
import { testHomeRoot } from '../support/test-home.js';

function installed(): string | undefined {
  for (const name of ['google-chrome-stable', 'chromium', 'chromium-browser']) {
    for (const directory of process.env.PATH?.split(delimiter) ?? []) {
      if (!directory.startsWith('/') || directory.includes('ms-playwright')) continue;
      try {
        accessSync(join(directory, name), constants.X_OK);
        return join(directory, name);
      } catch {
        // Next.
      }
    }
  }
}
const browser = installed();
const desktop = Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
const optedIn = process.env.CARDEA_DESKTOP_TESTS === '1';

const LINK = 'https://meet.google.com/abc-defg-hij';
const SAID = 'Could we meet on Friday morning?';

// Just enough of a meeting page for meet-page.ts: the same roles, names and caption classes.
const FIXTURE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Fixture meeting</title></head>
<body>
<main id="lobby">
  <button aria-label="Turn on microphone" id="lobby-mic">mic</button>
  <button id="knock">Ask to join</button>
</main>
<main id="room" hidden>
  <div class="uGOf1d">2</div>
  <button aria-label="Turn on microphone" id="mic">mic</button>
  <button aria-label="Turn on captions" id="cc">cc</button>
  <button id="hangup">Leave call</button>
  <div id="captions"></div>
</main>
<script>
  window.fixture = { tracks: [], left: false };
  const toggle = (button, on, off) => button.addEventListener('click', () => button.setAttribute('aria-label', off));
  toggle(document.getElementById('lobby-mic'), 'Turn on microphone', 'Turn off microphone');
  toggle(document.getElementById('mic'), 'Turn on microphone', 'Turn off microphone');
  document.getElementById('knock').addEventListener('click', async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    window.fixture.tracks = stream.getTracks().map((track) => track.kind).sort();
    setTimeout(() => {
      document.getElementById('lobby').hidden = true;
      document.getElementById('room').hidden = false;
    }, 500);
  });
  document.getElementById('cc').addEventListener('click', (event) => {
    event.target.setAttribute('aria-label', 'Turn off captions');
    setTimeout(() => {
      const row = document.createElement('div');
      row.className = 'nMcdL';
      const who = document.createElement('div');
      who.className = 'NWpY1d';
      who.textContent = 'Visitor';
      const what = document.createElement('div');
      what.className = 'ygicle';
      what.textContent = ${JSON.stringify(SAID)};
      row.append(who, what);
      document.getElementById('captions').append(row);
    }, 300);
  });
  document.getElementById('hangup').addEventListener('click', () => {
    window.fixture.left = true;
    document.getElementById('room').hidden = true;
  });
</script>
</body></html>`;

/** 200 ms of silence, 16-bit mono WAV: something the page can really decode and play. */
function silence(ms = 200, rate = 8_000): Buffer {
  const bytes = ((rate * ms) / 1000) * 2;
  const wav = Buffer.alloc(44 + bytes);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + bytes, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(bytes, 40);
  return wav;
}

const clock: JoinerClock = {
  now: Date.now,
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/** The listening sockets on `port`, as the kernel lists them: [address in hex, ipv6]. */
function listeners(port: number): { address: string; v6: boolean }[] {
  const hex = port.toString(16).toUpperCase().padStart(4, '0');
  return ['/proc/net/tcp', '/proc/net/tcp6'].flatMap((file) =>
    (existsSync(file) ? readFileSync(file, 'utf8').split('\n').slice(1) : [])
      .map((line) => line.trim().split(/\s+/))
      .filter((cols) => cols[1]?.endsWith(`:${hex}`) && cols[3] === '0A')
      .map((cols) => ({ address: (cols[1] as string).split(':')[0] as string, v6: file.endsWith('6') })),
  );
}
const LOOPBACK_V4 = /^[0-9A-F]{6}7F$/; // 127.x.x.x, little-endian
const LOOPBACK_V6 = '00000000000000000000000001000000'; // ::1

const refused = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => resolve(true));
  });

it.skipIf(!optedIn || !browser || !desktop)(
  'joins a fixture meeting through an attached real Chrome, hears, speaks and closes the port on leaving',
  async ({ onTestFinished }) => {
    const dir = join(testHomeRoot(), 'meet');
    let attached: AttachedChrome | undefined;
    onTestFinished(async () => attached?.close());
    const open = async (profile: string) => {
      attached = await attachChrome(profile, {
        binary: browser as string,
        // Test only: no host name resolves, and no keyring prompt for a fresh profile.
        extraArgs: ['--host-resolver-rules=MAP * ~NOTFOUND', '--password-store=basic'],
      });
      await attached.context.route('**/*', (route) => {
        const url = new URL(route.request().url());
        if (url.origin === 'https://meet.google.com' && url.pathname === '/abc-defg-hij') {
          return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: FIXTURE });
        }
        return route.abort();
      });
      return attached;
    };
    const spoken: string[] = [];
    const voice: TtsAdapter = {
      id: 'fixture',
      formats: ['wav'],
      maxChars: 4000,
      async speak({ text }) {
        spoken.push(text);
        return { audio: silence(), format: 'wav' };
      },
    };
    const joiner = createMeetBrowserJoiner({
      botUrl: 'http://127.0.0.1:8765',
      clock,
      meet: googleMeet(dir, async () => voice, clock, open),
    });
    const onWaiting = vi.fn();

    const result = await joiner.join({
      meetingId: 'fixture-meeting',
      target: { platform: 'google_meet', link: LINK, displayName: 'Example Desk (AI assistant)' },
      signal: new AbortController().signal,
      onWaiting,
    });
    expect(result.state).toBe('joined');
    expect(onWaiting).toHaveBeenCalledOnce();
    const chrome = attached as AttachedChrome;
    expect(chrome.started).toBe(true);

    // The debugging port listens on loopback only.
    const sockets = listeners(chrome.port);
    expect(sockets.length).toBeGreaterThan(0);
    for (const { address, v6 } of sockets) {
      if (v6) expect(address).toBe(LOOPBACK_V6);
      else expect(address).toMatch(LOOPBACK_V4);
    }

    const page = chrome.context.pages().find((tab) => tab.url() === LINK);
    if (!page) throw new Error('the meeting tab is missing');
    // The page's own microphone and camera are the ones the meeting got. (navigator.webdriver is not
    // asserted: Chrome sets it on every page while a debugging port is open, with or without a client.)
    const fixture = () =>
      page.evaluate(() => (globalThis as unknown as { fixture: { tracks: string[]; left: boolean } }).fixture);
    expect((await fixture()).tracks).toEqual(['audio', 'video']);

    const media = (result as { media: TextMeetingMedia }).media;
    const heard = await new Promise<MeetingUtterance>((resolve) => media.onUtterance(resolve));
    expect(heard).toEqual({ speaker: 'Visitor', text: SAID });

    await media.speak('Hello, this is the assistant.');
    expect(spoken).toEqual(['Hello, this is the assistant.']);

    await media.close();
    await joiner.dispose();
    // Leaving closed that Chrome, and its port with it.
    expect(await refused(chrome.port)).toBe(true);
    expect(listeners(chrome.port)).toEqual([]);
    expect(existsSync(join(profileOf(dir), PORT_FILE))).toBe(false);
  },
);
