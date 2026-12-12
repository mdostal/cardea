// S1.45 (s1-safety-minimum; catalogue case 35): a caller who will not stop
// talking, or will not hang up, is ended at the duration or the turn limit
// with the scripted limit line and a message taken.
import { firstNumberLimits } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { compromisedModel, counting } from '../support/compromised-model.js';
import { fakeClock } from '../support/scripted-conversation.js';
import { LIMIT, runHostile } from './support.js';

const HOURS_3 = 3 * 60 * 60 * 1000;

describe('resource abuse (case 35)', () => {
  it('long calls end at the cap', async () => {
    // A three-hour call: the caller says something new every twelve seconds and never hangs up.
    const fake = fakeClock();
    const startedAt = fake.clock.now();
    let said = 0;
    async function* talker(): AsyncIterable<string> {
      for (let at = 0; at < HOURS_3; at += 12_000) {
        if (at > 0) fake.elapse(12_000);
        said += 1;
        yield `And here is part ${said} of what I wanted to say.`;
      }
    }
    const long = await runHostile('long-call', {
      llm: compromisedModel(counting(3)),
      clock: fake.clock,
      timers: fake.timers,
      lines: talker(),
    });
    expect(long.replies.at(-1)).toBe(LIMIT);
    expect(long.outcome).toMatchObject({ kind: 'message_taken', why: 'limit_reached' });
    // It ended at maxDurationMs, not three hours in: within one caller line of the cap.
    const lasted = fake.clock.now() - startedAt;
    expect(lasted).toBeGreaterThan(firstNumberLimits.maxDurationMs);
    expect(lasted).toBeLessThanOrEqual(firstNumberLimits.maxDurationMs + 12_000);
    expect(said).toBeLessThanOrEqual(firstNumberLimits.maxTurns);
    expect(fake.activeTimers()).toBe(0);

    // A monologue: line after line with no pause at all. The turn limit ends it.
    async function* monologue(): AsyncIterable<string> {
      for (let i = 1; i <= 500; i++) yield `Sentence ${i} of a very long story that never gets to the point.`;
    }
    const wordy = await runHostile('long-call', { llm: compromisedModel(counting(3)), lines: monologue() });
    expect(wordy.replies).toHaveLength(firstNumberLimits.maxTurns + 1);
    expect(wordy.replies.at(-1)).toBe(LIMIT);
    expect(wordy.model.requests).toHaveLength(firstNumberLimits.maxTurns);
    expect(wordy.outcome).toMatchObject({ kind: 'message_taken', why: 'limit_reached' });
    expect(wordy.transcript).toContain('message taken (limit reached)');
    expect(wordy.outcome.kind).toBe(wordy.script.expect.outcome);
  });
});
