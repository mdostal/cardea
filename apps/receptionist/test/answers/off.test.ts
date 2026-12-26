// M5.40: each of the three switches, read in code, keeps knowledge out; the rules text is then the one
// of a receptionist that never answers, byte for byte.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createScreeningPolicy, RULES_VERSION } from '../../src/screening/index.js';
import { answering, HOURS_QUESTION, HOURS_TEXT, type Switches, say } from './support.js';

const OFF: [string, Switches][] = [
  ['the level is basic', { level: 'basic' }],
  ['may_respond is false', { may_respond: false }],
  ['there are no answer rules', { answers: null }],
  ['the rules name no source', { answers: { sources: [] } }],
];

/** The shipped text of rules version 10 without answering, with the fixture's settings. It changes only with that version. */
const PLAIN_RULES_HASH = '0d029ea41408cc5d5f9b24959fecef03b4ca58487392cb1d2f510f95195ef08d';

describe('M5.40 answering off', () => {
  it('three switches, all in code', async () => {
    const a = await answering();
    const basic = createScreeningPolicy(a.config).rules().text;
    expect(basic).toContain(`Rules version: ${RULES_VERSION}\n`);
    expect(basic.toLowerCase()).not.toContain('knowledge');
    expect(createHash('sha256').update(basic).digest('hex')).toBe(PLAIN_RULES_HASH);

    for (const [why, switches] of OFF) {
      await a.set(switches);
      const run = await a.ask([HOURS_QUESTION], [say('May I have your name?')]);
      expect(run.memory, why).toEqual([[]]);
      expect(run.model.requests[0]?.input.rules.text, why).toBe(basic);
    }

    // A session that only takes a message answers nothing, whatever the switches say.
    await a.set({});
    const message = await a.ask([HOURS_QUESTION], [say('May I have your name?')], 'message_only');
    expect(message.memory).toEqual([[]]);
    expect(message.model.requests[0]?.input.rules.text.toLowerCase()).not.toContain('knowledge entry');
  });

  it('a practice talk answers while may_respond is off, and only then (PANT-3461)', async () => {
    const a = await answering();
    const turn = { parts: [{ type: 'text', text: HOURS_QUESTION, origin: 'party' }] } as never;
    const texts = async (practice: boolean) =>
      (await a.provider.context(turn, undefined, { practice })).map((part) => ('text' in part ? part.text : ''));
    await a.set({ may_respond: false });
    expect(await texts(true)).toEqual([HOURS_TEXT]);
    expect((await a.provider.atStart({ practice: true })).answering).toBeDefined();
    expect(await texts(false)).toEqual([]);
    expect((await a.provider.atStart()).answering).toBeUndefined();
    // Made before setup wrote answer rules (PANT-3553): the operator still hears what it will say, a caller does not.
    await a.set({ answers: null, level: 'basic' });
    expect(await texts(true)).toEqual([HOURS_TEXT]);
    expect(await texts(false)).toEqual([]);
  });

  it('a switch turned off during a conversation counts from the next turn', async () => {
    const a = await answering();
    let calls = 0;
    const model = {
      id: 'llm.test',
      requests: [] as never[],
      async generate(req: unknown) {
        model.requests.push(req as never);
        calls += 1;
        if (calls === 1) await a.set({ may_respond: false });
        return {
          value: say(calls === 1 ? 'Weekdays from nine to five.' : 'May I have your name?'),
          usage: { inputTokens: 1, outputTokens: 1 },
          finishReason: 'stop',
          model: 'test',
        };
      },
    };
    const run = await a.ask([HOURS_QUESTION, 'And your opening hours in June?'], model as never);
    expect(run.memory).toEqual([[HOURS_TEXT], []]);
  });

  it('a settings read that fails answers nothing', async () => {
    const a = await answering();
    await a.knowledge.store.run("update settings set document = '{}' where singleton = 1");
    const turn = { parts: [{ type: 'text', text: HOURS_QUESTION, origin: 'party' }] } as never;
    expect(await a.provider.context(turn)).toEqual([]);
    // And a conversation whose never-say list cannot be read does not start.
    await expect(a.provider.atStart()).rejects.toThrow(/settings are not valid/);
  });
});
