// The browser joiner's Google Meet path over Meet page fixtures, for the meeting-join conformance suite
// (PANT-2802). The joiner, `googleMeet` and `meetPage` are the shipped ones; the platform is a headless
// Chromium that serves a fixture at the Meet link and refuses every other request, so each case reads a
// real DOM with the real locators. Nothing here signs in to Google or reaches it.
//
// It lives one folder below the other subjects because `meeting-join.test.ts` runs every file in
// `meeting-joiners/` several times inside single tests, which a browser is too slow for; its own test
// file, `meeting-join.google-meet.test.ts`, runs the same suite once, one test per case.
import type { TtsAdapter } from '@cardea/conversation';
import type { Browser } from 'playwright-core';
import { googleMeet } from '../../../../src/adapters/channel/meet-browser/google-meet.js';
import { createMeetBrowserJoiner } from '../../../../src/adapters/channel/meet-browser/joiner.js';
import { snapshot } from '../../../../src/adapters/channel/meet-browser/meet-page.js';
import {
  acquireFixtureBrowser,
  type FixtureContext,
  type FixtureScript,
  fixtureContext,
  MEET_LINK,
  releaseFixtureBrowser,
} from '../../../support/meet-pages.js';
import type { JoinOutcome, MeetingJoinSubjectFile } from '../../meeting-join.suite.js';

export const GOOGLE_MEET_PAGES_ID = 'channel.meet-browser:google_meet';

// The in-call page the joins land on: two people, captions on, and no caption from anyone else yet, so
// what a case hears is only what it had said.
const IN_CALL = 'microphone-problem';
const MORE_PEOPLE = 'participant-joined';

const SCRIPTS: Partial<Record<JoinOutcome, FixtureScript>> = {
  joined: { start: 'join-now', onClick: [{ label: '^join now$', show: IN_CALL }] },
  not_admitted: { start: 'ask-to-join', onClick: [{ label: '^ask to join$', show: 'request-denied' }] },
};
const LOBBY: FixtureScript = { start: 'ask-to-join' };

const voice: TtsAdapter = {
  id: 'fake',
  formats: ['wav'],
  maxChars: 4000,
  speak: async ({ text }) => ({ audio: Buffer.from(text), format: 'wav' }),
};

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

let browser: Promise<Browser> | undefined;

/** Closes the browser the subjects shared. The test file calls it when the suite is over. */
export async function closeGoogleMeetPages(): Promise<void> {
  if (!browser) return;
  browser = undefined;
  await releaseFixtureBrowser();
}

export const subject: MeetingJoinSubjectFile = {
  id: GOOGLE_MEET_PAGES_ID,
  abilities: { can_wait: true, labels_speakers: true, reports_participants: true },
  outcomes: ['joined', 'not_admitted'],
  // The joiner polls the page every 200 ms and holds a caption for 600 ms before handing it on.
  beat: () => pause(300),
  async create() {
    browser ??= acquireFixtureBrowser();
    const chromium = await browser;
    let script = SCRIPTS.joined as FixtureScript;
    let page: FixtureContext | undefined;
    let opened = 0;
    let closed = 0;
    let navigated = 0;
    let reads = 0;
    const meet = googleMeet(
      'no-profile',
      async () => voice,
      {
        now: () => Date.now(),
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (h) => clearTimeout(h as never),
      },
      async () => {
        opened += 1;
        const fixture = await fixtureContext(chromium, script);
        page = fixture;
        const close = fixture.context.close.bind(fixture.context);
        fixture.context.close = async (...args) => {
          closed += 1;
          navigated += fixture.navigations();
          await close(...args);
        };
        // Counts the joiner's reads of the page, so a change can wait until the joiner has seen the page before it.
        const newPage = fixture.context.newPage.bind(fixture.context);
        fixture.context.newPage = async () => {
          const made = await newPage();
          const evaluate = made.evaluate.bind(made) as (fn: unknown, arg?: unknown) => Promise<unknown>;
          made.evaluate = ((fn: unknown, arg?: unknown) => {
            if (fn === snapshot) reads += 1;
            return evaluate(fn, arg);
          }) as typeof made.evaluate;
          return made;
        };
        return fixture.context;
      },
    );
    const joiner = createMeetBrowserJoiner({
      botUrl: 'http://127.0.0.1:8765',
      clock: {
        now: () => Date.now(),
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (h) => clearTimeout(h as never),
      },
      meet,
    });
    /** Runs a change on the open page once `ready` holds; a change the page never became ready for is dropped. */
    const change = (
      ready: (fixture: FixtureContext) => Promise<boolean>,
      act: (fixture: FixtureContext) => Promise<void>,
    ) =>
      void (async () => {
        for (let i = 0; i < 200; i += 1) {
          if (page && (await ready(page).catch(() => false))) return act(page);
          await pause(50);
        }
      })().catch(() => {});
    const inCall = async (fixture: FixtureContext) =>
      (await fixture
        .page()
        ?.getByRole('button', { name: /^leave call/i })
        .isVisible()) === true;
    return {
      joiner,
      target: { platform: 'google_meet', link: MEET_LINK, displayName: 'Example Desk (AI assistant)' },
      platformCalls: () => opened + navigated + (page?.navigations() ?? 0),
      platformLeaves: () => closed,
      next(outcome) {
        script = SCRIPTS[outcome] ?? (SCRIPTS.joined as FixtureScript);
      },
      hold() {
        script = LOBBY;
      },
      admit() {
        change(
          async (fixture) => (await fixture.clicks()).includes('Ask to join'),
          (fixture) => fixture.show(IN_CALL),
        );
      },
      speak(text, speaker) {
        change(inCall, (fixture) => fixture.caption(speaker, text));
      },
      participantJoins() {
        // The joiner reports a rise in the count it has already read: the second read starts after the first is in.
        change(
          async () => reads >= 2,
          (fixture) => fixture.show(MORE_PEOPLE),
        );
      },
      dispose: () => joiner.dispose(),
    };
  },
};
