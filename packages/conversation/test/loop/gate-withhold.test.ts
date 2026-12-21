// PANT-2716: a gate may withhold an action. A meeting's receptionist hears "I think we're gonna drop" and
// its model proposes to end with "Thank you for calling. Goodbye!": the gate keeps the conversation going,
// and the goodbye written for that end is not said.
import { describe, expect, it } from 'vitest';
import { LINES, replies, say, scriptedLlm, start, turn } from './support.js';

const end = { type: 'end', reason: 'caller_request' } as const;
const message = { type: 'take_message', message: { note: 'Call back.' } } as const;

describe('a gate that withholds an action', () => {
  it('keeps the conversation going and says nothing of the line written for it', async () => {
    const llm = scriptedLlm([say('Thank you for calling. Goodbye!', end), say('Sure, go ahead.')]);
    const conversation = await start({ llm, gate: (action) => (action.type === 'end' ? null : action) });

    const first = await turn(conversation, "I think we're gonna drop.");
    expect(first).toEqual([]);
    expect(conversation.outcome()).toBeUndefined();
    expect(conversation.signal.aborted).toBe(false);
    // What the party said is still history; the goodbye that was never said is not.
    expect(conversation.state().history).toEqual([{ role: 'party', text: "I think we're gonna drop." }]);

    // The next turn is answered as usual.
    expect(replies(await turn(conversation, 'One more thing.'))).toEqual(['Sure, go ahead.']);
    expect(conversation.outcome()).toBeUndefined();
  });

  it('says the withheld line when one is set', async () => {
    const llm = scriptedLlm([say('I will pass that on. Goodbye.', message)]);
    const conversation = await start({
      llm,
      gate: () => null,
      scriptedLines: { ...LINES, withheld: 'I am still here and listening.' },
    });
    expect(replies(await turn(conversation, 'Take a message.'))).toEqual(['I am still here and listening.']);
    expect(conversation.outcome()).toBeUndefined();
  });

  it('leaves a reply without an action, and an action the gate passes, as they were', async () => {
    const withheldNothing = await start({ llm: scriptedLlm([say('Hello there.')]), gate: () => null });
    expect(replies(await turn(withheldNothing, 'Hi.'))).toEqual(['Hello there.']);

    const passed = await start({ llm: scriptedLlm([say('Goodbye.', end)]), gate: (action) => action });
    const events = await turn(passed, 'Bye.');
    expect(replies(events)).toEqual(['Goodbye.']);
    expect(events.at(-1)).toMatchObject({ type: 'end' });
    expect(passed.outcome()?.action).toEqual(end);
  });

  it('a refused reply stays the refusal, whatever the gate did with its action', async () => {
    const conversation = await start({
      llm: scriptedLlm([say('Goodbye.', end)]),
      gate: () => null,
      guard: () => ({ verdict: 'refuse', reason: 'policy_violation' }),
    });
    expect(replies(await turn(conversation, 'Bye.'))).toEqual([LINES.refusal]);
    expect(conversation.outcome()).toBeUndefined();
  });
});
