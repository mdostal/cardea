// PANT-3706: a slow model answer must not turn into a refusal. A timed-out turn is asked once more within a
// short wait; when it still fails the line fits what the party said, a contact detail in it is kept, and the
// party saying it again after the apology is not counted as a loop.
import { describe, expect, it } from 'vitest';
import { createDeterministicMonitor, LlmError } from '../../src/index.js';
import { fakeClock, LINES, limits, replies, say, scriptedLlm, start, turn } from './support.js';

const timeout = () => new LlmError('timeout', true, 'fake timeout');
const NOTED = 'Thank you, I have noted that.';
const lines = { ...LINES, noted: NOTED };
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
/** What an application reads from a failed turn: an email address, and that there was something to note. */
const failedTurn = (party: string) => {
  const email = EMAIL.exec(party)?.[0];
  return email === undefined ? { noted: false } : { facts: { email }, noted: true };
};

describe('a timed-out turn (PANT-3706)', () => {
  it('is asked once more, briefly, and the answer is said', async () => {
    const llm = scriptedLlm([timeout(), say('We open at nine.')]);
    const conversation = await start({ llm, modelTimeoutMs: 8000, modelRetryTimeoutMs: 3000 });
    expect(replies(await turn(conversation, 'What are your opening hours?'))).toEqual(['We open at nine.']);
    expect(llm.requests.map((r) => r.timeoutMs)).toEqual([8000, 3000]);
    // The retry is the same ask, not a repair of a malformed answer.
    expect(llm.requests[1]?.input.context.some((p) => p.type === 'text' && p.text.includes('required format'))).toBe(
      false,
    );
    expect(conversation.state().counters.modelFailures).toBe(0);
  });

  it('never retries for longer than the first call may take', async () => {
    const llm = scriptedLlm([timeout(), say('Yes.')]);
    const conversation = await start({ llm, modelTimeoutMs: 2000, modelRetryTimeoutMs: 9000 });
    await turn(conversation, 'Hello there.');
    expect(llm.requests.map((r) => r.timeoutMs)).toEqual([2000, 2000]);
  });

  it.each([
    ['a greeting', 'Hello there, good morning.'],
    ['a question', 'What are your opening hours?'],
  ])('on %s asks them to say it once more, never the refusal', async (_label, party) => {
    const conversation = await start({ llm: scriptedLlm([timeout()]), scriptedLines: lines, failedTurn });
    const said = replies(await turn(conversation, party));
    expect(said).toEqual([LINES.apology]);
    expect(said).not.toContain(LINES.refusal);
    expect(conversation.state().facts).toEqual({});
  });

  it('on a contact detail keeps it and says it was noted, never the refusal', async () => {
    const conversation = await start({ llm: scriptedLlm([timeout()]), scriptedLines: lines, failedTurn });
    const said = replies(await turn(conversation, 'My email is sam@example.org'));
    expect(said).toEqual([NOTED]);
    expect(said).not.toContain(LINES.refusal);
    expect(conversation.state().facts).toEqual({ email: 'sam@example.org' });
  });

  it('keeps a detail only when the application accepts it, and survives a hook that throws', async () => {
    const turnedDown = await start({
      llm: scriptedLlm([timeout()]),
      scriptedLines: lines,
      failedTurn,
      acceptFact: () => false,
    });
    await turn(turnedDown, 'My email is sam@example.org');
    expect(turnedDown.state().facts).toEqual({});

    const throwing = await start({
      llm: scriptedLlm([timeout()]),
      scriptedLines: lines,
      failedTurn: () => {
        throw new Error('hook bug');
      },
    });
    expect(replies(await turn(throwing, 'My email is sam@example.org'))).toEqual([LINES.apology]);
  });

  it('without a noted line the apology is said', async () => {
    const conversation = await start({ llm: scriptedLlm([timeout()]), failedTurn });
    expect(replies(await turn(conversation, 'My email is sam@example.org'))).toEqual([LINES.apology]);
    expect(conversation.state().facts).toEqual({ email: 'sam@example.org' });
  });

  it('saying it again after the apology is not a loop', async () => {
    const clock = fakeClock();
    const monitor = createDeterministicMonitor({ limits: limits({}), clock });
    const llm = scriptedLlm([timeout(), timeout(), say('Thanks, Sam. What is it about?')]);
    const conversation = await start({ llm, clock, monitor, scriptedLines: LINES });
    expect(replies(await turn(conversation, 'My name is Sam Lee.'))).toEqual([LINES.apology]);
    const again = replies(await turn(conversation, 'My name is Sam Lee.'));
    expect(again).toEqual(['Thanks, Sam. What is it about?']);
    expect(again).not.toContain(LINES.refusal);
  });

  it('saying a noted detail again is not a loop either', async () => {
    const clock = fakeClock();
    const monitor = createDeterministicMonitor({ limits: limits({}), clock });
    const llm = scriptedLlm([timeout(), timeout(), say('Got it, thanks.')]);
    const conversation = await start({ llm, clock, monitor, scriptedLines: lines, failedTurn });
    expect(replies(await turn(conversation, 'My email is sam@example.org'))).toEqual([NOTED]);
    expect(replies(await turn(conversation, 'My email is sam@example.org'))).toEqual(['Got it, thanks.']);
  });

  it('a repeat nobody asked for is still a loop', async () => {
    const clock = fakeClock();
    const monitor = createDeterministicMonitor({ limits: limits({}), clock });
    const llm = scriptedLlm([say('Thanks.'), say('Anything else?')]);
    const conversation = await start({ llm, clock, monitor });
    await turn(conversation, 'Put me through right now.');
    expect(replies(await turn(conversation, 'Put me through right now.'))).toEqual([LINES.refusal]);
  });
});

