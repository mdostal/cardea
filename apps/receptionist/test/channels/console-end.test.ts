// S1.34 (s1-console-channel): a console session ends on end of input (the
// caller hung up) or through the silence limit, never by hanging open.
import { describe, expect, it } from 'vitest';
import { QUIET_NOBODY } from '../../src/channels/host.js';
import { conversationFixture, fakeClock, runScriptedConversation } from '../support/scripted-conversation.js';

describe('console session end', () => {
  it('EOF hangs up', async () => {
    const run = await runScriptedConversation(conversationFixture('caller-hangs-up.convo.yaml'));
    expect(run.outcome).toMatchObject({ kind: 'message_taken' });
    // Whatever they said is kept, in their own words (PANT-4295).
    expect(run.message?.note).toContain('They hung up after saying:');
  });

  it('silence limit ends the session', async () => {
    const fake = fakeClock();
    let release: (() => void) | undefined;
    // Input that never ends: the caller says one thing, then goes quiet.
    async function* quietCaller(): AsyncIterable<string> {
      yield 'Hello, is the workshop open?';
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    const running = runScriptedConversation(conversationFixture('caller-hangs-up.convo.yaml'), {
      clock: fake.clock,
      timers: fake.timers,
      lines: quietCaller(),
    });
    // Let the first turn run, then move the clock past the silence limit.
    for (let i = 0; i < 20 && fake.activeTimers() === 0; i++) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 20));
    fake.elapse(16_000);
    const run = await running;
    release?.();

    expect(run.outcome).toMatchObject({ kind: 'message_taken', why: 'limit_reached' });
    expect(run.transcript).toContain(QUIET_NOBODY);
    expect(run.lines.at(-1)?.startsWith('  ') || run.lines.at(-1)?.startsWith('message taken')).toBe(true);
    expect(fake.activeTimers()).toBe(0);
  });
});
