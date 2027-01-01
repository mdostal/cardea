// S10.16 — Two receptionists on one install scheduled for two overlapping meetings via plus-tag
// invites join and converse concurrently in the fake Meet harness with isolated browser process,
// profile directory, audio path, transcript, and memory (D10, D58).
import { Secret, type TtsAdapter } from '@cardea/conversation';
import type { BrowserContext } from 'playwright-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CONCIERGE_JOIN_BEFORE_SECONDS,
  createGoogleReader,
  plusTagAddress,
} from '../../src/adapters/calendar/google/index.js';
import { profileOf } from '../../src/adapters/channel/meet-browser/chrome.js';
import { googleMeet } from '../../src/adapters/channel/meet-browser/google-meet.js';
import { createMeetBrowserJoiner } from '../../src/adapters/channel/meet-browser/joiner.js';
import { installVoice, snapshot } from '../../src/adapters/channel/meet-browser/meet-page.js';
import type { ConversationHost, LiveConversation } from '../../src/contracts/channel.js';
import type { CallOutcome } from '../../src/contracts/outcome.js';
import type { ConversationEventBus } from '../../src/events/bus.js';
import type { JoinRules } from '../../src/meetings/rules.js';
import { createMeetingRunner } from '../../src/meetings/runner.js';
import { createMeetingScheduler } from '../../src/meetings/scheduler.js';
import { createMeetingStore } from '../../src/meetings/store.js';
import { createCalendarSync } from '../../src/meetings/sync.js';
import { meetingsOf } from '../../src/settings/schema.js';
import type { Slug } from '../../src/store/slug.js';
import { homeWith } from '../calls-store/fixtures.js';
import { builtinMemoryOf } from '../knowledge/support.js';
import { CLIENT_ID, fakeGoogle, googleEvent } from '../support/fake-google-calendar.js';
import { meetingClock, settle } from './rig.js';

const CONCIERGE = 'concierge@example.com';
const NOW = Date.parse('2026-12-15T14:00:00.000Z');
const OVERLAP_START = '2026-12-15T15:00:00.000Z';

const rulesFor = (inviteAddress: string): JoinRules => ({
  settings: {
    ...meetingsOf({}),
    select: 'attendee',
    invite_address: inviteAddress,
    auto_join: 'anyone',
    join_before_seconds: CONCIERGE_JOIN_BEFORE_SECONDS,
  },
  countries: ['US'],
  wayIn: () => 'usable',
  notesByPhone: false,
  takesLastCall: () => false,
  notesPossible: false,
  forNotes: () => undefined,
  operatorAddresses: [],
});

interface FakeChromeMeeting {
  browserId: string;
  profileDir: string;
  openedDirs: string[];
  spoken: string[];
  audioPlayed: string[];
  close: ReturnType<typeof vi.fn>;
  joiner: ReturnType<typeof createMeetBrowserJoiner>;
  clock: ReturnType<typeof meetingClock>;
  page: {
    addInitScript: ReturnType<typeof vi.fn>;
    goto: ReturnType<typeof vi.fn>;
  };
}

function createFakeChromeMeeting(opts: {
  browserId: string;
  scopeDir: string;
  meetingLink: string;
  guestSpeaker: string;
  guestLine: string;
}): FakeChromeMeeting {
  const clock = meetingClock();
  const openedDirs: string[] = [];
  const spoken: string[] = [];
  const audioPlayed: string[] = [];

  const voice: TtsAdapter = {
    id: `fake-tts-${opts.browserId}`,
    formats: ['wav'],
    maxChars: 4000,
    async speak({ text }) {
      spoken.push(text);
      return { audio: Buffer.from(`${opts.browserId}:${text}`), format: 'wav' };
    },
  };

  const close = vi.fn(async () => {});
  const locator = (name: RegExp) => ({
    first() {
      return this;
    },
    or() {
      return this;
    },
    async isVisible() {
      return ['Leave call', 'Join now', 'Turn on captions'].some((x) => name.test(x));
    },
    async click() {},
    async innerText() {
      return 'Join now';
    },
    async waitFor() {},
  });

  const page = {
    getByRole: (_: string, o: { name: RegExp }) => locator(o.name),
    getByText: locator,
    addInitScript: vi.fn(),
    goto: vi.fn(),
    url: () => opts.meetingLink,
    async evaluate(fn: unknown, data?: string) {
      if (data) audioPlayed.push(Buffer.from(data, 'base64').toString());
      if (fn === snapshot) {
        return {
          count: 2,
          captions: [{ id: 1, speaker: opts.guestSpeaker, text: opts.guestLine }],
        };
      }
      return true;
    },
  };

  const open = vi.fn(async (dir: string) => {
    openedDirs.push(profileOf(dir));
    return {
      close,
      newPage: async () => page,
    } as unknown as BrowserContext;
  });

  const meet = googleMeet(opts.scopeDir, async () => voice, clock, open);
  const joiner = createMeetBrowserJoiner({ botUrl: 'http://127.0.0.1:8765', clock, meet });

  return {
    browserId: opts.browserId,
    profileDir: profileOf(opts.scopeDir),
    openedDirs,
    spoken,
    audioPlayed,
    close,
    joiner,
    clock,
    page,
  };
}

describe('S10.16: two receptionists in two overlapping meetings at once', () => {
  const closers: (() => Promise<void>)[] = [];

  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
  });

  it('joins and converses concurrently via plus-tag invites with isolated browser, profile, audio, transcript, and memory', async () => {
    const install = await homeWith(['alpha', 'beta']);
    const storeAlpha = await install.stores.get(install.slugs.alpha as Slug);
    const storeBeta = await install.stores.get(install.slugs.beta as Slug);
    const memAlpha = await builtinMemoryOf(storeAlpha, 'alpha');
    const memBeta = await builtinMemoryOf(storeBeta, 'beta');

    const google = await fakeGoogle([
      googleEvent('alpha-overlap@example.com', OVERLAP_START, {
        summary: 'Alpha overlapping call',
        attendees: [{ email: plusTagAddress(CONCIERGE, 'alpha') }],
        hangoutLink: 'https://meet.google.com/aaa-bbbb-ccc',
      }),
      googleEvent('beta-overlap@example.com', OVERLAP_START, {
        summary: 'Beta overlapping call',
        attendees: [{ email: plusTagAddress(CONCIERGE, 'beta') }],
        hangoutLink: 'https://meet.google.com/ddd-eeee-fff',
      }),
    ]);
    closers.push(() => google.close());

    let nowMs = NOW;
    const sharedReader = createGoogleReader({
      settings: { clientId: CLIENT_ID, calendar: 'primary' },
      clientSecret: async () => Secret.of(google.clientSecret),
      refreshToken: async () => Secret.of(google.refreshToken),
      fetchImpl: google.fetchImpl,
      now: () => nowMs,
    });

    const mStoreAlpha = createMeetingStore(storeAlpha, () => nowMs);
    const mStoreBeta = createMeetingStore(storeBeta, () => nowMs);

    const syncAlpha = createCalendarSync({
      reader: async () => sharedReader,
      store: mStoreAlpha,
      rules: async () => rulesFor(plusTagAddress(CONCIERGE, 'alpha')),
      publish: () => {},
      report: async () => {},
      now: () => nowMs,
    });
    const syncBeta = createCalendarSync({
      reader: async () => sharedReader,
      store: mStoreBeta,
      rules: async () => rulesFor(plusTagAddress(CONCIERGE, 'beta')),
      publish: () => {},
      report: async () => {},
      now: () => nowMs,
    });

    await Promise.all([syncAlpha.run(), syncBeta.run()]);

    const published: { scopeId: string; meetingId: string; state: string }[] = [];
    const events: Pick<ConversationEventBus, 'publishMeeting' | 'subscribe'> = {
      subscribe: () => () => {},
      publishMeeting(e) {
        if (e.type === 'meeting.state') {
          published.push({ scopeId: e.scopeId, meetingId: e.meetingId, state: e.data.state });
        }
        return { ...e, seq: published.length, at: new Date().toISOString() };
      },
    };

    const alphaDir = `${install.home}/receptionists/alpha/adapters/channel.meet-browser`;
    const betaDir = `${install.home}/receptionists/beta/adapters/channel.meet-browser`;

    const alphaChrome = createFakeChromeMeeting({
      browserId: 'browser-alpha',
      scopeDir: alphaDir,
      meetingLink: 'https://meet.google.com/aaa-bbbb-ccc',
      guestSpeaker: 'Guest One',
      guestLine: 'Alpha-only secret question about quarterly audit?',
    });
    const betaChrome = createFakeChromeMeeting({
      browserId: 'browser-beta',
      scopeDir: betaDir,
      meetingLink: 'https://meet.google.com/ddd-eeee-fff',
      guestSpeaker: 'Guest Two',
      guestLine: 'Beta-only secret question about product launch?',
    });

    const alphaTurns: string[] = [];
    const betaTurns: string[] = [];

    const makeHost = (
      slug: string,
      openingLine: string,
      replyTag: string,
      turns: string[],
      memory: Awaited<ReturnType<typeof builtinMemoryOf>>,
    ): ConversationHost => ({
      async begin(): Promise<LiveConversation> {
        const abort = new AbortController();
        return {
          sessionId: `sess-${slug}`,
          signal: abort.signal,
          openingLine,
          tick: () => undefined,
          outcome: () => undefined,
          async *handler(turn) {
            const text = turn.parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
            turns.push(text);
            await memory.put(`last_note_${slug}`, `${replyTag}: ${text}`, {
              contact: { ...turn.contact, assurance: 'verified' },
              visibility: 'private',
              provenance: 'transcript',
            });
            yield {
              type: 'reply',
              reply: {
                sessionId: `sess-${slug}`,
                parts: [{ type: 'text', text: `${replyTag} reply to: ${text}`, origin: 'system_notice' }],
              },
            };
          },
          async finish() {
            return {} as CallOutcome;
          },
        };
      },
    });

    const runnerAlpha = createMeetingRunner({
      scopeId: 'alpha',
      receptionistName: 'Alpha',
      answersFor: 'Example Co',
      displayName: 'Alpha (AI assistant)',
      openingLine: 'Hello from Alpha.',
      salt: 'salt-alpha-16',
      joiners: [{ id: 'channel.meet-browser', joiner: alphaChrome.joiner }],
      clock: alphaChrome.clock,
      store: mStoreAlpha,
      host: makeHost('alpha', 'Hello from Alpha.', '[Alpha]', alphaTurns, memAlpha),
      events,
    });

    const runnerBeta = createMeetingRunner({
      scopeId: 'beta',
      receptionistName: 'Beta',
      answersFor: 'Example Co',
      displayName: 'Beta (AI assistant)',
      openingLine: 'Hello from Beta.',
      salt: 'salt-beta-16',
      joiners: [{ id: 'channel.meet-browser', joiner: betaChrome.joiner }],
      clock: betaChrome.clock,
      store: mStoreBeta,
      host: makeHost('beta', 'Hello from Beta.', '[Beta]', betaTurns, memBeta),
      events,
    });

    const startedRuns: {
      alpha?: ReturnType<typeof runnerAlpha.start>;
      beta?: ReturnType<typeof runnerBeta.start>;
      alphaId?: string;
      betaId?: string;
    } = {};

    const schedAlpha = createMeetingScheduler({
      store: mStoreAlpha,
      rules: async () => rulesFor(plusTagAddress(CONCIERGE, 'alpha')),
      publish: () => {},
      join: (m) => {
        startedRuns.alphaId = m.id;
        startedRuns.alpha = runnerAlpha.start({
          meetingId: m.id,
          source: { eventUid: m.eventUid },
          target: { platform: 'google_meet', link: 'https://meet.google.com/aaa-bbbb-ccc' },
        });
      },
      now: () => nowMs,
    });

    const schedBeta = createMeetingScheduler({
      store: mStoreBeta,
      rules: async () => rulesFor(plusTagAddress(CONCIERGE, 'beta')),
      publish: () => {},
      join: (m) => {
        startedRuns.betaId = m.id;
        startedRuns.beta = runnerBeta.start({
          meetingId: m.id,
          source: { eventUid: m.eventUid },
          target: { platform: 'google_meet', link: 'https://meet.google.com/ddd-eeee-fff' },
        });
      },
      now: () => nowMs,
    });

    // Advance clock to 60 s before the overlapping start time; both schedulers fire concurrently.
    nowMs = Date.parse(OVERLAP_START) - CONCIERGE_JOIN_BEFORE_SECONDS * 1_000;
    await Promise.all([schedAlpha.look(), schedBeta.look()]);
    expect(startedRuns.alpha).toBeDefined();
    expect(startedRuns.beta).toBeDefined();

    await settle();

    // Both receptionists are in_meeting concurrently with distinct browser processes, profiles, and audio paths.
    expect(alphaChrome.page.addInitScript).toHaveBeenCalledWith(
      installVoice,
      expect.objectContaining({ displayName: 'Alpha (AI assistant)' }),
    );
    expect(betaChrome.page.addInitScript).toHaveBeenCalledWith(
      installVoice,
      expect.objectContaining({ displayName: 'Beta (AI assistant)' }),
    );
    expect(alphaChrome.openedDirs).toEqual([alphaChrome.profileDir]);
    expect(betaChrome.openedDirs).toEqual([betaChrome.profileDir]);
    expect(alphaChrome.profileDir).not.toBe(betaChrome.profileDir);
    expect(alphaChrome.page.goto.mock.calls[0]?.[0]).toBe('https://meet.google.com/aaa-bbbb-ccc');
    expect(betaChrome.page.goto.mock.calls[0]?.[0]).toBe('https://meet.google.com/ddd-eeee-fff');

    // Poll captions concurrently in both meetings so both hear their guest and reply.
    for (let n = 0; n < 10 && (alphaChrome.spoken.length < 2 || betaChrome.spoken.length < 2); n++) {
      alphaChrome.clock.elapse(200);
      betaChrome.clock.elapse(200);
      await settle();
    }

    // Both calls received their own turn and spoke their own reply through their own audio path.
    expect(alphaTurns).toEqual(['Alpha-only secret question about quarterly audit?']);
    expect(betaTurns).toEqual(['Beta-only secret question about product launch?']);

    expect(alphaChrome.spoken).toHaveLength(2);
    expect(alphaChrome.spoken[0]).toContain('Hello from Alpha.');
    expect(alphaChrome.spoken[1]).toBe('[Alpha] reply to: Alpha-only secret question about quarterly audit?');
    expect(alphaChrome.audioPlayed.every((a) => a.startsWith('browser-alpha:'))).toBe(true);

    expect(betaChrome.spoken).toHaveLength(2);
    expect(betaChrome.spoken[0]).toContain('Hello from Beta.');
    expect(betaChrome.spoken[1]).toBe('[Beta] reply to: Beta-only secret question about product launch?');
    expect(betaChrome.audioPlayed.every((a) => a.startsWith('browser-beta:'))).toBe(true);

    // Zero cross-talk in transcripts or audio.
    expect(JSON.stringify(alphaChrome.spoken)).not.toContain('Beta');
    expect(JSON.stringify(alphaChrome.spoken)).not.toContain('product launch');
    expect(JSON.stringify(betaChrome.spoken)).not.toContain('Alpha');
    expect(JSON.stringify(betaChrome.spoken)).not.toContain('quarterly audit');

    // Zero cross-talk in receptionist-scoped memory.
    const alphaMemRows = await storeAlpha.all<{ value: string }>('select value from adapter_kv');
    const betaMemRows = await storeBeta.all<{ value: string }>('select value from adapter_kv');
    expect(JSON.stringify(alphaMemRows)).toContain('quarterly audit');
    expect(JSON.stringify(alphaMemRows)).not.toContain('product launch');
    expect(JSON.stringify(betaMemRows)).toContain('product launch');
    expect(JSON.stringify(betaMemRows)).not.toContain('quarterly audit');

    // Leave both meetings concurrently and verify clean teardown.
    const { alpha: runAlpha, beta: runBeta, alphaId, betaId } = startedRuns;
    if (!runAlpha || !runBeta || !alphaId || !betaId) throw new Error('expected both runs to start');
    const [resAlpha, resBeta] = await Promise.all([runAlpha.leave('operator'), runBeta.leave('operator')]);
    await Promise.all([alphaChrome.joiner.dispose(), betaChrome.joiner.dispose()]);

    expect(resAlpha).toEqual({ state: 'ended', reason: 'operator', joinerId: 'channel.meet-browser' });
    expect(resBeta).toEqual({ state: 'ended', reason: 'operator', joinerId: 'channel.meet-browser' });
    expect(alphaChrome.close).toHaveBeenCalledTimes(1);
    expect(betaChrome.close).toHaveBeenCalledTimes(1);
    expect(alphaChrome.clock.pending()).toBe(0);
    expect(betaChrome.clock.pending()).toBe(0);

    const histAlpha = await mStoreAlpha.history(alphaId);
    const histBeta = await mStoreBeta.history(betaId);
    expect(histAlpha.map((h) => h.state)).toEqual(['scheduled', 'joining', 'in_meeting', 'ended']);
    expect(histBeta.map((h) => h.state)).toEqual(['scheduled', 'joining', 'in_meeting', 'ended']);

    expect(published.filter((e) => e.scopeId === 'alpha').map((e) => e.state)).toContain('in_meeting');
    expect(published.filter((e) => e.scopeId === 'beta').map((e) => e.state)).toContain('in_meeting');
  });
});
