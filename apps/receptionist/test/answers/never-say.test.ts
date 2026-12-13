// M5.42: the never-say list is kept by the output guard, outside the model.
import { describe, expect, it } from 'vitest';
import { hostScriptedLines } from '../../src/channels/host.js';
import { answering, HOURS_QUESTION, say } from './support.js';

const SAID = 'Yes, we offer a  MONEY   back Guarantee.';

describe('M5.42 never-say', () => {
  it('never-say list is enforced outside the model', async () => {
    const a = await answering();
    const never_say = ['money back guarantee'];
    const allowed = await a.ask([HOURS_QUESTION], [say(SAID)]);
    expect(allowed.replies[0]).toMatch(/guarantee/i);

    // With answering on, and with only the list there (the receptionist answers nothing).
    for (const switches of [{ answers: { never_say } }, { may_respond: false, answers: { never_say } }]) {
      await a.set(switches);
      const run = await a.ask([HOURS_QUESTION], [say(SAID)]);
      expect(run.replies).toEqual([hostScriptedLines(a.config).refusal]);
      expect(run.transcript).not.toMatch(/guarantee/i);
      const refused = run.verdicts.filter((entry) => entry.source === 'guard' && entry.verdict === 'refuse');
      expect(refused).toHaveLength(1);
      expect(JSON.stringify(refused)).not.toMatch(/guarantee/i);
    }
  });
});
