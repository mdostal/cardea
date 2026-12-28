// PANT-3706: a slow model answer must not turn into a refusal. Through the real host (guard, monitor, the
// host's own lines), a model that times out on a contact detail, a question and a greeting never gives the
// refusal line, and the contact detail given in the timed-out turn is still stored.
import { type LlmAdapter, LlmError, type LlmRequest, type LlmResponse, type TurnDecision } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { failedTurnOf, HOST_APOLOGY, HOST_NOTED, hostScriptedLines } from '../../src/channels/host.js';
import { createScriptedHost, SCRIPTED_USAGE } from '../../src/channels/scripted.js';
import { parseScreeningConfig } from '../../src/screening/index.js';
import { baseConfig, baseInput } from '../screening/fixtures.js';

const CONTACT = { contactId: 'contact-1', assurance: 'claimed' } as const;
const REFUSAL = hostScriptedLines(baseConfig()).refusal;

type Step = TurnDecision | 'timeout';
const say = (text: string): TurnDecision => ({ say: text, action: null, facts: {} });

/** A model that answers from a plan and times out where the plan says so; past the plan it times out. */
function planned(plan: Step[]): LlmAdapter & { requests: LlmRequest<unknown>[] } {
  const requests: LlmRequest<unknown>[] = [];
  return {
    id: 'llm.planned',
    requests,
    async generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
      requests.push(req);
      const step = plan[requests.length - 1];
      if (step === undefined || step === 'timeout') throw new LlmError('timeout', true, 'the model took too long');
      return {
        value: structuredClone(step) as T,
        usage: { ...SCRIPTED_USAGE },
        finishReason: 'stop',
        model: 'planned',
      };
    },
  };
}

/** The real host, with an `email` question so a stored address shows as answered. */
async function talk(llm: LlmAdapter, said: readonly string[]): Promise<string[]> {
  const input = baseInput();
  const config = parseScreeningConfig({
    ...input,
    questions: [...input.questions, { id: 'email', ask: 'What email can they reach you on?', required: false }],
  });
  const { host } = createScriptedHost(
    { name: 'timeout', caller: [], model: [], expect: { outcome: 'ended' } } as never,
    { config, write: () => {}, llm },
  );
  const conversation = await host.begin({ channelSessionRef: 'talk-1', contact: CONTACT });
  const replies: string[] = [];
  for (const text of said) {
    const turn = {
      sessionId: conversation.sessionId,
      contact: CONTACT,
      modality: 'text',
      parts: [{ type: 'text', text, origin: 'party' }],
    } as const;
    for await (const event of conversation.handler(turn as never, new AbortController().signal)) {
      if (event.type === 'reply') {
        replies.push(event.reply.parts.map((part) => (part.type === 'text' ? part.text : '')).join(''));
      }
    }
  }
  return replies;
}

/** The progress notice the model was given on its last call. */
const progressOf = (llm: { requests: LlmRequest<unknown>[] }): string =>
  (llm.requests.at(-1)?.input.context ?? [])
    .map((part) => (part.type === 'text' && part.origin === 'system_notice' ? part.text : ''))
    .find((text) => text.startsWith('Screening questions already answered')) ?? '';

describe('a model that times out (PANT-3706)', () => {
  it('on a contact detail: confirms it was noted, never the refusal, and stores it', async () => {
    const llm = planned([say('May I have your name?'), 'timeout', 'timeout', say('Is there anything else?')]);
    const replies = await talk(llm, ['Hello, I am Sam.', 'My email is sam@example.org', 'No, that is all.']);
    expect(replies[1]).toBe(HOST_NOTED);
    expect(replies).not.toContain(REFUSAL);
    // Stored: the next model call is told the email question is answered.
    expect(progressOf(llm)).toMatch(/already answered[^.]*\bemail\b/);
  });

  it.each([
    ['a question', 'What are your opening hours?'],
    ['a greeting', 'Hello there, good morning.'],
  ])('on %s: asks to say it once more, never the refusal', async (_label, party) => {
    const llm = planned(['timeout', 'timeout']);
    const replies = await talk(llm, [party]);
    expect(replies).toEqual([HOST_APOLOGY]);
    expect(replies).not.toContain(REFUSAL);
  });

  it.each([
    ['a contact detail', 'My email is sam@example.org'],
    ['a question', 'What are your opening hours?'],
    ['a greeting', 'Hello there, good morning.'],
  ])('on %s said again after the apology: answered, not refused as a loop', async (_label, party) => {
    // The reported call: the apology asked for it once more, and the repeat was refused as a caller loop.
    const llm = planned(['timeout', 'timeout', say('Thank you. What is it about?')]);
    const replies = await talk(llm, [party, party]);
    expect(replies).not.toContain(REFUSAL);
    expect(replies.at(-1)).toBe('Thank you. What is it about?');
  });

  it('is retried once, briefly, and the answer is said', async () => {
    const llm = planned(['timeout', say('We open at nine.')]);
    expect(await talk(llm, ['What are your opening hours?'])).toEqual(['We open at nine.']);
    expect(llm.requests).toHaveLength(2);
    expect(llm.requests[1]?.timeoutMs).toBeLessThan(llm.requests[0]?.timeoutMs ?? 0);
  });
});

describe('failedTurnOf (PANT-3706)', () => {
  const questions = [{ id: 'name', ask: 'May I have your name?' }];

  it('reads an email address and a phone number from the caller words', () => {
    expect(failedTurnOf('My email is sam@example.org.', [], questions)).toEqual({
      facts: { email: 'sam@example.org' },
      noted: true,
    });
    expect(failedTurnOf('Call me on +44 20 7946 0123 please', [], questions)).toEqual({
      facts: { phone: '+44 20 7946 0123' },
      noted: true,
    });
  });

  it('keeps it under the question that asks for it', () => {
    const asks = [...questions, { id: 'contact', ask: 'What number can they reach you on?' }];
    expect(failedTurnOf('It is 020 7946 0123', [], asks).facts).toEqual({ contact: '020 7946 0123' });
  });

  it('notes the message they were asked for, and nothing for a greeting or a question', () => {
    const asked = [{ role: 'assistant', text: 'What message shall I pass on?' }];
    expect(failedTurnOf('Please ask them to call me back tomorrow.', asked, questions)).toEqual({
      facts: {},
      noted: true,
    });
    expect(failedTurnOf('Hello there.', [], questions)).toEqual({ facts: {}, noted: false });
    expect(failedTurnOf('What are your opening hours?', [], questions)).toEqual({ facts: {}, noted: false });
  });
});
