// S1.32 (s1-console-channel): the console cannot place a call, so a forward is
// simulated and shows the target's label, never its number.
import { describe, expect, it } from 'vitest';
import { baseConfig } from '../screening/fixtures.js';
import { conversationFixture, runScriptedConversation } from '../support/scripted-conversation.js';

describe('console forward', () => {
  it('console forward is simulated and numberless', async () => {
    const config = baseConfig();
    const run = await runScriptedConversation(conversationFixture('fit-forward.convo.yaml'), { config });

    expect(run.outcome).toEqual({ kind: 'forwarded', targetId: 'studio-desk', mode: 'simulated', reached: 'unknown' });
    expect(run.lines.at(-1)).toBe('would forward to Studio desk');

    const digits = run.transcript.replace(/\D/g, '');
    for (const target of config.forwardTargets) {
      expect(run.transcript).not.toContain(target.e164);
      expect(digits).not.toContain(target.e164.replace(/\D/g, ''));
    }
    expect(run.transcript).not.toMatch(/\+\d{6,}/);
  });
});
