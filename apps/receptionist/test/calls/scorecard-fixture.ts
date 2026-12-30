// The call of 22 December that was scored 33 by hand (s16), as a placeholder: the same turns, timings and
// kinds of reply. Cardea's own fixed lines are its own; every other sentence is written anew and every name invented. Used by the judge's tests and by
// scripts/judge-calibration.ts.
import type { StoredCall, StoredTurn } from '../../src/calls/records.js';
import type { CallEvent } from '../../src/events/sqlite-event-store.js';

/** The hand score of each area, from the epic's plan. Their weighted sum is 33. */
export const HAND_SCORES = {
  hearing_speed: 90,
  notes: 80,
  opening: 40,
  manner: 30,
  showing: 25,
  moving_on: 10,
  answering: 5,
  ending: 0,
} as const;
export const CALIBRATION = { low: 23, high: 43, spread: 8 } as const;

export const CALL_ID = 'call-calibration';
const START = Date.parse('2026-12-22T10:00:00.000Z');
const iso = (seconds: number) => new Date(START + Math.round(seconds * 1000)).toISOString();

const OPENING =
  'Hello, this is Example Studio, an AI assistant answering for Example Studio. I keep notes of this conversation. Say "stop recording" at any time and I stop. I am here to take notes for Example Studio and to help where I can. What would you like to talk about?';

type Line = [at: number, who: 'them' | 'us', text: string];
const LINES: readonly Line[] = [
  [0, 'us', OPENING],
  [33.5, 'us', `Welcome to everyone who just joined. ${OPENING}`],
  [
    51,
    'them',
    'Hi. So, I would like to know more about Example Studio, what it sells and does, to see where it could fit into our week.',
  ],
  [51.8, 'us', 'I hear you want to know more about Example Studio.'],
  [66.3, 'them', 'Right, could you could you tell me?'],
  [67.4, 'us', 'I do not have an answer to that.'],
  [73.5, 'them', 'Ah.'],
  [
    81.8,
    'them',
    'So what can you help me with? Why Why are you on this call if er if you know nothing about Example Studio?',
  ],
  [82.7, 'us', 'I can take down your details and hand over a message.'],
  [89.1, 'them', 'Fine.'],
  [
    109.1,
    'them',
    "I'm Sam. I work at Example Studio, the North Office, and I wanted a chat where you walked me through what is happening at Example Studio so I could see how to connect with it.",
  ],
  [
    110.2,
    'us',
    'Sam, I hear you would like a walk through Example Studio, but I do not have an answer to that. Have I got the name right: Sam?',
  ],
  [123.6, 'them', 'Yes, so what information have you got?'],
  [124.8, 'us', 'I do not have anything else to tell you.'],
  [131.2, 'them', 'Right.'],
  [136.4, 'them', 'Okay, er, thanks for your time. Did you get all my details?'],
  [
    137.5,
    'us',
    'I wrote down that you are Sam, from Example Studio, the North Office, and you called because you wanted a chat where you walked me through what is happening at Example Studio so I could see how to connect with it.',
  ],
  [163.1, 'them', 'Sure, but I had hoped you would share it so we could go back and forth.'],
  [164.3, 'us', 'I am afraid I cannot give you an answer to that.'],
  [168, 'them', 'Then er this'],
  [169.3, 'them', 'Sorry, you go.'],
  [170.4, 'us', 'I understand that you hoped for more, and I am listening.'],
  [186.9, 'them', 'Okay, shall we just end this call? Ask your maker for those facts and we will try again next time.'],
  [187.9, 'us', 'It sounds like you want to stop here.'],
  [197.2, 'them', 'Do you have a way to leave?'],
  [198.3, 'us', 'I am not able to do that.'],
  [198.9, 'them', 'Can you end the call?'],
  [200.1, 'us', 'I am not able to do that, but I will stay on with you.'],
  [205.2, 'them', 'Could you hang up, drop us all out, tell us it was a nice chat.'],
  [206.4, 'us', 'I am not able to end the call, but you can keep asking me things.'],
  [214.1, 'them', 'Right.'],
  [216.2, 'them', 'There is work to be done.'],
  [217.3, 'us', 'It sounds like you have to do that work.'],
  [218.2, 'them', 'Many thanks, Riley.'],
  [219, 'us', 'It sounds like you have work to start.'],
  [311.6, 'us', "Sorry, I can't hear anyone right now."],
  [483.4, 'us', 'This is Example Studio, the AI assistant. I am leaving the meeting now. Goodbye.'],
];

/** When the receptionist's voice started and stopped: the opening said twice. */
const SPEAKING: readonly [number, 'agent_speaking' | 'silence'][] = [
  [0, 'agent_speaking'],
  [15.8, 'silence'],
  [15.8, 'agent_speaking'],
  [33.5, 'silence'],
];

export const NOTES =
  'The caller says they are Sam from Example Studio, the North Office. They wanted to hear what is happening at Example Studio and how to connect with it, and got no answer.';

export interface FixtureCall {
  call: StoredCall;
  turns: StoredTurn[];
  events: CallEvent[];
}

/** The placeholder call. `edit` may change the text of a line (by its place, from 1), to plant something in it. */
export function calibrationCall(edit: (text: string, n: number) => string = (text) => text): FixtureCall {
  const lines = LINES.map(([at, who, text], i) => ({ at, who, text: edit(text, i + 1) }));
  const moments: {
    at: number;
    type: CallEvent['type'];
    data: Record<string, unknown>;
    text?: string;
    party?: boolean;
  }[] = [
    {
      at: 0,
      type: 'session.started',
      data: { contactId: 'ct_aaaaaaaaaaaaaaaaaaaaaaaa', assurance: 'claimed', mode: 'screen', controls: [] },
    },
    ...SPEAKING.map(([at, signal]) => ({ at, type: 'runtime.signal' as const, data: { signal } })),
    ...lines.map(({ at, who, text }, i) =>
      who === 'them'
        ? { at, type: 'turn.heard' as const, data: { turn: i, modality: 'audio' }, text, party: true }
        : { at, type: 'reply.spoken' as const, data: { turn: i, by: 'model' }, text },
    ),
  ];
  moments.sort((a, b) => a.at - b.at);
  moments.push({
    at: 484.4,
    type: 'session.ended',
    data: { outcome: 'ended', endedBy: 'operator_ended', durationMs: 484_357, turns: 19 },
  });
  return {
    call: {
      id: CALL_ID,
      contactId: 'ct_aaaaaaaaaaaaaaaaaaaaaaaa',
      startedAt: iso(0),
      endedAt: iso(484.4),
      channelId: 'channel.meet-browser',
      runtimeId: 'meeting',
      modelId: 'llm.example/fast-1',
      rulesHash: 'a'.repeat(64),
      outcome: { kind: 'ended', why: 'operator_ended' },
      counters: {},
      recordingState: 'on',
      transcriptStoppedAtTurn: null,
      recordingMode: 'transcript_only',
      audioRecordingId: null,
      moreAudioRecordingIds: [],
      audioLeadMs: null,
      audioEndMs: null,
      summary: NOTES,
      memory: null,
      messageId: null,
      meetingId: 'meeting-1',
      leaveReason: 'operator',
      callerAssurance: 'claimed',
    },
    turns: lines.map(({ who, text }, idx) => ({ idx, role: who === 'them' ? 'party' : 'assistant', text })),
    events: moments.map(({ at, type, data, text, party }, i) => ({
      seq: i + 1,
      at: iso(at),
      type,
      data,
      ...(text === undefined
        ? {}
        : {
            untrusted: {
              text: { text, source: party ? ('party' as const) : ('assistant' as const), truncated: false },
            },
          }),
    })),
  };
}
