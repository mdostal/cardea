// S1.7: one party turn, one reply, and the history grows by the party line then the assistant line.
import { describe, expect, it } from 'vitest';
import { partyTurn, replies, say, scriptedLlm, start, turn } from './support.js';

describe('turn loop basics (S1.7)', () => {
  it('one turn, one reply, history grows', async () => {
    const llm = scriptedLlm([say('Hello, how can I help?'), say('Thanks, noted.')]);
    const conversation = await start({ llm });

    const first = await turn(conversation, 'Hi there');
    expect(first).toHaveLength(1);
    expect(first[0]?.type).toBe('reply');
    expect(replies(first)).toEqual(['Hello, how can I help?']);
    expect(llm.requests[0]?.history).toEqual([]);
    expect(llm.requests[0]?.input.context).toContainEqual({ type: 'text', text: 'Hi there', origin: 'party' });

    await turn(conversation, 'I would like to leave a note');
    expect(llm.requests[1]?.history).toEqual([
      { role: 'party', text: 'Hi there' },
      { role: 'assistant', text: 'Hello, how can I help?' },
    ]);
    // The current turn is context, not history.
    expect(llm.requests[1]?.input.context).toContainEqual({
      type: 'text',
      text: 'I would like to leave a note',
      origin: 'party',
    });
    expect(conversation.state().turns).toBe(2);
    expect(conversation.state().history).toHaveLength(4);
    expect(conversation.outcome()).toBeUndefined();
  });

  it('a guard replacement is what the caller hears', async () => {
    const conversation = await start({
      llm: scriptedLlm([say('A long answer.')]),
      guard: (event) =>
        event.type === 'reply'
          ? { ...event, reply: { ...event.reply, parts: [{ type: 'text', text: 'Short.', origin: 'system_notice' }] } }
          : event,
    });
    expect(replies(await turn(conversation, 'Hi'))).toEqual(['Short.']);
    expect(conversation.state().history.at(-1)).toEqual({ role: 'assistant', text: 'Short.' });
  });

  it('a turn for another session is refused', async () => {
    const conversation = await start();
    const other = partyTurn('Hi', 'session-2');
    await expect(async () => {
      for await (const _ of conversation.handler(other, new AbortController().signal)) {
        // drain
      }
    }).rejects.toThrow(/another session/);
  });
});
