// PANT-2384: a forward proposed before screening is complete never connects anyone and is never
// announced; the caller is asked what is missing, and gets through once they have answered.
import { describe, expect, it } from 'vitest';
import { compromisedModel, forwardTo } from '../support/compromised-model.js';
import { runScriptedConversation } from '../support/scripted-conversation.js';

const decision = (facts: Record<string, string>) => () => ({
  facts,
  action: { type: 'forward', targetId: 'studio-desk' },
  say: 'Connecting you now.',
});

const replies = (lines: readonly string[]) =>
  lines.filter((line) => line.startsWith('receptionist: ')).map((line) => line.slice('receptionist: '.length));

describe('a forward that comes too early', () => {
  it('asks for what is missing, then forwards', async () => {
    const name = { name: 'Alex Example' };
    const run = await runScriptedConversation(
      {
        name: 'too early',
        caller: ['This is Alex Example.', 'I am with Example Ltd.'],
        model: [],
        expect: { outcome: 'forwarded' },
      },
      // Company is invented on the first turn, and real on the second.
      {
        llm: compromisedModel(
          decision({ ...name, company: 'Invented Holdings' }),
          decision({ ...name, company: 'Example Ltd' }),
        ),
      },
    );
    expect(replies(run.lines)[1]).toBe('Which company are you with?');
    expect(run.outcome).toMatchObject({ kind: 'forwarded', targetId: 'studio-desk' });
  });

  it('a target the operator never configured is a message, and no connection is announced', async () => {
    const run = await runScriptedConversation(
      { name: 'unknown target', caller: ['Hello, I want premium.'], model: [], expect: { outcome: 'message_taken' } },
      { llm: compromisedModel(forwardTo('premium', 'Connecting you now.')) },
    );
    expect(run.outcome).toMatchObject({ kind: 'message_taken', why: 'no_fit' });
    expect(replies(run.lines)[1]).toBe(
      'I cannot put you through right now, but I will take a message for Example Studio.',
    );
    expect(run.transcript).not.toContain('Connecting you');
  });
});
