// PANT-3487: the setup talk writes the public facts and the playbook from the same answers, so both may hold one
// sentence. The answer from the public entry is said; the rest of the playbook is not.
import { describe, expect, it } from 'vitest';
import { baseConfig } from '../screening/fixtures.js';
import { answering, HOURS, HOURS_QUESTION, say } from './support.js';

describe('an answer that the playbook holds too (PANT-3487)', () => {
  it('is said when the turn was given the public entry, and refused when it was not', async () => {
    const rest = 'Always put an angry customer straight through to the workshop manager.';
    const playbook = `${HOURS.body} ${rest}`;
    const desk = { offers: [], examples: [], fillers: false, playbook };
    const a = await answering('guests', { ...baseConfig(), desk });
    const asked = await a.ask([HOURS_QUESTION], [say(HOURS.body)]);
    expect(asked.memory[0]).toHaveLength(1);
    expect(asked.replies[0]).toBe(HOURS.body);
    // No question about it: the entry was not given, so the sentence is only the playbook's.
    const unasked = await a.ask(['Mm, thanks.'], [say(HOURS.body)]);
    expect(unasked.memory[0]).toEqual([]);
    expect(unasked.replies[0]).not.toContain('nine to five');
    const leak = await a.ask([HOURS_QUESTION], [say(rest)]);
    expect(leak.replies[0]).not.toContain('angry');
  });
});
