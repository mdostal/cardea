// aside: the model is asked whether it has something to say that nobody asked for. Only its own words, checked like any
// reply, come back; everything else is nothing: no fixed line, no end, no line in the history.
import { describe, expect, it } from 'vitest';
import type { OutputGuard } from '../../src/index.js';
import { limits, partyTurn, say, scriptedLlm, start, turn } from './support.js';

const FACT = 'The paint needs two days to dry.';
const NOTICE = 'Nobody asked you. Say NOTHING if there is nothing.';
const ask = (conversation: Awaited<ReturnType<typeof start>>, signal = new AbortController().signal) =>
  conversation.aside(partyTurn('We paint the fence on Monday.'), NOTICE, signal);

describe('aside', () => {
  it('gives back the words, and leaves no trace until the application says so', async () => {
    const llm = scriptedLlm([say('Hello.'), say(FACT), say('Sure.')]);
    const conversation = await start({ llm });
    await turn(conversation, 'Hi');
    expect(await ask(conversation)).toBe(FACT);
    const asked = JSON.stringify(llm.requests[1]?.input.context);
    expect(asked).toContain('We paint the fence on Monday.');
    expect(asked).toContain(NOTICE);
    expect(conversation.state()).toMatchObject({ turns: 1 });
    await turn(conversation, 'Thank you');
    expect(llm.requests[2]?.history).toEqual([
      { role: 'party', text: 'Hi' },
      { role: 'assistant', text: 'Hello.' },
    ]);
  });

  it('nothing on a failure, however often, and the conversation goes on', async () => {
    const conversation = await start({ llm: scriptedLlm([]) });
    for (let i = 0; i < 4; i += 1) expect(await ask(conversation)).toBeUndefined();
    expect(conversation.outcome()).toBeUndefined();
    expect(conversation.signal.aborted).toBe(false);
  });

  it('nothing with an action beside it, with no words, or with words it has said before', async () => {
    const llm = scriptedLlm([
      say(FACT),
      say('Goodbye.', { type: 'end', reason: 'completed' }),
      say('Noted.', { type: 'take_message', message: {} }),
      say(' '),
      say(FACT.toUpperCase()),
    ]);
    const conversation = await start({ llm });
    await turn(conversation, 'How long does the paint dry?');
    for (let i = 0; i < 4; i += 1) expect(await ask(conversation)).toBeUndefined();
    expect(llm.requests).toHaveLength(5);
    expect(conversation.outcome()).toBeUndefined();
  });

  it.each(['refuse', 'end'] as const)('nothing where the output guard says %s', async (verdict) => {
    const guard: OutputGuard = () => ({ verdict, reason: 'policy_violation' });
    const conversation = await start({ llm: scriptedLlm([say(FACT)]), guard });
    expect(await ask(conversation)).toBeUndefined();
    expect(conversation.outcome()).toBeUndefined();
  });

  it('not while a person holds the conversation, once it is over, or when it was called off', async () => {
    const llm = scriptedLlm([say(FACT), say(FACT)]);
    const conversation = await start({ llm });
    conversation.hold(true);
    expect(await ask(conversation)).toBeUndefined();
    conversation.hold(false);
    expect(await ask(conversation, AbortSignal.abort())).toBeUndefined();
    conversation.end('caller_ended');
    expect(await ask(conversation)).toBeUndefined();
  });

  it('its cost counts, and with none left it is not asked', async () => {
    const llm = scriptedLlm([say(FACT), say('Two days.')], { inputTokens: 100_000, outputTokens: 100_000 });
    const conversation = await start({ llm, limits: limits({ maxCostUnits: 1 }) });
    await ask(conversation);
    expect(conversation.state().counters.costUnits).toBeGreaterThanOrEqual(1);
    expect(await ask(conversation)).toBeUndefined();
    expect(llm.requests).toHaveLength(1);
    expect(conversation.outcome()).toBeUndefined();
  });
});
