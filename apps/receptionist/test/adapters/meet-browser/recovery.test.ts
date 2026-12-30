import { readFileSync } from 'node:fs';
import type { TtsAdapter } from '@cardea/conversation';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { googleMeet } from '../../../src/adapters/channel/meet-browser/google-meet.js';
import { createMeetBrowserJoiner } from '../../../src/adapters/channel/meet-browser/joiner.js';
import { MEETING_ID, meetingRig } from '../../meetings/rig.js';
import { toneWav } from '../../support/fake-tts.js';
import { scriptedJoiner } from '../../support/scripted-joiner.js';
import { findChromium } from './chromium.js';

const fixture = (name: string) =>
  readFileSync(new URL(`../../fixtures/meet/synthetic/${name}.html`, import.meta.url), 'utf8');
const target = {
  platform: 'google_meet' as const,
  link: 'https://meet.google.com/abc-defg-hij',
  displayName: 'Example Desk',
};
const voice: TtsAdapter = {
  id: 'fake',
  formats: ['wav'],
  maxChars: 4000,
  async speak() {
    return { format: 'wav', audio: toneWav({ rate: 16000, channels: 1, float: false, toneHz: 440 }, 0.1) };
  },
};
const clock = { now: Date.now, setTimeout, clearTimeout: (id: unknown) => clearTimeout(id as NodeJS.Timeout) };

// Supply only transitions between the static pages. Recovery has to use the controls on each page.
function meeting(lobby: string, room: string) {
  return (
    fixture(lobby) +
    `<script>
  window.knocks = 0;
  document.addEventListener('click',async ({target})=>{
    const control = target.closest('button,[role=menuitem]');
    if (!control) return;
    const label = control.ariaLabel || control.textContent.trim();
    if (/^Show more info|^Microphone problem/.test(label)) {
      control.outerHTML = '<button>Try again</button>';
    } else if (/^Allow microphone|^Try again/.test(label)) {
      document.querySelector('button[disabled]')?.remove();
      control.outerHTML = '<button aria-label="Turn on microphone"></button>';
    } else if (label === 'Turn on microphone') {
      control.ariaLabel = 'Turn off microphone';
    } else if (/^(Join now|Ask to join)/.test(label)) {
      window.knocks++;
      if (!document.querySelector('[aria-label="Turn off microphone"]')) return;
      window.track = (await navigator.mediaDevices.getUserMedia({audio:true})).getAudioTracks()[0];
      document.body.innerHTML = new DOMParser().parseFromString(${JSON.stringify(fixture(room))},'text/html').body.innerHTML;
      if (${JSON.stringify(room)} === 'microphone-problem') window.track.enabled = false;
    } else if (label === 'Captions and translation') {
      control.outerHTML = '<div role="menuitem">Turn on captions</div>';
    } else if (label === 'Turn on captions') {
      control.textContent = 'Turn off captions';
    }
    if (window.track && document.querySelector('[aria-label="Turn off microphone"]')) window.track.enabled = true;
  });
  </script>`
  );
}

const executablePath = findChromium();
describe.skipIf(!executablePath)('PANT-2805 synthetic Meet pages in Chromium', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({
      executablePath,
      args: ['--disable-gpu', '--autoplay-policy=no-user-gesture-required'],
    });
  });
  afterAll(async () => {
    await browser?.close();
  });

  it.each([
    ['join-now', 'captions-menu', 'removed'],
    ['ask-to-join', 'captions-menu', 'call-ended'],
    ['join-now-without-camera', 'captions-menu', 'lost'],
    ['mic-permission-needed', 'captions-menu', 'removed'],
    ['continue-without-mic-and-camera', 'microphone-problem', 'call-ended'],
    ['ask-to-join', 'captions-menu', 'broken'],
  ] as const)('%s through %s to %s', async (lobby, room, exit) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const html = meeting(lobby, room);
    await context.route('**/*', (route) =>
      route.request().url() === target.link
        ? route.fulfill({
            body: exit === 'broken' ? html.replace('Captions and translation', 'Unavailable') : html,
            contentType: 'text/html',
          })
        : route.abort(),
    );
    const meet = googleMeet(
      '/desk',
      async () => voice,
      clock,
      async () => ({ newPage: async () => page, close: () => context.close() }),
    );
    const joiner = createMeetBrowserJoiner({ botUrl: 'http://127.0.0.1:8765', clock, meet });
    const backup = scriptedJoiner({ id: 'channel.meeting-b', steps: [{ state: 'failed', reason: 'unreachable' }] });
    const rig = meetingRig([
      { id: 'channel.meet-browser', joiner },
      { id: backup.id, joiner: backup },
    ]);
    const run = rig.runner.start({ meetingId: MEETING_ID, source: { eventUid: 'example' }, target });
    try {
      if (exit === 'broken') {
        // No captions switch: it stays in the call it was let into, and keeps trying.
        await expect.poll(() => rig.store.latest(MEETING_ID)?.state, { timeout: 30000 }).toBe('in_meeting');
        expect(await page.evaluate('window.knocks')).toBe(1);
        expect(page.isClosed()).toBe(false);
        return;
      }
      await expect.poll(() => rig.store.latest(MEETING_ID)?.state, { timeout: 12000 }).toBe('in_meeting');
      expect(await page.evaluate('[window.knocks,window.track.readyState,window.track.enabled]')).toEqual([
        1,
        'live',
        true,
      ]);
      expect(await page.getByRole('button', { name: 'Turn off microphone' }).isVisible()).toBe(true);
      if (room === 'captions-menu')
        expect(await page.getByRole('menuitem', { name: 'Turn off captions' }).isVisible()).toBe(true);
      await page.evaluate(`document.querySelector('[aria-label="Leave call"]').hidden = true`);
      if (exit === 'lost') {
        await page.setContent('<div role="dialog">Meeting settings</div>');
        await page.waitForTimeout(3500);
        expect(rig.store.latest(MEETING_ID)?.state).toBe('in_meeting');
        await page.setContent('<main></main>');
      }
      await page.waitForTimeout(850);
      expect(rig.store.latest(MEETING_ID)?.state).toBe('in_meeting');
      if (exit !== 'lost') {
        await page.setContent(fixture(exit));
        await page.waitForTimeout(250);
        expect(rig.store.latest(MEETING_ID)?.state).toBe('in_meeting');
      }
      expect(await run.done).toMatchObject({ state: 'ended', reason: exit === 'call-ended' ? 'ended' : exit });
    } finally {
      await run.leave('operator');
      await joiner.dispose();
      await context.close();
      // The next way is for a line that is lost, never for a person's no or a meeting that is over (PANT-4311).
      expect(backup.joinCalls).toBe(exit === 'lost' ? 1 : 0);
    }
  });
});
