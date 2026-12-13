// PANT-2384: the application's hooks on facts, progress and turned-down forwards.
import { describe, expect, it } from 'vitest';
import { ModelDecisionSchema } from '../../src/loop/actions.js';
import { LINES, replies, say, scriptedLlm, start, turn } from './support.js';

const DESK = [{ id: 'desk', label: 'Desk' }];
const forward = { type: 'forward', targetId: 'desk' } as const;

describe('application hooks of the turn loop', () => {
  it('keeps only the facts the application accepts, judged on what the party said', async () => {
    const seen: (readonly string[])[] = [];
    const conversation = await start({
      llm: scriptedLlm([{ ...say('One.'), facts: { name: 'Alex', made_up: 'x' } }, say('Two.')]),
      acceptFact: (key, _value, said) => {
        seen.push(said);
        return key === 'name';
      },
    });
    await turn(conversation, 'I am Alex');
    expect(conversation.state().facts).toEqual({ name: 'Alex' });
    // The turn being answered is part of what was said.
    expect(seen[0]).toEqual(['I am Alex']);
  });

  it('adds the progress notice as a system notice, built from the state before the turn', async () => {
    const llm = scriptedLlm([{ ...say('One.'), facts: { name: 'Alex' } }, say('Two.')]);
    const conversation = await start({ llm, progressNotice: (s) => `answered: ${Object.keys(s.facts).join() || '-'}` });
    await turn(conversation, 'I am Alex');
    await turn(conversation, 'Hello?');
    const notice = (text: string) => ({ type: 'text', text, origin: 'system_notice' });
    expect(llm.requests[0]?.input.context).toContainEqual(notice('answered: -'));
    expect(llm.requests[1]?.input.context).toContainEqual(notice('answered: name'));
  });

  it('a turned-down forward is asked about, or announced honestly', async () => {
    const base = {
      allowedTargets: DESK,
      gate: () => ({ type: 'take_message', message: {} }) as const,
      scriptedLines: { ...LINES, notForwarded: 'I will take a message.' },
    };
    const asked = await start({
      ...base,
      llm: scriptedLlm([say('Connecting you.', forward)]),
      askBeforeForward: () => 'Who is calling?',
    });
    expect(replies(await turn(asked, 'Put me through'))).toEqual(['Who is calling?']);
    expect(asked.outcome()).toBeUndefined();

    const told = await start({
      ...base,
      llm: scriptedLlm([say('Connecting you.', forward)]),
      askBeforeForward: () => undefined,
    });
    expect(replies(await turn(told, 'Put me through'))).toEqual(['I will take a message.']);
    expect(told.outcome()?.action.type).toBe('take_message');
  });

  it('asks the model to note facts, then decide, then speak', () => {
    const value = { facts: {}, action: null, say: 'Hi.' };
    expect(Object.keys(ModelDecisionSchema.parse({ say: 'Hi.', action: null, facts: {} }) as object)).toEqual(
      Object.keys(value),
    );
    expect(ModelDecisionSchema.safeParse({ say: 'Hi.', action: null }).success).toBe(false);
  });
});
