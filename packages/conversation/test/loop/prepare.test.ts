// PANT-3537 (D134): the deep thinker prepares before anybody asks. Fake timers, scripted models, no network.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type BrainConfig,
  type ContentPart,
  type ConversationConfig,
  createConversation,
  isFollowUp,
  type LlmAdapter,
  LlmError,
  type LlmRequest,
  type LlmResponse,
  type PreparedNotes,
  type ThoughtDecision,
  type ThoughtEvent,
  type TurnDecision,
} from '../../src/index.js';
import {
  GIVEN_NOTICE,
  MOVES_NOTICE,
  NOT_YET_NOTICE,
  OPENING_NOTICE,
  PREPARING_NOTICE,
  SET_ASIDE_NOTICE,
} from '../../src/loop/brain.js';
import { worthPreparing } from '../../src/loop/jobs.js';
import { CONTACT, config, partyTurn, RULES, replies, SESSION, type Step, scriptedLlm } from './support.js';

const OFFER = 'I would like to offer you ten percent of every project you send us.';
const FIRST: PreparedNotes = {
  about: 'a referral deal',
  ask: ['What kind of projects are they?', 'Ten percent of what, exactly?'],
  reply: 'It sounds worth a look if the work is real.',
  avoid: 'Do not accept.',
  enough: false,
  sources: [1],
};
const READY: PreparedNotes = { ...FIRST, ask: [], reply: 'Ten percent of paid invoices is fair.', enough: true };

function deep(notes: (PreparedNotes | 'never')[], delayMs = 1_000) {
  const requests: LlmRequest<unknown>[] = [];
  const llm: LlmAdapter = {
    id: 'llm.deep',
    generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
      const value = notes[Math.min(requests.length, notes.length - 1)];
      requests.push(req);
      return new Promise((resolve) => {
        if (value === 'never') return;
        setTimeout(
          () =>
            resolve({
              value: value as T,
              usage: { inputTokens: 10, outputTokens: 10 },
              finishReason: 'stop',
              model: 'deep-1',
            }),
          delayMs,
        );
      });
    },
  };
  return { llm, requests };
}

const front = (
  say: string,
  thought: Partial<ThoughtDecision> = {},
  action: TurnDecision['action'] = null,
): TurnDecision => ({ say, action, thought: { move: 'answer', ask: null, ...thought } });

const texts = (req: LlmRequest<unknown> | undefined, origin: ContentPart['origin']): string[] =>
  (req?.input.context ?? []).flatMap((part) => (part.origin === origin && part.type === 'text' ? [part.text] : []));

async function start(
  steps: Step[],
  brain: Partial<BrainConfig> & { llm: LlmAdapter },
  more: Partial<ConversationConfig> = {},
) {
  const llm = scriptedLlm(steps);
  const events: ThoughtEvent[] = [];
  const conversation = await createConversation(
    config({
      llm,
      clock: { now: () => Date.now() },
      brain: { prepare: true, onThought: (event) => events.push(event), ...brain },
      ...more,
    }),
    { sessionId: SESSION, contact: CONTACT },
  );
  const say = async (text: string): Promise<string[]> => {
    const out = [];
    for await (const event of conversation.handler(partyTurn(text), new AbortController().signal)) out.push(event);
    return replies(out);
  };
  return { conversation, llm, events, say };
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('PANT-3537 notes prepared before anybody asks', () => {
  it('starts on an offer beside the call of the front, reads the sources, and gives the front its notes as data', async () => {
    const brain = deep([FIRST]);
    const { say, llm, conversation } = await start([front('Tell me more?', { move: 'hold' })], {
      llm: brain.llm,
      thinking: 'low',
      context: async () => [{ type: 'text', text: 'knowledge entry: Referrals\nWe like them.', origin: 'memory' }],
    });
    expect(await say(OFFER)).toEqual(['Tell me more?']);
    await vi.advanceTimersByTimeAsync(0);
    expect(brain.requests).toHaveLength(1);
    const asked = brain.requests[0];
    expect(asked?.input.rules).toBe(RULES);
    expect(asked?.thinking).toBe('low');
    expect(texts(asked, 'memory')).toEqual(['Source 1. knowledge entry: Referrals\nWe like them.']);
    expect(asked?.history).toEqual([{ role: 'party', text: OFFER }]);
    // The front knows on this very turn that it is being thought about.
    expect(texts(llm.requests[0], 'system_notice')).toContain(OPENING_NOTICE);

    await say('We build web shops for small firms.');
    // Still at work: the front knows that, and nothing else.
    expect(texts(llm.requests[1], 'system_notice')).toContain(PREPARING_NOTICE);
    expect(texts(llm.requests[1], 'brain')).toEqual([]);

    await vi.advanceTimersByTimeAsync(1_000);
    await say('Around twenty a year.');
    const notes = texts(llm.requests[2], 'brain').join('\n');
    expect(notes).toContain('Question 1: What kind of projects are they?');
    expect(notes).toContain('What to say about it: It sounds worth a look');
    // What the deep model wrote never sits in a notice, which is the engine's own word.
    expect(texts(llm.requests[2], 'system_notice').join('\n')).not.toContain('What kind of projects');
    expect(conversation.thoughts()[0]).toMatchObject({ kind: 'prepare', sources: ['knowledge entry: Referrals'] });
    expect(conversation.thoughts().filter(isFollowUp)).toEqual([]);
  });

  it('works again with what was added, one call at a time, and marks the reply as given', async () => {
    const brain = deep([FIRST, READY]);
    const { say, llm } = await start(
      [
        front('What kind of work?', { move: 'hold' }),
        front('And of what exactly?'),
        front('Coming back to your ten percent: that is fair, and a person decides.', { move: 'return', told: ['t1'] }),
        front('Thank you.'),
      ],
      { llm: brain.llm },
    );
    await say(OFFER);
    await say('Web shops, about twenty a year.');
    expect(brain.requests).toHaveLength(1); // The first is let finish.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(brain.requests).toHaveLength(2); // Then the addition is thought through.
    expect(brain.requests[1]?.history).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1_000);
    await say('Of paid invoices, for a year.');
    expect(texts(llm.requests[2], 'system_notice').join('\n')).toContain('Notes t1 hold a considered reply');
    await say('Good.');
    expect(texts(llm.requests[3], 'system_notice')).toContain(GIVEN_NOTICE);
    expect(texts(llm.requests[3], 'brain')).toEqual([]);
  });

  it('makes a call that never came back once more, within the same deadline', async () => {
    const brain = deep([READY]);
    const waits: number[] = [];
    const stalls: LlmAdapter = {
      id: 'llm.stalls',
      generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
        waits.push(req.timeoutMs);
        if (waits.length > 1) return brain.llm.generate(req);
        return new Promise((_, reject) =>
          setTimeout(() => reject(new LlmError('timeout', true, 'no answer')), req.timeoutMs),
        );
      },
    };
    const { say, conversation } = await start([front('Tell me more?', { move: 'hold' })], {
      llm: stalls,
      timeoutMs: 20_001,
    });
    await say(OFFER);
    await vi.advanceTimersByTimeAsync(12_000);
    // Whole milliseconds: a timer takes nothing else.
    expect(waits).toEqual([10_001, 10_000]);
    expect(conversation.thoughts()[0]).toMatchObject({ kind: 'prepare', status: 'answered' });
  });

  it('never makes a front turn wait, however slow the deep model is', async () => {
    const brain = deep(['never']);
    const { say, conversation } = await start([front('What is it about?'), front('Who is it for?')], {
      llm: brain.llm,
      timeoutMs: 5_000,
    });
    const before = Date.now();
    await say(OFFER);
    await say('It is for shops.');
    expect(Date.now()).toBe(before);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(conversation.thoughts()[0]).toMatchObject({ status: 'failed', failure: 'timeout' });
  });

  it('does not start over when the front only names what the notes were just started for', async () => {
    const brain = deep([READY], 3_000);
    const { say, conversation } = await start([front('Tell me more?', { move: 'hold', about: 'Tern Print offer' })], {
      llm: brain.llm,
    });
    await say(OFFER);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(brain.requests).toHaveLength(1);
    expect(conversation.thoughts()).toMatchObject([{ kind: 'prepare', status: 'answered' }]);
  });

  it('offers the notes, not the thinner answer beside them, to a question handed over on the same turn', async () => {
    const brain = deep([READY]);
    const { say, llm, conversation } = await start(
      [
        front('May I ask a few things?', { move: 'hold', ask: 'Should we take ten percent?' }),
        front('Ten percent of paid invoices sounds fair; the team decides.', { move: 'return', told: ['t1'] }),
      ],
      { llm: brain.llm },
    );
    await say(OFFER);
    await vi.advanceTimersByTimeAsync(1_000);
    await say('Yes, go ahead.');
    expect(texts(llm.requests[1], 'brain').some((text) => text.startsWith('Thought t2'))).toBe(false);
    expect(texts(llm.requests[1], 'brain').some((text) => text.startsWith('Notes t1'))).toBe(true);
    expect(conversation.thoughts().map(({ kind, closed }) => [kind, closed])).toEqual([
      ['prepare', 'told'],
      ['answer', 'told'],
    ]);
  });

  it('sets the notes aside when it is about another company, starts again, and has the front say so once', async () => {
    const brain = deep([FIRST, { ...FIRST, about: 'printing', reply: 'Ask what they print.' }]);
    const { say, llm, conversation, events } = await start(
      [front('What work is it?'), front('I had that wrong, sorry. What do you print?', { about: 'Tern Print' })],
      { llm: brain.llm },
    );
    await say(OFFER);
    await vi.advanceTimersByTimeAsync(1_000);
    await say('No, I am with Tern Print, this is about brochures.');
    await say('Brochures.');
    const now = llm.requests[2];
    expect(texts(now, 'system_notice')).toContain(SET_ASIDE_NOTICE);
    expect(texts(now, 'brain').join('\n')).not.toContain('It sounds worth a look');
    expect(texts(brain.requests[1], 'brain')).toEqual(['Now about: Tern Print']);
    await vi.advanceTimersByTimeAsync(1_000);
    await say('Mostly in spring.');
    expect(texts(llm.requests[3], 'system_notice')).not.toContain(SET_ASIDE_NOTICE);
    expect(texts(llm.requests[3], 'brain').join('\n')).toContain('Notes t2 about Tern Print');
    // The record keeps what was prepared, marked.
    expect(conversation.thoughts()).toMatchObject([
      { id: 't1', closed: 'set_aside', status: 'answered' },
      { id: 't2', subject: 'Tern Print' },
    ]);
    expect(events.map((event) => event.type)).toContain('set_aside');
  });

  it('asks a front that wants to close before the reply was given once more, and the call goes on', async () => {
    const brain = deep([READY]);
    const { say, llm, conversation } = await start(
      [
        front('What work is it?'),
        front('I will pass it on. Goodbye.', {}, { type: 'take_message', message: { reason: 'offer' } }),
        front('About your ten percent: that sounds fair.', { move: 'return', told: ['t1'] }),
      ],
      { llm: brain.llm },
    );
    await say(OFFER);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await say('Web shops.')).toEqual(['About your ten percent: that sounds fair.']);
    expect(texts(llm.requests[2], 'system_notice')).toContain(NOT_YET_NOTICE);
    expect(conversation.outcome()).toBeUndefined();
  });

  it('lets a caller who asks to be called back, and says on what, finish without a second ask (PANT-3627)', async () => {
    const brain = deep([READY]);
    const { say, llm, conversation } = await start(
      [
        front('What work is it?'),
        front('I will pass it on. Goodbye.', {}, { type: 'take_message', message: { reason: 'offer' } }),
      ],
      { llm: brain.llm },
    );
    await say(OFFER);
    await vi.advanceTimersByTimeAsync(1_000);
    await say('Can somebody call me back? It is 202-555-0143.');
    expect(llm.requests).toHaveLength(2);
    expect(conversation.outcome()?.action.type).toBe('take_message');
  });

  it('lets somebody who is leaving go, and says that a question is still open', async () => {
    const brain = deep(['never']);
    const { say, llm, conversation } = await start(
      [
        front('I will come back to that. What is the rush?', { move: 'park', ask: 'Can they deliver by Friday?' }),
        front('Goodbye then.', {}, { type: 'end', reason: 'caller_request' }),
      ],
      { llm: brain.llm },
    );
    await say('Can you deliver by Friday at all?');
    expect(await say('I have to go, bye.')).toEqual([
      'I still owe you an answer on one thing, so somebody will come back to you on it. Goodbye then.',
    ]);
    expect(llm.requests).toHaveLength(2);
    expect(conversation.outcome()?.action.type).toBe('end');
  });

  it('spends its own budget: reaching it stops the notes, never the call', async () => {
    const brain = deep([FIRST]);
    const { say, conversation } = await start([front('And?')], { llm: brain.llm, maxCostUnits: 20 });
    await say(OFFER);
    await vi.advanceTimersByTimeAsync(1_000);
    await say('There is more to it, let me explain it all.');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(brain.requests).toHaveLength(1);
    expect(conversation.outcome()).toBeUndefined();
  });

  it('does nothing unless preparing is switched on', async () => {
    const brain = deep([FIRST]);
    const { say, llm } = await start([front('Go on.')], { llm: brain.llm, prepare: false });
    await say(OFFER);
    expect(brain.requests).toHaveLength(0);
    expect(texts(llm.requests[0], 'system_notice')).not.toContain(MOVES_NOTICE);
  });
});

describe('PANT-3537 what is worth preparing for', () => {
  const memory: ContentPart = { type: 'text', text: 'x', origin: 'memory' };
  it.each([
    [OFFER, [], true],
    ['Could you explain how you price larger projects?', [], true],
    ['My name is Rowan Vale.', [], false],
    ['Hello, how are you?', [memory], true],
    ['Yes please.', [memory], false],
  ] as const)('%s', (said, seen, worth) => {
    expect(worthPreparing(said, seen)).toBe(worth);
  });
});
