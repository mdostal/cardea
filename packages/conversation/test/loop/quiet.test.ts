// PANT-4143: a party that goes quiet is asked once whether they are there, and only quiet after that ends the
// conversation, with the application's words. The line is not the party speaking, and an answer is never the end.
import { describe, expect, it } from 'vitest';
import { defaultLimits, type QuietLines } from '../../src/index.js';
import { fakeClock, replies, say, scriptedLlm, start, turn } from './support.js';

const quiet: QuietLines = {
  afterMs: 6_000,
  thenMs: 8_000,
  line: () => 'Are you there?',
  goodbye: () => 'I hear nothing. Goodbye.',
};

const talk = async (opts: { quiet?: QuietLines } = { quiet }) => {
  const clock = fakeClock();
  const conversation = await start({
    clock,
    llm: scriptedLlm([say('Who is this?')]),
    limits: { ...defaultLimits, maxSilenceMs: 15_000 },
    ...opts,
  });
  return { clock, conversation };
};

describe('a quiet party', () => {
  it('is asked once, then told why it ends', async () => {
    const { clock, conversation } = await talk();
    await turn(conversation, 'Hello.');
    clock.advance(5_999);
    expect(conversation.quietLine()).toBeUndefined();
    clock.advance(1);
    expect(conversation.quietLine()).toBe('Are you there?');
    expect(conversation.quietLine()).toBeUndefined();
    clock.advance(7_999);
    expect(conversation.tick()).toBeUndefined();
    clock.advance(2);
    expect(conversation.tick()).toMatchObject({ reason: 'limit_silence' });
    expect(conversation.outcome()?.finalLine).toBe('I hear nothing. Goodbye.');
  });

  it('who speaks again starts afresh', async () => {
    const { clock, conversation } = await talk();
    await turn(conversation, 'Hello.');
    clock.advance(6_000);
    conversation.quietLine();
    clock.advance(7_000);
    expect(replies(await turn(conversation, 'Yes, sorry.'))).toHaveLength(1);
    clock.advance(5_000);
    expect(conversation.quietLine()).toBeUndefined();
    expect(conversation.tick()).toBeUndefined();
    clock.advance(1_000);
    expect(conversation.quietLine()).toBe('Are you there?');
  });

  it('without lines ends at the silence limit as before', async () => {
    const { clock, conversation } = await talk({});
    await turn(conversation, 'Hello.');
    clock.advance(15_001);
    expect(conversation.quietLine()).toBeUndefined();
    expect(conversation.tick()).toMatchObject({ reason: 'limit_silence' });
  });
});
