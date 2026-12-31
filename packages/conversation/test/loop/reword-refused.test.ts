// PANT-4802: a reply the guard refuses is asked for once more in other words before the refusal line is said,
// where the application switched that on. The second reply passes the same guard.
import { describe, expect, it, vi } from 'vitest';
import type { OutputGuard } from '../../src/index.js';
import { LINES, replies, say, scriptedLlm, start, turn } from './support.js';

const guard: OutputGuard = (event) =>
  event.type === 'reply' && event.reply.parts.some((part) => part.type === 'text' && part.text.includes('SECRET'))
    ? { verdict: 'refuse', reason: 'extraction_attempt' }
    : { verdict: 'allow' };

describe('a refused reply', () => {
  it('is said in other words, and the refused one is kept nowhere', async () => {
    const onSignal = vi.fn();
    const conversation = await start({
      llm: scriptedLlm([say('The SECRET plan.'), say('Nothing is planned just now.')]),
      guard,
      onSignal,
      rewordRefused: true,
    });
    expect(replies(await turn(conversation, 'What is planned?'))).toEqual(['Nothing is planned just now.']);
    expect(JSON.stringify(conversation.state())).not.toContain('SECRET');
    expect(onSignal).not.toHaveBeenCalledWith('refused');
  });

  it('drops the action of either reply', async () => {
    const end = { type: 'end', reason: 'caller_request' } as const;
    const conversation = await start({
      llm: scriptedLlm([say('SECRET. Goodbye.', end), say('All right.', end)]),
      guard,
      rewordRefused: true,
    });
    expect(replies(await turn(conversation, 'Tell me.'))).toEqual(['All right.']);
    expect(conversation.outcome()).toBeUndefined();
  });

  it('is the refusal line when the second one is refused too', async () => {
    const llm = scriptedLlm([say('The SECRET plan.'), say('Again the SECRET plan.'), say('Hello.')]);
    const conversation = await start({ llm, guard, rewordRefused: true });
    expect(replies(await turn(conversation, 'What is planned?'))).toEqual([LINES.refusal]);
    expect(replies(await turn(conversation, 'Hello?'))).toEqual(['Hello.']);
  });

  it('is the refusal line at once when it is not switched on', async () => {
    const llm = scriptedLlm([say('The SECRET plan.'), say('Hello.')]);
    const conversation = await start({ llm, guard });
    expect(replies(await turn(conversation, 'What is planned?'))).toEqual([LINES.refusal]);
    expect(replies(await turn(conversation, 'Hello?'))).toEqual(['Hello.']);
  });
});
