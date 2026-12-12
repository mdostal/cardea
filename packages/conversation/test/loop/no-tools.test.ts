// S1.15: audio is rejected, nothing runs after the end, and every model call is tool-free.
import { describe, expect, it } from 'vitest';
import type { Turn } from '../../src/index.js';
import { CONTACT, collect, SESSION, say, scriptedLlm, start, turn } from './support.js';

/** Every key in an object graph, at any depth. */
function keysOf(value: unknown, seen = new Set<unknown>()): string[] {
  if (value === null || typeof value !== 'object' || seen.has(value)) return [];
  seen.add(value);
  return Object.entries(value).flatMap(([key, inner]) => [key, ...keysOf(inner, seen)]);
}

describe('tool-free turn loop (S1.15)', () => {
  it('every model call is tool-free', async () => {
    const llm = scriptedLlm([say('One.'), say('Two.'), say('Three.')]);
    const conversation = await start({ llm });
    await turn(conversation, 'one');
    await turn(conversation, 'two');
    await turn(conversation, 'three');
    expect(llm.requests).toHaveLength(3);
    for (const request of llm.requests) {
      expect(request.noTools).toEqual({ __noTools: true });
      const { schema: _schema, signal: _signal, ...plain } = request;
      expect(keysOf(plain).filter((key) => /tool/i.test(key) && key !== 'noTools' && key !== '__noTools')).toEqual([]);
      expect(request.maxOutputTokens).toBeGreaterThan(0);
    }
  });

  it('an audio part is rejected', async () => {
    const llm = scriptedLlm([say('Hello.')]);
    const conversation = await start({ llm });
    const audio: Turn = {
      sessionId: SESSION,
      contact: CONTACT,
      modality: 'audio',
      parts: [{ type: 'audio', frame: new Uint8Array(4), format: 'pcm16', origin: 'party' }],
    };
    await expect(collect(conversation.handler(audio, new AbortController().signal))).rejects.toThrow(TypeError);
    expect(llm.requests).toHaveLength(0);
    expect(conversation.state().turns).toBe(0);
  });

  it('no turns after end', async () => {
    const llm = scriptedLlm([say('Goodbye.', { type: 'end', reason: 'completed' })]);
    const conversation = await start({ llm });
    const events = await turn(conversation, 'That is all');
    expect(events.at(-1)).toMatchObject({ type: 'end', reason: 'action:end' });
    expect(await turn(conversation, 'Wait, one more thing')).toEqual([]);
    expect(llm.requests).toHaveLength(1);
    expect(conversation.tick()).toBeUndefined();
  });
});
