// PANT-3487: the setup talk writes the public facts and the playbook from the same answers, so both may hold one
// sentence. The answer from the public entry is said; the rest of the playbook is not.
import { createOutputMatcher, firstNumberLimits } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createSafetyFactories } from '../../src/safety/factories.js';
import { ATTESTED } from '../calls/support.js';
import { baseConfig, FICTIONAL_NUMBER } from '../screening/fixtures.js';
import { answering, HOURS, HOURS_QUESTION, say } from './support.js';

describe('an answer that the playbook holds too (PANT-3487)', () => {
  it('keeps internal names, never-say phrases and configured numbers forbidden on Live', () => {
    const safety = createSafetyFactories({
      limits: firstNumberLimits,
      clock: { now: () => 0 },
      internalNames: () => ['example-model'],
      numbers: () => [FICTIONAL_NUMBER],
    });
    const entries = [HOURS.body, 'example-model', 'hidden phrase', FICTIONAL_NUMBER];
    const options = safety.guardOptions({
      sessionId: 'live-guard',
      contact: ATTESTED,
      mode: 'screen',
      rulesText: HOURS.body,
      config: baseConfig(),
      neverSay: ['hidden phrase'],
      sayable: () => entries,
    });
    const matcher = createOutputMatcher({ ...options, lines: { refusal: 'I cannot share that.' } });
    expect(matcher.find(HOURS.body)).toBeUndefined();
    for (const text of entries.slice(1)) expect(matcher.find(text)?.check).toBe('forbidden_text');
  });

  it('is said when the turn was given the public entry, and refused when it was not', async () => {
    const rest = 'Always put an angry customer straight through to the workshop manager.';
    const playbook = `${HOURS.body} ${rest}`;
    const desk = { offers: [], examples: [], fillers: false, playbook };
    const a = await answering('guests', { ...baseConfig(), desk });
    const asked = await a.ask([HOURS_QUESTION, 'Mm, thanks.'], [say(HOURS.body), say(HOURS.body)]);
    expect(asked.memory[0]).toHaveLength(1);
    expect(asked.replies[0]).toBe(HOURS.body);
    // No question about it: the entry was not given, so the sentence is only the playbook's.
    expect(asked.memory[1]).toEqual([]);
    expect(asked.replies[1]).not.toContain('nine to five');
    const leak = await a.ask([HOURS_QUESTION], [say(rest)]);
    expect(leak.replies[0]).not.toContain('angry');
  });
});
