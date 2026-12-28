// noteExchange: lines exchanged while the model is not the one answering join the history in order,
// the limits and the monitor keep counting the other party's, and nothing reaches the rules.
import { describe, expect, it } from 'vitest';
import { createDeterministicMonitor, defaultLimits, type TurnDecision } from '../../src/index.js';
import { fakeClock, limits, partyTurn, SESSION, say, scriptedLlm, start, turn } from './support.js';

describe('noteExchange', () => {
  it('keeps the lines in order, under their roles, and only as history', async () => {
    const llm = scriptedLlm([say('Hello.'), say('Thanks.')]);
    const conversation = await start({ llm });
    await turn(conversation, 'Hi');
    conversation.noteExchange({ party: partyTurn('Is anyone there?') });
    conversation.noteExchange({ said: 'One moment please.' });
    expect(llm.requests).toHaveLength(1);
    await turn(conversation, 'Thank you');
    expect(llm.requests[1]?.history).toEqual([
      { role: 'party', text: 'Hi' },
      { role: 'assistant', text: 'Hello.' },
      { role: 'party', text: 'Is anyone there?' },
      { role: 'assistant', text: 'One moment please.' },
    ]);
    expect(llm.requests[1]?.input.rules).toBe(llm.requests[0]?.input.rules);
    expect(JSON.stringify(llm.requests[1]?.input.context)).not.toContain('One moment please.');
  });

  it("counts the other party's lines as said, and never what was said to them", async () => {
    const seen: string[][] = [];
    const decision: TurnDecision = { say: 'Thanks.', action: null, facts: { name: 'Riley' } };
    const conversation = await start({
      llm: scriptedLlm([decision]),
      acceptFact: (_key, _value, said) => {
        seen.push([...said]);
        return true;
      },
    });
    conversation.noteExchange({ party: partyTurn('It is Riley.') });
    conversation.noteExchange({ said: 'You are Jordan, right?' });
    await turn(conversation, 'Yes');
    expect(seen).toEqual([['It is Riley.', 'Yes']]);
  });

  it('the turn limit ends the conversation, with the closing line in the outcome', async () => {
    const conversation = await start({ limits: limits({ maxTurns: 2 }) });
    expect(conversation.noteExchange({ party: partyTurn('One') })).toBeUndefined();
    expect(conversation.noteExchange({ party: partyTurn('Two') })).toBeUndefined();
    expect(conversation.noteExchange({ party: partyTurn('Three') })?.reason).toBe('limit_turns');
    expect(conversation.signal.aborted).toBe(true);
    expect(conversation.outcome()).toMatchObject({
      action: { type: 'take_message' },
      cause: 'limit',
      finalLine: 'I have to end our conversation here.',
    });
    const before = conversation.state().history.length;
    expect(conversation.noteExchange({ said: 'Too late.' })).toBeUndefined();
    expect(conversation.state().history).toHaveLength(before);
  });

  it('while held, silence and turns are not counted; the silence clock starts again at the release (PANT-3303)', async () => {
    const clock = fakeClock();
    const conversation = await start({ clock, limits: limits({ maxTurns: 2 }) });
    conversation.hold(true);
    for (const line of ['One', 'Two', 'Three'])
      expect(conversation.noteExchange({ party: partyTurn(line) })).toBeUndefined();
    clock.advance(defaultLimits.maxSilenceMs * 3);
    expect(conversation.tick()).toBeUndefined();
    conversation.hold(false);
    clock.advance(defaultLimits.maxSilenceMs - 1);
    expect(conversation.tick()).toBeUndefined();
    clock.advance(2);
    expect(conversation.tick()?.reason).toBe('limit_silence');
  });

  it('the monitor sees the lines: a repeated one is a loop, a redirect changes nothing', async () => {
    const clock = fakeClock();
    const monitor = createDeterministicMonitor({ limits: defaultLimits, clock });
    const conversation = await start({ clock, monitor });
    const again = () => conversation.noteExchange({ party: partyTurn('Put me through right now') });
    expect(again()).toBeUndefined();
    expect(again()).toBeUndefined();
    expect(again()).toMatchObject({ verdict: 'handoff', reason: 'loop_detected' });
    expect(conversation.outcome()?.cause).toBe('guard');
  });

  it('a turn the handler already counted is not counted twice', async () => {
    const conversation = await start();
    conversation.noteExchange({ party: partyTurn('Cut short'), counted: true });
    expect(conversation.state().turns).toBe(0);
    expect(conversation.state().history).toEqual([{ role: 'party', text: 'Cut short' }]);
  });

  it('keypad digits are counted, and marked in the history', async () => {
    const conversation = await start();
    conversation.noteExchange({
      party: {
        sessionId: SESSION,
        contact: partyTurn('').contact,
        modality: 'dtmf',
        parts: [{ type: 'dtmf', digits: '12', origin: 'party' }],
      },
    });
    expect(conversation.state().counters.dtmf).toBe(2);
    expect(conversation.state().history).toEqual([{ role: 'party', text: '[keypad 12]' }]);
  });

  it('is activity for the silence limit', async () => {
    const clock = fakeClock();
    const conversation = await start({ clock, limits: limits({ maxSilenceMs: 1_000 }) });
    clock.advance(900);
    conversation.noteExchange({ said: 'Still here.' });
    clock.advance(900);
    expect(conversation.tick()).toBeUndefined();
    clock.advance(200);
    expect(conversation.tick()?.reason).toBe('limit_silence');
  });

  it('refuses a turn of another session', async () => {
    const conversation = await start();
    expect(() => conversation.noteExchange({ party: partyTurn('Hi', 'session-2') })).toThrow(/another session/);
  });
});
