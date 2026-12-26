// s24-ask-cardea, S24.40–S24.42 (proposed D125 (3)): the operator types a question, the screen shows "thinking" at
// once and then one answer that names the lines and entries it came from; an answer naming nothing it was given
// becomes "I could not find that in the call"; one question at a time per call. A scripted meeting with the fake
// model; invented text only.
import { describe, expect, it } from 'vitest';
import {
  ANSWER_MAX_CHARS,
  ASK_RULES_TEXT,
  ASK_TIMEOUT_MS,
  BUSY_TEXT,
  FAILED_TEXT,
  NOT_FOUND_TEXT,
} from '../../src/screen/ask.js';
import { ASK_MEETING, askModel, askRig } from './ask-rig.js';
import { partsOf } from './points-rig.js';

const CALL = [
  'Thanks for making the time today.',
  'On the timeline, we need the pilot live by the end of March.',
  'Budget sign-off happens in February.',
];

describe('a typed question gets an answer naming the line (S24.40)', () => {
  it('shows thinking at once and the answer naming the line within 8 seconds', async () => {
    const model = askModel(() => ({ text: 'They need the pilot live by the end of March.', lines: [2], entries: [] }));
    model.hold();
    const r = askRig({ model });
    for (const line of CALL) r.hear(line);
    const asked = Date.now();
    const result = r.ask('what did they say about the timeline?');
    expect(result.state).toBe('asked');

    // Thinking, before the model has answered.
    const [question] = r.of('screen.ask');
    expect(question?.audience).toBe('operator_only');
    expect(question?.meetingId).toBe(ASK_MEETING);
    expect(question?.data).toEqual({ askId: 'a1', by: 'operator' });
    expect(question?.untrusted.text).toMatchObject({
      text: 'what did they say about the timeline?',
      source: 'operator',
    });
    expect(r.shown()?.asks).toMatchObject([{ id: 'a1', state: 'thinking', lines: [], entries: [] }]);
    expect(r.of('screen.answer')).toEqual([]);

    model.release();
    await r.step.settle();
    expect(Date.now() - asked).toBeLessThan(ASK_TIMEOUT_MS);
    const [answer] = r.of('screen.answer');
    expect(answer?.audience).toBe('operator_only');
    expect(answer?.data).toEqual({ askId: 'a1', state: 'answered', lines: [2], entries: [] });
    expect(answer?.untrusted.text).toMatchObject({
      text: 'They need the pilot live by the end of March.',
      source: 'companion_note',
    });
    expect(r.shown()?.asks).toMatchObject([
      {
        id: 'a1',
        state: 'answered',
        question: { text: 'what did they say about the timeline?' },
        answer: { text: 'They need the pilot live by the end of March.' },
        lines: [2],
      },
    ]);
    if (result.state === 'asked') expect((await result.answer).state).toBe('answered');
  });

  it('makes one model call with no tools, the lines as marked call text and the sources as named entries', async () => {
    const model = askModel(() => ({ text: 'The brief says March.', lines: [], entries: ['b1', 'o:own-1'] }));
    const r = askRig({
      model,
      sources: {
        brief: () => ['The pilot must start in March.'],
        notes: () => [{ id: 'cn-1', text: 'They mentioned a budget review.' }],
        ownNotes: async () => [{ id: 'own-1', text: 'Ask about seats.' }],
        knowledge: async (question) => [{ id: 'kb-9', text: `Pricing sheet for: ${question}` }],
      },
    });
    for (const line of CALL) r.hear(line);
    r.ask('when does the pilot start?');
    await r.step.settle();
    expect(model.calls).toHaveLength(1);
    const [call] = model.calls;
    expect(call?.noTools).toBeDefined();
    expect('tools' in (call ?? {})).toBe(false);
    expect(JSON.stringify(call?.input)).toContain(ASK_RULES_TEXT.split('\n')[0]?.slice(0, 40));
    const parts = partsOf(call);
    expect(parts).toContainEqual({ origin: 'party', text: `[2] ${CALL[1]}` });
    expect(parts).toContainEqual({ origin: 'memory', text: 'Entry b1: The pilot must start in March.' });
    expect(parts).toContainEqual({ origin: 'memory', text: 'Entry n:cn-1: They mentioned a budget review.' });
    expect(parts).toContainEqual({ origin: 'memory', text: 'Entry o:own-1: Ask about seats.' });
    expect(parts).toContainEqual({
      origin: 'memory',
      text: 'Entry k:kb-9: Pricing sheet for: when does the pilot start?',
    });
    for (const line of CALL)
      expect(parts.filter((p) => p.text.includes(line)).every((p) => p.origin === 'party')).toBe(true);
    expect(r.of('screen.answer')[0]?.data).toMatchObject({ state: 'answered', entries: ['b1', 'o:own-1'] });
    // Counted in the screen's one spend.
    expect(r.room.spend('studio', ASK_MEETING, 40).runs.ask).toBe(1);
  });

  it('keeps the answer to 600 characters and only the names it was given', async () => {
    const model = askModel(() => ({ text: 'March. '.repeat(200), lines: [2, 99], entries: ['b7', 'k:made-up'] }));
    const r = askRig({ model });
    for (const line of CALL) r.hear(line);
    r.ask('timeline?');
    await r.step.settle();
    const [answer] = r.of('screen.answer');
    expect(answer?.data).toMatchObject({ state: 'answered', lines: [2], entries: [] });
    expect(answer?.untrusted.text?.text.length).toBeLessThanOrEqual(ANSWER_MAX_CHARS);
  });

  it('says it failed when the model fails, and the next question is taken', async () => {
    let fail = true;
    const model = askModel(() => {
      if (fail) throw new Error('model down');
      return { text: 'March.', lines: [2], entries: [] };
    });
    const r = askRig({ model });
    for (const line of CALL) r.hear(line);
    r.ask('timeline?');
    await r.step.settle();
    expect(r.of('screen.answer')[0]?.data.state).toBe('failed');
    expect(r.of('screen.answer')[0]?.untrusted.text?.text).toBe(FAILED_TEXT);
    fail = false;
    expect(r.ask('timeline again?').state).toBe('asked');
    await r.step.settle();
    expect(r.of('screen.answer')[1]?.data.state).toBe('answered');
  });
});

describe('an answer naming nothing it was given (S24.41)', () => {
  it('shows "I could not find that in the call"', async () => {
    const model = askModel(() => ({ text: 'They said the timeline was June.', lines: [], entries: [] }));
    const r = askRig({ model });
    for (const line of CALL) r.hear(line);
    r.ask('what did they say about the timeline?');
    await r.step.settle();
    const [answer] = r.of('screen.answer');
    expect(answer?.data).toEqual({ askId: 'a1', state: 'not_found', lines: [], entries: [] });
    expect(answer?.untrusted.text?.text).toBe(NOT_FOUND_TEXT);
    expect(r.shown()?.asks[0]).toMatchObject({ state: 'not_found', answer: { text: NOT_FOUND_TEXT } });
    // The model's own unfounded words never reach the wall or the screen.
    expect(JSON.stringify(r.events)).not.toContain('June');
  });

  it('treats names of lines or entries it was not given as naming nothing', async () => {
    const model = askModel(() => ({ text: 'June, per line 40.', lines: [40], entries: ['k:nowhere'] }));
    const r = askRig({ model });
    for (const line of CALL) r.hear(line);
    r.ask('timeline?');
    await r.step.settle();
    expect(r.of('screen.answer')[0]?.data.state).toBe('not_found');
  });
});

describe('one question at a time (S24.42)', () => {
  it('refuses a second question while one is answered, with the message', async () => {
    const model = askModel(() => ({ text: 'March.', lines: [2], entries: [] }));
    model.hold();
    const r = askRig({ model });
    for (const line of CALL) r.hear(line);
    expect(r.ask('timeline?').state).toBe('asked');
    expect(r.ask('and the budget?')).toEqual({ state: 'busy', message: BUSY_TEXT });
    expect(r.of('screen.ask')).toHaveLength(1);
    model.release();
    await r.step.settle();
    expect(model.calls).toHaveLength(1);
    // Once answered, the next question is taken.
    expect(r.ask('and the budget?').state).toBe('asked');
    await r.step.settle();
    expect(r.of('screen.answer').map((e) => e.data.askId)).toEqual(['a1', 'a2']);
  });

  it('takes no question outside a call, nor an empty one', () => {
    const model = askModel(() => ({ text: 'March.', lines: [2], entries: [] }));
    const r = askRig({ model });
    expect(r.ask('   ')).toEqual({ state: 'empty' });
    expect(r.room.access('studio').ask('mtg-other', 'timeline?')).toEqual({ state: 'no_step' });
    r.step.stop();
    expect(r.ask('timeline?')).toEqual({ state: 'no_step' });
    expect(model.calls).toEqual([]);
  });

  it('answers from the lines heard before a stop and keeps nothing heard after it', async () => {
    const model = askModel(() => ({ text: 'March.', lines: [2], entries: [] }));
    const r = askRig({ model });
    for (const line of CALL) r.hear(line);
    r.bus.publishMeeting({
      scopeId: 'studio',
      meetingId: ASK_MEETING,
      type: 'meeting.state',
      data: { state: 'listening_stopped', reason: 'stop_recording' },
    });
    r.hear('This was said after the stop.');
    expect(r.ask('timeline?').state).toBe('asked');
    await r.step.settle();
    const parts = partsOf(model.calls[0]);
    expect(parts).toContainEqual({ origin: 'party', text: `[2] ${CALL[1]}` });
    expect(JSON.stringify(parts)).not.toContain('after the stop');
  });

  it('answers nothing after a stop with screen.ask_after_stop off', async () => {
    const model = askModel(() => ({ text: 'March.', lines: [2], entries: [] }));
    const r = askRig({ model, afterStop: false });
    for (const line of CALL) r.hear(line);
    expect(r.ask('before the stop?').state).toBe('asked');
    await r.step.settle();
    r.bus.publishMeeting({
      scopeId: 'studio',
      meetingId: ASK_MEETING,
      type: 'meeting.state',
      data: { state: 'listening_stopped', reason: 'stop_recording' },
    });
    expect(r.ask('timeline?')).toEqual({ state: 'stopped' });
    expect(model.calls).toHaveLength(1);
  });
});
