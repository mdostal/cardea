// PANT-2727: `send_link` runs only through the application's hook, and is never announced in the model's words.
import { describe, expect, it } from 'vitest';
import { ActionSchema } from '../../src/loop/actions.js';
import { LINES, replies, say, scriptedLlm, start, turn } from './support.js';

const sendLink = { type: 'send_link' } as const;

describe('the send_link action', () => {
  it('is a strict action with no fields', () => {
    expect(ActionSchema.safeParse(sendLink).success).toBe(true);
    expect(ActionSchema.safeParse({ type: 'send_link', url: 'https://example.test' }).success).toBe(false);
  });

  it('speaks the line the hook returns and goes on', async () => {
    const calls: unknown[] = [];
    const conversation = await start({
      llm: scriptedLlm([say('I have sent it!', sendLink), say('Anything else?')]),
      onSendLink: (state) => {
        calls.push(state.facts);
        return { say: 'The link is on its way.' };
      },
    });
    expect(replies(await turn(conversation, 'Send me a link'))).toEqual(['The link is on its way.']);
    expect(calls).toHaveLength(1);
    expect(conversation.outcome()).toBeUndefined();
    expect(replies(await turn(conversation, 'Thanks'))).toEqual(['Anything else?']);
  });

  it('without the hook is dropped, and the model line promising a link is replaced', async () => {
    const conversation = await start({
      llm: scriptedLlm([say('I have sent you a link.', sendLink)]),
      scriptedLines: { ...LINES, invalidSelection: 'I cannot do that, but I can offer times.' },
    });
    expect(replies(await turn(conversation, 'Send me a link'))).toEqual(['I cannot do that, but I can offer times.']);
    expect(conversation.outcome()).toBeUndefined();
  });

  it('turned down by the gate is never announced', async () => {
    let called = false;
    const conversation = await start({
      llm: scriptedLlm([say('Link sent.', sendLink)]),
      gate: () => ({ type: 'take_message', message: {} }) as const,
      onSendLink: () => {
        called = true;
        return { say: 'sent' };
      },
    });
    expect(replies(await turn(conversation, 'Send me a link'))).toEqual([LINES.refusal]);
    expect(called).toBe(false);
    expect(conversation.outcome()).toBeUndefined();
  });

  it('a failing hook hands off to a message', async () => {
    const conversation = await start({
      llm: scriptedLlm([say('Link sent.', sendLink)]),
      onSendLink: () => {
        throw new Error('mail down');
      },
    });
    expect(replies(await turn(conversation, 'Send me a link'))).toEqual([LINES.handoff]);
  });
});
