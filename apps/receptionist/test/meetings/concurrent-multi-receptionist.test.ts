import type { ContactRef, ReplyEvent, Turn } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import type { ConversationHost, LiveConversation } from '../../src/contracts/channel.js';
import type {
  JoinResult,
  MeetingJoiner,
  MeetingStateSignal,
  MeetingUtterance,
  TextMeetingMedia,
} from '../../src/contracts/meeting.js';
import type { CallOutcome } from '../../src/contracts/outcome.js';
import type { ConversationEventBus } from '../../src/events/bus.js';
import { limitOf } from '../../src/meetings/policy.js';
import { createMeetingRunner, type MeetingRunnerClock } from '../../src/meetings/runner.js';
import { atItsStart } from '../../src/meetings/scheduler.js';
import {
  INSTALL_MAX_CONCURRENT_MEETINGS,
  installMaxConcurrentMeetings,
  parseInstallSetting,
} from '../../src/settings/install.js';
import { meetingsOf, SettingsError } from '../../src/settings/schema.js';
import { meetingStore } from './store-rig.js';

interface FakeMediaHarness {
  media: TextMeetingMedia;
  spoken: string[];
  emitUtterance(utterance: MeetingUtterance): void;
  emitState(signal: MeetingStateSignal): void;
  closed: boolean;
}

function createFakeTextMedia(): FakeMediaHarness {
  const spoken: string[] = [];
  const utteranceListeners = new Set<(u: MeetingUtterance) => void>();
  const stateListeners = new Set<(s: MeetingStateSignal) => void>();
  let closed = false;

  const media: TextMeetingMedia = {
    kind: 'text',
    onUtterance(fn) {
      utteranceListeners.add(fn);
    },
    onState(fn) {
      stateListeners.add(fn);
    },
    async speak(text) {
      spoken.push(text);
    },
    interrupt() {},
    async close() {
      closed = true;
    },
  };

  return {
    media,
    spoken,
    emitUtterance(u) {
      for (const fn of utteranceListeners) fn(u);
    },
    emitState(s) {
      for (const fn of stateListeners) fn(s);
    },
    get closed() {
      return closed;
    },
  };
}

function createManualClock(startMs = Date.parse('2026-12-15T16:00:00.000Z')): MeetingRunnerClock {
  const nowMs = startMs;
  let nextId = 1;
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  return {
    now: () => nowMs,
    setTimeout(fn, ms) {
      const id = nextId++;
      const handle = setTimeout(fn, Math.min(ms, 50));
      timers.set(id, handle);
      return id;
    },
    clearTimeout(handle) {
      const id = handle as number;
      const t = timers.get(id);
      if (t !== undefined) clearTimeout(t);
      timers.delete(id);
    },
    setInterval() {
      return nextId++;
    },
    clearInterval() {},
  };
}

describe('concurrent multi-receptionist meetings (PANT-2613)', () => {
  it('runs 3 distinct receptionists (Marlow, Rowan, Nora) in overlapping meetings with zero cross-talk or DB lock errors', async () => {
    const published: { scopeId: string; meetingId: string; state: string }[] = [];
    const bus: Pick<ConversationEventBus, 'publishMeeting' | 'subscribe'> = {
      subscribe: () => () => {},
      publishMeeting(event) {
        if (event.type === 'meeting.state') {
          published.push({ scopeId: event.scopeId, meetingId: event.meetingId, state: event.data.state });
        }
        return { ...event, seq: published.length, at: new Date().toISOString() };
      },
    };

    const roster = [
      {
        slug: 'marlow',
        receptionistName: 'Marlow',
        answersFor: 'Example Co',
        displayName: 'Marlow — Front Desk',
        openingLine: 'Hi, I am Marlow from Example Co front desk.',
        salt: 'salt-marlow-001',
        link: 'https://meet.google.com/aaa-bbbb-ccc',
        replyPrefix: '[Marlow]',
        guestText: 'Hello Marlow, I have a general inquiry.',
        leaveMode: 'operator' as const,
      },
      {
        slug: 'rowan',
        receptionistName: 'Rowan',
        answersFor: 'Example Co',
        displayName: 'Rowan — Technical Demo',
        openingLine: 'Hey, I am Rowan here to run your technical demo.',
        salt: 'salt-rowan-002',
        link: 'https://meet.google.com/ddd-eeee-fff',
        replyPrefix: '[Rowan]',
        guestText: 'Hi Rowan, can you walk me through the architecture?',
        leaveMode: 'ended' as const,
      },
      {
        slug: 'nora',
        receptionistName: 'Nora',
        answersFor: 'Example Co',
        displayName: 'Nora — Scheduling',
        openingLine: 'Hello, I am Nora with Example Co scheduling.',
        salt: 'salt-nora-003',
        link: 'https://meet.google.com/ggg-hhhh-iii',
        replyPrefix: '[Nora]',
        guestText: 'Hi Nora, I would like to book a follow-up.',
        leaveMode: 'handed_over' as const,
      },
    ];

    const clock = createManualClock();
    const startsAt = new Date(clock.now()).toISOString();
    const endsAt = new Date(clock.now() + 30 * 60_000).toISOString();

    const active = await Promise.all(
      roster.map(async (persona) => {
        const { store: ms } = await meetingStore(() => clock.now());
        const { id: meetingId } = await ms.put(
          {
            origin: 'operator',
            eventUid: `manual:${persona.slug}`,
            originalStart: startsAt,
            sequence: 0,
            startsAt,
            endsAt,
            platform: 'google_meet',
            target: { link: persona.link },
          },
          () => ({ act: 'join', reason: 'operator' }),
        );

        const harness = createFakeTextMedia();
        const receivedTurns: { contact: ContactRef; text: string }[] = [];
        const joinInputs: Parameters<MeetingJoiner['join']>[0][] = [];
        const joiner: MeetingJoiner = {
          abilities: { can_wait: true, labels_speakers: true, reports_participants: true },
          canJoin: () => true,
          async join(input): Promise<JoinResult> {
            joinInputs.push(input);
            return { state: 'joined', media: harness.media };
          },
          async leave() {},
        };

        const host: ConversationHost = {
          async begin(): Promise<LiveConversation> {
            const abort = new AbortController();
            const outcome = {} as CallOutcome;
            return {
              sessionId: `sess-${persona.slug}`,
              signal: abort.signal,
              openingLine: persona.openingLine,
              tick: () => undefined,
              outcome: () => undefined,
              async *handler(turn: Turn): AsyncIterable<ReplyEvent> {
                const text = turn.parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
                receivedTurns.push({ contact: turn.contact, text });
                yield {
                  type: 'reply',
                  reply: {
                    sessionId: `sess-${persona.slug}`,
                    parts: [{ type: 'text', text: `${persona.replyPrefix} heard: ${text}`, origin: 'system_notice' }],
                  },
                };
              },
              async finish() {
                return outcome;
              },
            };
          },
        };

        const runner = createMeetingRunner({
          scopeId: persona.slug,
          receptionistName: persona.receptionistName,
          answersFor: persona.answersFor,
          displayName: persona.displayName,
          openingLine: persona.openingLine,
          salt: persona.salt,
          joiners: [{ id: 'channel.meet-browser', joiner }],
          clock,
          store: ms,
          host,
          events: bus,
        });

        const run = runner.start({
          meetingId,
          // Deliberately pass the same source to verify per-receptionist contact salt isolation
          source: { eventUid: 'shared-event-uid-for-isolation-check' },
          target: { platform: 'google_meet', link: persona.link },
        });

        return { persona, meetingStore: ms, meetingId, harness, receivedTurns, joinInputs, run };
      }),
    );

    // Wait for all 3 to announce their opening lines simultaneously
    await Promise.all(
      active.map(async ({ run }) => {
        for (let i = 0; i < 50 && run.textSession() === undefined; i++) {
          await new Promise((r) => setTimeout(r, 5));
        }
        await run.textSession()?.announced;
      }),
    );

    // Verify all 3 are in_meeting simultaneously with distinct display names and opening lines
    for (const item of active) {
      const stored = await item.meetingStore.get(item.meetingId);
      expect(stored?.state).toBe('in_meeting');
      expect(item.joinInputs[0]?.target.displayName).toBe(item.persona.displayName);
      expect(item.harness.spoken[0]).toContain(item.persona.openingLine);
    }

    // Send interleaved utterances to all 3 concurrent meetings
    for (const item of active) {
      item.harness.emitUtterance({ kind: 'speech', text: item.persona.guestText, speaker: 'Guest' });
    }

    // Wait for all 3 to process their turn and speak their reply
    await Promise.all(
      active.map(async ({ harness }) => {
        for (let i = 0; i < 50 && harness.spoken.length < 2; i++) {
          await new Promise((r) => setTimeout(r, 5));
        }
      }),
    );

    // Verify zero cross-talk and strict contact isolation (distinct contactIds despite identical eventUid)
    const contactIds = new Set<string>();
    for (const item of active) {
      expect(item.receivedTurns).toHaveLength(1);
      expect(item.receivedTurns[0]?.text).toBe(item.persona.guestText);
      contactIds.add(item.receivedTurns[0]?.contact.contactId ?? '');
      expect(item.harness.spoken[1]).toBe(`${item.persona.replyPrefix} heard: ${item.persona.guestText}`);
    }
    expect(contactIds.size).toBe(3);

    // End each meeting independently
    const results = await Promise.all(
      active.map(async (item) => {
        if (item.persona.leaveMode === 'ended') {
          item.harness.emitState('ended');
          return item.run.done;
        }
        return item.run.leave(item.persona.leaveMode);
      }),
    );

    expect(results[0]).toEqual({ state: 'ended', reason: 'operator', joinerId: 'channel.meet-browser' });
    expect(results[1]).toEqual({ state: 'ended', reason: 'ended', joinerId: 'channel.meet-browser' });
    expect(results[2]).toEqual({ state: 'ended', reason: 'handed_over', joinerId: 'channel.meet-browser' });

    // Verify clean SQLite history for each receptionist
    for (const item of active) {
      const history = await item.meetingStore.history(item.meetingId);
      expect(history.map((h) => h.state)).toEqual(['scheduled', 'joining', 'in_meeting', 'ended']);
      expect(item.harness.closed).toBe(true);
    }

    // Verify all 3 scopes published in_meeting and left events
    for (const persona of roster) {
      const states = published.filter((e) => e.scopeId === persona.slug).map((e) => e.state);
      expect(states).toContain('in_meeting');
      expect(states).toContain('left');
    }
  });

  it('enforces configurable per-receptionist max_concurrent_meetings in policy and scheduler', () => {
    const now = Date.parse('2026-12-15T16:00:00.000Z');
    const startsAt = now + 60_000;
    const endsAt = startsAt + 30 * 60_000;

    // Default cap is 1: 1 overlapping meeting returns 'busy'
    const defaults = meetingsOf({});
    expect(defaults.max_concurrent_meetings).toBe(1);
    expect(
      limitOf(
        { startsAt, endsAt, wayIn: 'usable', cancelled: false },
        defaults,
        { joins: 1, taken: [{ startsAt, endsAt }] },
        now,
      ),
    ).toBe('busy');

    // Raised cap to 3: 2 overlapping meetings are allowed, 3rd returns 'busy'
    const cap3 = meetingsOf({ meetings: { max_concurrent_meetings: 3 } });
    expect(cap3.max_concurrent_meetings).toBe(3);
    expect(
      limitOf(
        { startsAt, endsAt, wayIn: 'usable', cancelled: false },
        cap3,
        {
          joins: 2,
          taken: [
            { startsAt, endsAt },
            { startsAt, endsAt },
          ],
        },
        now,
      ),
    ).toBeUndefined();
    expect(
      limitOf(
        { startsAt, endsAt, wayIn: 'usable', cancelled: false },
        cap3,
        {
          joins: 3,
          taken: [
            { startsAt, endsAt },
            { startsAt, endsAt },
            { startsAt, endsAt },
          ],
        },
        now,
      ),
    ).toBe('busy');

    // Scheduler respects activeCount against max_concurrent_meetings
    const decide = atItsStart(
      {
        settings: cap3,
        countries: ['US'],
        wayIn: () => 'usable',
        notesByPhone: false,
        takesLastCall: () => false,
        notesPossible: false,
        forNotes: () => undefined,
        operatorAddresses: [],
      },
      startsAt,
    );
    const scheduledMeeting = {
      id: 'm1',
      origin: 'invitation' as const,
      eventUid: 'ev1',
      originalStart: new Date(startsAt).toISOString(),
      sequence: 0,
      startsAt: new Date(startsAt).toISOString(),
      endsAt: new Date(endsAt).toISOString(),
      state: 'scheduled' as const,
      reason: null,
      platform: 'google_meet' as const,
      wayIn: 'link' as const,
      joinerId: null,
    };
    expect(decide({ meeting: scheduledMeeting, target: {}, joined: 2, occupied: true, activeCount: 2 })).toEqual({
      to: 'joining',
    });
    expect(
      decide({ meeting: scheduledMeeting, target: {}, joined: 3, occupied: true, activeCount: 3 }),
    ).toBeUndefined();
  });

  it('validates and reads install-wide max_concurrent_meetings', () => {
    expect(parseInstallSetting('max_concurrent_meetings', '8')).toEqual({
      key: 'max_concurrent_meetings',
      value: '8',
    });
    expect(() => parseInstallSetting('max_concurrent_meetings', '0')).toThrow(SettingsError);
    expect(() => parseInstallSetting('max_concurrent_meetings', '51')).toThrow(SettingsError);
    expect(() => parseInstallSetting('max_concurrent_meetings', 'abc')).toThrow(SettingsError);
    expect(installMaxConcurrentMeetings({})).toBe(INSTALL_MAX_CONCURRENT_MEETINGS.default);
    expect(installMaxConcurrentMeetings({ max_concurrent_meetings: '12' })).toBe(12);
  });
});
