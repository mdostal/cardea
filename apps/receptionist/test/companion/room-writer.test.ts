// s18-room-writer: the outside step's own noticer and budget. It finds what the meeting itself left open (a promise
// nobody kept, a question nobody answered), writes candidates only, and stops when its own budget is spent. Fake
// models, a fixed clock, invented text only.
import { LlmError } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import {
  type CallLine,
  noticeRoom,
  OUTSIDE_RUNS_MAX,
  type OutsideInput,
  operatorAsk,
  ROOM_LINE_MAX_CHARS,
  roomLine,
  TOLD_THEM_ANSWER,
} from '../../src/meetings/companion/outside.js';
import { PRICING_CALL, room, T0, tidyModel, writingModel } from './support.js';

const input = (lines: readonly (readonly [string, string])[], ownLines: string[] = []): OutsideInput => ({
  transcript: lines.map(([who, text]): CallLine => ({ who, text })),
  knowledge: [],
  askAbout: undefined,
  ownLines,
});

describe('s18-room-writer: the outside step', () => {
  it('S18.43 "we will come back to pricing", never come back to: one candidate brings it up', async () => {
    const model = tidyModel();
    const r = room(model);
    r.call(PRICING_CALL);
    const run = await r.step.run();
    expect(run.status).toBe('candidates');
    const candidates = run.status === 'candidates' ? run.candidates : [];
    const pricing = candidates.filter((c) => /pricing/i.test(c.text));
    expect(pricing).toEqual([
      { text: 'Before we finish, shall we come back to pricing?', reason: 'promise', by: 'room' },
    ]);
    expect(model.requests).toHaveLength(1);
  });

  it('S18.43 with the model down, the same candidate comes from the template', async () => {
    const r = room({
      id: 'llm.down',
      generate: async () => {
        throw new LlmError('unavailable', false, 'the fake model is down');
      },
    });
    r.call(PRICING_CALL);
    expect(await r.step.run()).toEqual({
      status: 'candidates',
      candidates: [
        { text: 'Earlier we said we would come back to pricing. Shall we do that now?', reason: 'promise', by: 'room' },
      ],
    });
  });

  it('a promise the meeting kept, or one already raised, is no reason', () => {
    expect(noticeRoom(input(PRICING_CALL))).toEqual([{ kind: 'promise', topic: 'pricing' }]);
    expect(noticeRoom(input([...PRICING_CALL, ['Ben', 'Right, pricing: the plan is per seat.']]))).toEqual([]);
    expect(noticeRoom(input(PRICING_CALL, ['Before we finish, shall we come back to pricing?']))).toEqual([]);
    for (const said of [
      "Let's get back to the timeline later.",
      "We'll circle back to the contract terms.",
      'We can talk about hiring later.',
    ])
      expect(
        noticeRoom(input([['Ana', said]])).map((r) => r.kind),
        said,
      ).toEqual(['promise']);
  });

  it('a question somebody else answered is no reason; one nobody answered is', () => {
    const asked = [
      ['Ana', 'Who signs off the rollout?'],
      ['Ben', 'Moving on to the venue.'],
    ] as const;
    expect(noticeRoom(input(asked))).toEqual([{ kind: 'question', question: 'Who signs off the rollout?' }]);
    expect(noticeRoom(input([...asked, ['Ben', 'Oh, the rollout is signed off by me.']]))).toEqual([]);
  });

  it('nothing open, nothing to say, and the model is not called', async () => {
    const model = tidyModel();
    const r = room(model);
    r.call([
      ['Ana', 'Thanks for joining.'],
      ['Ben', 'Good to see you.'],
    ]);
    expect(await r.step.run()).toEqual({ status: 'nothing' });
    expect(model.requests).toEqual([]);
  });

  it("the operator's ask is checked like the rest and recorded as theirs", async () => {
    const r = room(writingModel(() => ['Could we hear a word on the training schedule?']));
    r.call([['Ana', 'Thanks for joining.']]);
    const ask = operatorAsk('  the training\nschedule  ');
    expect(ask).toBe('the training schedule');
    if (ask) r.step.askAbout(ask);
    expect(await r.step.run()).toEqual({
      status: 'candidates',
      candidates: [{ text: 'Could we hear a word on the training schedule?', reason: 'ask', by: 'operator' }],
    });
    expect(operatorAsk('   ')).toBeUndefined();
  });

  it('writes room lines only: one or two sentences, no links, never a repeat', async () => {
    expect(roomLine('One. Two! Three?')).toBe('One. Two!');
    expect(roomLine('See https://example.invalid/x now.')).toBe('See now.');
    expect(roomLine('x'.repeat(ROOM_LINE_MAX_CHARS + 1))).toBe('');
    const r = room(
      writingModel(() => [
        'Shall we pick up pricing?',
        'Shall we pick up pricing?',
        'Ben: Thanks for making the time today.',
      ]),
    );
    r.call(PRICING_CALL);
    const run = await r.step.run();
    expect(run.status === 'candidates' && run.candidates.map((c) => c.text)).toEqual([
      'Shall we pick up pricing?',
      'Ben: Thanks for making the time today.',
    ]);
  });

  it('has its own budget: a gap between model calls and a cap on calls for the call', async () => {
    const model = tidyModel();
    const r = room(model, undefined, { limits: { gapMs: 1000 } });
    for (let i = 0; i < OUTSIDE_RUNS_MAX + 2; i++) {
      r.clock.at = T0 + i * 1000;
      r.said('Ana', `Who owns item number ${i + 1} on the open list?`);
      const run = await r.step.run();
      expect(run.status, String(i)).toBe(i < OUTSIDE_RUNS_MAX ? 'candidates' : 'spent');
    }
    expect(model.requests).toHaveLength(OUTSIDE_RUNS_MAX);
    r.said('Ana', 'And who owns the budget?');
    r.clock.at += 500;
    expect((await r.step.run()).status).toBe('spent');
  });

  it('the answer to "what did you tell them?" is fixed and says nothing of the notes', () => {
    expect(TOLD_THEM_ANSWER).toBe(
      'I help the host with notes during the meeting. They can tell you more about that if they want to.',
    );
  });
});
