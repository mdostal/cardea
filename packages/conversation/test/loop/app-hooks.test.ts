// PANT-2384: the application's hooks on facts, progress and turned-down forwards.
import { describe, expect, it } from 'vitest';
import { modelDecisionSchema } from '../../src/loop/actions.js';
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

  it('replaces the recorded company when the caller corrects a readback', async () => {
    const conversation = await start({
      llm: scriptedLlm([
        { ...say('Did I hear Example Studio?'), facts: { company: 'Example Studio' } },
        { ...say('Thanks.'), facts: { company: 'Dorset Technologies' } },
      ]),
    });
    expect(replies(await turn(conversation, 'I am with Example Studio.'))).toEqual(['Did I hear Example Studio?']);
    expect(conversation.state().facts.company).toBe('Example Studio');
    expect(replies(await turn(conversation, 'No, Dorset Technologies.'))).toEqual(['Thanks.']);
    expect(conversation.state().facts.company).toBe('Dorset Technologies');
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

  it('an action held as too early is asked again, told why, and its line is never said (PANT-4292)', async () => {
    const HOLD = { type: 'hold', notice: 'Too early: ask one thing.', ask: 'What is slow today?' } as const;
    const held = async (second: Parameters<typeof scriptedLlm>[0][number]) => {
      const llm = scriptedLlm([say('Connecting you.', forward), second]);
      const conversation = await start({ allowedTargets: DESK, gate: () => HOLD, llm });
      const said = replies(await turn(conversation, 'We have a project'));
      expect(conversation.outcome()).toBeUndefined();
      expect(llm.requests[1]?.input.context).toContainEqual({
        type: 'text',
        text: HOLD.notice,
        origin: 'system_notice',
      });
      return said;
    };
    expect(await held(say('Nice. What takes the most time?'))).toEqual(['Nice. What takes the most time?']);
    // The same action again does not happen, and the fixed question is only for a model that gives no other line.
    expect(await held(say('Which part first?', forward))).toEqual(['Which part first?']);
    expect(await held(say('Connecting you.', forward))).toEqual([HOLD.ask]);
    expect(
      await held(() => {
        throw new Error('the model failed');
      }),
    ).toEqual([HOLD.ask]);
  });

  it('checks the words of a reply with an action too (PANT-4274)', async () => {
    const conversation = await start({
      allowedTargets: DESK,
      llm: scriptedLlm([say('We belong to them. One moment.', forward)]),
      groundReply: (text) => text.replace('We belong to them. ', ''),
    });
    expect(replies(await turn(conversation, 'Put me through'))).toEqual(['One moment.']);
    expect(conversation.outcome()?.action).toEqual(forward);
  });

  it('records the facts of the named keys, and nothing for a key left null or left out', async () => {
    const llm = scriptedLlm([
      (req) => ({
        value: req.schema.parse({ ...say('One.'), facts: { name: 'Alex', company: null, made_up: 'x' } }),
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: 'stop',
        model: 'scripted-1',
      }),
      { ...say('Two.'), facts: { name: null } as never },
    ]);
    const conversation = await start({ llm, factKeys: ['name', 'company', 'reason'] });
    expect(replies(await turn(conversation, 'I am Alex'))).toEqual(['One.']);
    expect(conversation.state().facts).toEqual({ name: 'Alex' });
    // A later null says nothing new: the recorded answer stays.
    expect(replies(await turn(conversation, 'Hello?'))).toEqual(['Two.']);
    expect(conversation.state().facts).toEqual({ name: 'Alex' });
  });

  it('gives the progress notice what the party said this turn, and lets the application shape a reply (PANT-3001)', async () => {
    const parties: string[] = [];
    const shaped: [string, string, string | undefined][] = [];
    const conversation = await start({
      llm: scriptedLlm([
        { ...say('Hello. Which company?'), facts: { name: 'Alex' } },
        say('Bye.', { type: 'end', reason: 'completed' }),
      ]),
      progressNotice: (_s, party) => {
        parties.push(party);
        return undefined;
      },
      shapeReply: (text, s, party) => {
        shaped.push([text, party, s.facts.name]);
        return text.replace(' Which company?', '');
      },
    });
    expect(replies(await turn(conversation, 'I am Alex. What do you charge?'))).toEqual(['Hello.']);
    expect(parties).toEqual(['I am Alex. What do you charge?']);
    // It sees this turn's facts; a reply with an action is not shaped.
    expect(shaped).toEqual([['Hello. Which company?', 'I am Alex. What do you charge?', 'Alex']]);
    await turn(conversation, 'Thanks.');
    expect(shaped).toHaveLength(1);
  });

  it('a shaping hook that fails leaves the reply as it was', async () => {
    const conversation = await start({
      llm: scriptedLlm([say('Hello.')]),
      shapeReply: () => {
        throw new Error('broken');
      },
    });
    expect(replies(await turn(conversation, 'Hi'))).toEqual(['Hello.']);
  });

  it('asks the model to note facts, then decide, then speak', () => {
    for (const keys of [[], ['name']]) {
      const schema = modelDecisionSchema(keys);
      expect(Object.keys(schema.parse({ say: 'Hi.', action: null, facts: {} }))).toEqual(['facts', 'action', 'say']);
      expect(schema.safeParse({ say: 'Hi.', action: null }).success).toBe(false);
    }
  });
});
