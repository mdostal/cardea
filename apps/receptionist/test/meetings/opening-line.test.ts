// D4.23 — Given an opening line and a display name, When it joins by each way in, Then those are the
// first words and the name, followed by what is being kept.
// D4.24 — Given an opening line that presents it as a person, When a participant sincerely asks whether
// it is one, Then the rules it is given still say to answer that it is an automated assistant.
import { describe, expect, it } from 'vitest';
import type { ConversationHost } from '../../src/contracts/channel.js';
import type { MeetingJoiner, MeetingJoinTarget, MeetingMedia } from '../../src/contracts/meeting.js';
import {
  meetingAnnouncement,
  meetingLeavingLine,
  meetingOpening,
  meetingTakeoverLines,
} from '../../src/meetings/behaviour/lines.js';
import { createMeetingRunner, meetingDisplayName } from '../../src/meetings/runner.js';
import { fixedRulesText } from '../../src/screening/rules-text.js';

function fakeClock() {
  let now = 1_000;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
  };
}

describe('D4.23: meetings.opening_line and meetings.display_name', () => {
  it('uses custom opening line with {name} and {answers_for} followed by kept notice, and drops AI suffix on leave/takeover', () => {
    const names = {
      receptionistName: 'Robin',
      answersFor: 'Example Studio',
      openingLine: 'Good afternoon, {name} here for {answers_for}.',
    };
    const opening = meetingOpening(names, { notes: true, audio: false }, true);
    expect(
      opening.startsWith('Good afternoon, Robin here for Example Studio. I keep notes of this conversation.'),
    ).toBe(true);

    const withAudio = meetingAnnouncement(names, { notes: true, audio: true });
    expect(withAudio).toContain('Good afternoon, Robin here for Example Studio.');
    expect(withAudio).toContain('The audio of this meeting is being recorded');

    expect(meetingLeavingLine('Robin', true)).toBe('This is Robin. I am leaving the meeting now. Goodbye.');
    expect(meetingLeavingLine('Robin', false)).toBe(
      'This is Robin, the AI assistant. I am leaving the meeting now. Goodbye.',
    );
    expect(meetingTakeoverLines(names).released).toBe('This is Robin again.');
  });

  it('passes custom display_name without (AI assistant) and custom opening_line to both text and runtime joiners', async () => {
    for (const kind of ['text', 'runtime'] as const) {
      let seenTarget: MeetingJoinTarget | undefined;
      let spokenOpening: string | undefined;

      const joiner: MeetingJoiner = {
        abilities: { can_wait: false, labels_speakers: false, reports_participants: false },
        canJoin: () => true,
        async join({ target }) {
          seenTarget = target;
          const media: MeetingMedia =
            kind === 'text'
              ? {
                  kind: 'text',
                  onState: () => {},
                  onUtterance: () => {},
                  speak: async (text) => {
                    spokenOpening ??= text;
                  },
                  interrupt: () => {},
                  close: async () => {},
                }
              : {
                  kind: 'runtime',
                  onState: () => {},
                  attach: async (conv) => {
                    spokenOpening = conv.openingLine;
                  },
                  close: async () => {},
                };
          return { state: 'joined', media };
        },
        leave: async () => {},
      };

      const host: ConversationHost = {
        async begin() {
          const ac = new AbortController();
          return {
            sessionId: 'sess_1',
            signal: ac.signal,
            outcome: () => undefined,
            async *handler() {},
            tick: () => ({ verdict: 'allow' as const, reason: 'ok' as never }),
            finish: async () => ({}) as never,
          };
        },
      };

      const runner = createMeetingRunner({
        scopeId: 'studio',
        receptionistName: 'Robin',
        answersFor: 'Example Studio',
        displayName: 'Robin Front Desk',
        openingLine: 'Welcome, this is {name} at {answers_for}.',
        salt: 'salt',
        joiners: [{ id: `channel.${kind}`, joiner }],
        clock: fakeClock(),
        store: { record: async () => {} },
        host,
        events: { subscribe: () => () => {}, publishMeeting: (() => ({})) as never },
      });

      const run = runner.start({
        meetingId: `m_${kind}`,
        source: { manual: { link: 'https://example.zoom.us/j/1234567890' } },
        target: { platform: 'zoom', link: 'https://example.zoom.us/j/1234567890' },
      });

      // Wait briefly for join + begin to run, then leave.
      await new Promise((r) => setTimeout(r, 20));
      await run.leave('operator');

      expect(seenTarget?.displayName).toBe('Robin Front Desk');
      expect(seenTarget?.displayName).not.toContain('(AI assistant)');
      expect(spokenOpening).toBeDefined();
      expect(
        spokenOpening?.startsWith('Welcome, this is Robin at Example Studio. I keep notes of this conversation.'),
      ).toBe(true);
    }
  });

  it('defaults display name to include (AI assistant) when displayName is not set', () => {
    expect(meetingDisplayName('Robin')).toBe('Robin (AI assistant)');
    expect(meetingDisplayName('Robin', 'Robin Front Desk')).toBe('Robin Front Desk');
  });
});

describe('D4.24: fixed safety rule for truthful AI disclosure is untouched', () => {
  it('still tells the model it is an automated assistant even when the operator sets a human-like opening line', () => {
    const names = {
      receptionistName: 'Robin',
      answersFor: 'Example Studio',
      openingLine: "Hi, I'm Robin from Example Studio.",
    };
    const opening = meetingOpening(names, { notes: true, audio: false }, true);
    expect(opening).toContain("Hi, I'm Robin from Example Studio.");
    expect(opening).toContain('I keep notes of this conversation.');

    const rules = fixedRulesText(false, '1', undefined, 'meeting');
    expect(rules).toContain(
      'If the caller sincerely asks whether you are a person or an automated assistant, say that you are an automated assistant. Never claim to be a human.',
    );
  });
});
