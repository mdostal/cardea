// What code hears in a setup chat message beside the model (PANT-3516).
import { describe, expect, it } from 'vitest';
import { hear, laterLine } from '../../src/setup-chat/heard.js';

describe('heard', () => {
  it('keeps what is for later out of the jobs', () => {
    const heard = hear('Answer every call politely. Run outreach campaigns to new prospects.');
    expect(heard.later.map(({ what }) => what)).toEqual(['outreach']);
    expect([...heard.jobs.values()].flat()).toEqual(['Answer every call politely']);
  });

  it('names each kind for later once and agrees with it', () => {
    const two = [
      { what: 'outreach', text: 'outreach campaigns to prospects' },
      { what: 'outreach', text: 'cold calls to new leads' },
    ];
    expect(laterLine(two)).toBe(
      'Outreach is not something this install does yet, so I listed them under "For later" beside the plan, in your words.',
    );
    expect(laterLine([two[0]!, { what: 'funnels', text: 'drip funnels for leads' }])).toMatch(
      /^Outreach and funnels are /,
    );
  });
});
