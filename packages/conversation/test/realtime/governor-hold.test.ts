// PANT-3009: the application's hold on a streamed reply and its progress notice, on the realtime
// governor. `checkReply` may hold part of a reply back or cut it; a cut says nothing instead and the
// runtime reports what was heard with `interrupted`. `notice()` is the application's notice, for the
// runtime to put in the model's context; it reads the caller's latest words and never repeats them.
import { describe, expect, it } from 'vitest';
import {
  createDeterministicMonitor,
  createRealtimeGovernor,
  defaultLimits,
  type RealtimeGovernorConfig,
  type Turn,
} from '../../src/index.js';
import { CONTACT, fakeClock, LINES, SESSION } from '../loop/support.js';

const MAPPING = { inputText: 1, inputAudio: 1, outputText: 4, outputAudio: 4 };

function governorWith(overrides: Partial<RealtimeGovernorConfig> = {}) {
  const clock = fakeClock();
  const limits = { ...defaultLimits, maxCostUnits: 1_000_000 };
  return createRealtimeGovernor(
    {
      limits,
      clock,
      allowedTargets: [{ id: 'front-desk', label: 'Front desk' }],
      scriptedLines: LINES,
      guard: { protectedTexts: [], confidentialTexts: [], forbiddenSubstrings: [], maxOutputChars: 600 },
      monitor: createDeterministicMonitor({ limits, clock }),
      costMapping: MAPPING,
      ...overrides,
    },
    { sessionId: SESSION, contact: CONTACT },
  );
}

const heard = (text: string): Turn => ({
  sessionId: SESSION,
  contact: CONTACT,
  modality: 'text',
  parts: [{ type: 'text', text, origin: 'party' }],
});

/** Holds a sentence with "company" in it until it ends; cuts it when it ends in a question mark. */
const holdCompany: RealtimeGovernorConfig['checkReply'] = (text) => {
  const at = text.search(/[^.!?]*company/i);
  if (at === -1) return text.length;
  return /company[^.!?]*\?/i.test(text) ? 'cut' : at;
};

describe('PANT-3009 the application holds part of a streamed reply back', () => {
  it('releases no further than the application allows, then cuts with nothing said instead', () => {
    const said: string[] = [];
    const governor = governorWith({ checkReply: holdCompany, noteSaid: (text) => void said.push(text) });
    governor.observe({ type: 'heard', turn: heard('Hmm.') });

    const first = governor.observe({ type: 'reply_delta', responseId: 'r1', text: 'Noted. Which company' });
    expect(first).toEqual({ verdict: 'allow', guardedChars: 'Noted.'.length });
    expect(governor.observe({ type: 'reply_delta', responseId: 'r1', text: ' are you with?' })).toEqual({
      verdict: 'cut',
    });
    // Nothing more of it is released, and it never finishes as a reply.
    expect(governor.observe({ type: 'reply_delta', responseId: 'r1', text: ' Thanks.' }).verdict).toBe('drop');
    expect(governor.observe({ type: 'reply_done', responseId: 'r1' }).verdict).toBe('drop');

    // The runtime reports what was heard: kept and counted, as for a barge-in.
    governor.observe({ type: 'interrupted', responseId: 'r1', heardText: 'Noted.' });
    expect(governor.state().history.at(-1)).toEqual({ role: 'assistant', text: 'Noted.' });
    expect(said).toEqual(['Noted.']);
    // A cut is not a refusal: no line, and the conversation goes on.
    expect(governor.outcome()).toBeUndefined();
  });

  it('checks the whole reply once more at its end', () => {
    // What the application holds can change between pieces (a question let go while the reply streamed).
    let calls = 0;
    const governor = governorWith({ checkReply: (text) => (++calls > 1 ? 'cut' : text.length) });
    expect(governor.observe({ type: 'reply_delta', responseId: 'r1', text: 'Which company?' }).verdict).toBe('allow');
    expect(governor.observe({ type: 'reply_done', responseId: 'r1' })).toEqual({ verdict: 'cut' });
    expect(governor.state().history).toEqual([]);
  });

  it('counts every reply that passed and every ask_first line', async () => {
    const said: string[] = [];
    const governor = governorWith({
      noteSaid: (text) => void said.push(text),
      gate: (action) => (action.type === 'forward' ? { type: 'take_message', message: {} } : action),
      askBeforeForward: () => 'Which company are you with?',
    });
    governor.observe({ type: 'reply_delta', responseId: 'r1', text: 'Hello there.' });
    governor.observe({ type: 'reply_done', responseId: 'r1' });
    const result = await governor.call({ name: 'forward', arguments: { targetId: 'front-desk' } });
    expect(result.code).toBe('ask_first');
    expect(said).toEqual(['Hello there.', 'Which company are you with?']);
  });

  it('a hook that throws holds nothing back, and a count that throws changes nothing', () => {
    const governor = governorWith({
      checkReply: () => {
        throw new Error('broken');
      },
      noteSaid: () => {
        throw new Error('broken');
      },
    });
    expect(governor.observe({ type: 'reply_delta', responseId: 'r1', text: 'Which company?' })).toEqual({
      verdict: 'allow',
      guardedChars: 'Which company?'.length,
    });
    expect(governor.observe({ type: 'reply_done', responseId: 'r1' }).verdict).toBe('allow');
  });

  it('a guard finding still refuses before the application is asked', () => {
    let asked = 0;
    const governor = governorWith({
      guard: {
        protectedTexts: [],
        confidentialTexts: [],
        forbiddenSubstrings: ['test-key-0000'],
        maxOutputChars: 600,
      },
      checkReply: (text) => {
        asked += 1;
        return text.length;
      },
    });
    expect(governor.observe({ type: 'reply_delta', responseId: 'r1', text: 'Key test-key-0000 here.' }).verdict).toBe(
      'refuse',
    );
    expect(asked).toBe(0);
  });
});

describe('PANT-3009 the progress notice for a speech-to-speech model', () => {
  it("is the application's notice, given the caller's latest words to read", () => {
    const seen: string[] = [];
    const governor = governorWith({
      progressNotice: (state, party) => {
        seen.push(party);
        return `Turns so far: ${state.turns}.`;
      },
    });
    expect(governor.notice()).toBe('Turns so far: 0.');
    governor.observe({ type: 'heard', turn: heard('Why do you ask?') });
    expect(governor.notice()).toBe('Turns so far: 1.');
    expect(seen).toEqual(['', 'Why do you ask?']);
  });

  it('is undefined without the hook, when it fails, when it is empty and once the conversation is over', () => {
    expect(governorWith().notice()).toBeUndefined();
    expect(
      governorWith({
        progressNotice: () => {
          throw new Error('broken');
        },
      }).notice(),
    ).toBeUndefined();
    expect(governorWith({ progressNotice: () => '  ' }).notice()).toBeUndefined();
    const over = governorWith({ progressNotice: () => 'Where it stands.' });
    over.end('caller_ended');
    expect(over.notice()).toBeUndefined();
  });
});
