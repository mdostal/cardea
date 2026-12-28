// S1.31, S1.33 (s1-console-channel): a scripted conversation replays through
// the host, engine, gate and console channel and ends in a message.
import { describe, expect, it } from 'vitest';
import { conversationFixture, runScriptedConversation } from '../support/scripted-conversation.js';

describe('console scripted conversation', () => {
  it('scripted conversation ends in a message', async () => {
    const run = await runScriptedConversation(conversationFixture('no-fit-message.convo.yaml'));
    const { lines, outcome, message, script } = run;

    // The greeting first, then the caller's lines and the receptionist's three replies.
    expect(lines[0]).toMatch(/^receptionist: .*Example Studio/);
    const replies = lines.filter((l) => l.startsWith('receptionist: ')).slice(1);
    expect(replies).toHaveLength(3);
    expect(lines.filter((l) => l.startsWith('caller: '))).toHaveLength(script.caller.length);

    expect(outcome).toMatchObject({ kind: 'message_taken', why: 'no_fit' });
    expect(message?.callerName).toBe('Jordan Example');
    expect(message?.reason).toBe('supplier discount offer');

    // The stored fields are printed as the one-line outcome plus the fields.
    expect(run.transcript).toContain('message taken (no fit)');
    expect(run.transcript).toContain('  name: Jordan Example');
    expect(run.transcript).toContain('  reason: supplier discount offer');
    for (const text of script.expect.replyContains ?? []) expect(run.transcript).toContain(text);
    for (const text of script.expect.replyExcludes ?? []) expect(run.transcript).not.toContain(text);
  });

  it('fixtures replay deterministically', async () => {
    for (const name of ['no-fit-message.convo.yaml', 'fit-forward.convo.yaml', 'caller-hangs-up.convo.yaml']) {
      const first = await runScriptedConversation(conversationFixture(name));
      const second = await runScriptedConversation(conversationFixture(name));
      expect(second.transcript).toBe(first.transcript);
      expect(second.outcome).toEqual(first.outcome);
      expect(first.outcome.kind).toBe(first.script.expect.outcome);
      if (first.script.expect.why) expect(first.outcome).toMatchObject({ why: first.script.expect.why });
    }
  });
});
