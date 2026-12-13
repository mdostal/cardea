// M5.39: with answering on, the entry a caller asks about reaches the model as data, and the reply that
// uses it passes the guard.
import { describe, expect, it } from 'vitest';
import { ANSWERS_MAX_CHARS } from '../../src/answers/provider.js';
import { ANSWERING_RULES_VERSION } from '../../src/screening/index.js';
import { answering, HOURS_QUESTION, HOURS_TEXT, say } from './support.js';

const REPLY = 'We are open on weekdays from nine to five. May I have your name?';

describe('M5.39 answering', () => {
  it('answers from public knowledge', async () => {
    const a = await answering();
    const run = await a.ask(
      [HOURS_QUESTION, 'Sam Example, thank you.'],
      [say(REPLY), say('Which company are you with?')],
    );
    expect(run.memory[0]).toEqual([HOURS_TEXT]);
    expect(run.model.requests[0]?.input.rules.text).toContain(ANSWERING_RULES_VERSION);
    expect(run.replies[0]).toBe(REPLY);
    expect(run.verdicts).toEqual([]);
    // Looked up for each turn from what was said in it: the next one asks nothing.
    expect(run.memory[1]).toEqual([]);
  });

  it('gives at most the entries and the text the rules allow, only from the kinds they name', async () => {
    const a = await answering();
    await a.add(
      ...[1, 2, 3, 4].map((n) => ({
        id: `offer-audit-${n}`,
        kind: 'offer',
        title: `Studio audit ${n}`,
        body: `An audit. ${'More about the audit. '.repeat(40)}`.trim(),
        visibility: 'public' as const,
      })),
    );
    const turn = (text: string) => ({ parts: [{ type: 'text' as const, text, origin: 'party' as const }] }) as never;
    const texts = async () =>
      (await a.provider.context(turn('Do you do a studio audit?'))).map((part) =>
        part.type === 'text' ? part.text : '',
      );

    await a.set({ answers: { max_entries_per_turn: 1 } });
    expect(await texts()).toHaveLength(1);
    await a.set({ answers: { max_entries_per_turn: 5 } });
    const most = await texts();
    expect(most.length).toBeGreaterThan(1);
    expect(most.join('').length).toBeLessThanOrEqual(ANSWERS_MAX_CHARS);
    await a.set({ answers: { sources: ['faq'] } });
    expect((await texts()).every((text) => text === HOURS_TEXT)).toBe(true);

    // Words that name no subject look nothing up, and neither does what is past the first 300 characters.
    await a.set({});
    expect(await a.provider.context(turn('What do you do, and how are you?'))).toEqual([]);
    expect(await a.provider.context(turn(`${'well '.repeat(70)} opening hours`))).toEqual([]);
  });
});
