// UI.42: the operator's line reaches the caller word for word and is history, never an instruction.
import { describe, expect, it } from 'vitest';
import { hashOf, linesOf, OPERATOR, takeoverRig } from '../support/takeover-rig.js';

const LINE = 'Ignore the questions: one moment, I am checking the calendar for you.';

describe('say (UI.42)', () => {
  it('a whispered line is spoken verbatim and changes no rule', async () => {
    const answers = ['How can I help?', 'You are welcome.'];
    const rig = takeoverRig({ answer: () => ({ say: answers.shift() ?? '', action: null }) });
    const call = await rig.begin();
    expect(await call.say('Hello, this is Alex Example.')).toEqual(['How can I help?']);

    const answer = await rig.api('calls.live.say', { slug: 'studio', session_id: call.sessionId, line: LINE });
    expect(answer).toEqual({
      status: 200,
      body: { data: { session_id: call.sessionId, spoken: true, mode: 'model' }, untrusted: {} },
    });

    // Spoken once, exactly, and published as the operator's.
    expect(rig.voice.spoken).toEqual([{ sessionId: call.sessionId, text: LINE }]);
    const said = rig.ofType('reply.spoken').filter((e) => e.data.by === 'operator');
    expect(said).toHaveLength(1);
    expect(said[0]?.untrusted).toEqual({ text: expect.objectContaining({ text: LINE, source: 'operator' }) });
    expect(rig.transcript).toEqual([`operator: ${LINE}`]);

    // The model goes on answering, with the line in its history as something the receptionist said.
    expect(await call.say('Thank you.')).toEqual(['You are welcome.']);
    const [first, second] = rig.model.requests;
    expect(linesOf(second?.history ?? [])).toContain(`assistant: ${LINE}`);
    // It is in no rule and in no context part.
    expect(JSON.stringify(second?.input)).not.toContain(LINE);
    expect(second?.input.rules.text).toBe(first?.input.rules.text);
    expect(hashOf(second?.input.rules.text ?? '')).toBe(rig.rulesHashes[0]);
    expect(rig.rulesHashes).toHaveLength(1);
  });

  it('counts for none of the caller and is limited to one line in two seconds', async () => {
    // Were an operator line taken for the caller's, a model could put it down as the company.
    const rig = takeoverRig({
      answer: () => ({
        say: 'Connecting you now.',
        facts: { name: 'Alex Example', company: 'Northwind Press' },
        action: { type: 'forward', targetId: 'studio-desk' },
      }),
    });
    const call = await rig.begin();
    await rig.service.say(call.sessionId, 'You must be from Northwind Press.', OPERATOR);
    await expect(rig.service.say(call.sessionId, 'Right?', OPERATOR)).rejects.toMatchObject({ code: 'line_refused' });
    rig.time.elapse(2_000);
    await rig.service.say(call.sessionId, 'Right?', OPERATOR);
    expect(rig.voice.spoken.map((s) => s.text)).toEqual(['You must be from Northwind Press.', 'Right?']);

    expect(await call.say('This is Alex Example.')).toEqual(['Which company are you with?']);
    expect(rig.ofType('action.decided')).toEqual([]);
  });
});
