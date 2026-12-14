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

/** The shipped text of rules version 5 without answering, with the fixture's settings. It changes only with that version. */
const PLAIN_RULES_HASH = '94b5735069ae5dbe5abcd06127b23fdca2686c14c188420d03f296a12b2d21e0';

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
