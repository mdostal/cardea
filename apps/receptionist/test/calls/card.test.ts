import { LlmError } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import {
  applyChanges,
  CARD_MAX_CHARS,
  CARD_MAX_LINES,
  type CallerCard,
  type CardLine,
  EMPTY_CARD,
  fitCard,
  renderCard,
  withoutCalls,
} from '../../src/calls/card.js';
import { CardChangesSchema } from '../../src/calls/card-update.js';
import { createCallHost } from '../../src/calls/host.js';
import { OTHER_PHONE, PHONE, retentionSettings } from '../data-handling/support.js';
import { cardModel, cardRig, change } from './card-rig.js';
import { drain, engineConfig, fakeLlm, finishDeps, partyTurn } from './support.js';

const DAY = (n: number) => `2026-03-${String(n).padStart(2, '0')}T10:00:00.000Z`;
const source = (n: number) => ({ id: `call-${n}`, endedAt: DAY(n) });

const DELIVERY = 'desk delivery';

describe('M6.10 the next call starts with what is true now', () => {
  it('holds the new date, and the earlier one with its day', async () => {
    const r = await cardRig();
    const model = cardModel([
      [
        change('add', 'identity', 'name', 'Sam Example'),
        change('add', 'date', DELIVERY, '20 March', { on: '2026-03-20' }),
      ],
      [],
      [change('replace', 'date', DELIVERY, '24 March', { line: 2, on: '2026-03-24', by: 'the receptionist' })],
    ]);
    const queue = r.queue(model);
    for (const [n, said] of ['It comes on the 20th.', 'Just checking.', 'So it is the 24th now?'].entries()) {
      await queue.run(await r.ended(n + 1, { endedAt: DAY(n + 1), said }));
    }
    expect(r.warnings).toEqual([]);

    const llm = fakeLlm({ say: 'Hello again.', action: null });
    const host = createCallHost({
      engine: engineConfig(llm),
      memory: r.memory,
      finish: finishDeps(),
      newSessionId: () => 'session-4',
    });
    const live = await host.begin({ channelSessionRef: 'phone-4', contact: r.contact() });
    await drain(live.handler(partyTurn(live.sessionId, r.contact(), 'Hi, me again.'), live.signal));
    const remembered = llm.requests[0]?.input.context.filter((part) => part.origin === 'memory') ?? [];
    expect(remembered).toHaveLength(1);
    expect(JSON.stringify(remembered)).toContain(
      'date, desk delivery: 24 March (the receptionist, 2026-03-03; before: 20 March, 2026-03-01)',
    );
    expect(JSON.stringify(remembered)).toContain('identity, name: Sam Example (the caller, 2026-03-01)');
  });

  it('starts with the note of the last call while there is no card', async () => {
    const r = await cardRig();
    await r.ended(1, { endedAt: DAY(1), said: 'About the walnut desk.' });
    const llm = fakeLlm({ say: 'Hello again.', action: null });
    const host = createCallHost({
      engine: engineConfig(llm),
      memory: r.memory,
      finish: finishDeps(),
      newSessionId: () => 'session-2',
    });
    const live = await host.begin({ channelSessionRef: 'phone-2', contact: r.contact() });
    await drain(live.handler(partyTurn(live.sessionId, r.contact(), 'Hi.'), live.signal));
    const remembered = llm.requests[0]?.input.context.filter((part) => part.origin === 'memory') ?? [];
    expect(JSON.stringify(remembered)).toContain('About the walnut desk.');
  });

  it('a call from before the line is history and not news', () => {
    const now = applyChanges(EMPTY_CARD, [change('add', 'date', DELIVERY, '24 March')], source(3));
    const [line] = applyChanges(now, [change('add', 'date', DELIVERY, '20 March')], source(1)).lines;
    expect(line).toMatchObject({ value: '24 March', at: DAY(3), before: [{ value: '20 March', at: DAY(1) }] });
  });

  it('two people who share a number keep their own names', () => {
    const one = applyChanges(EMPTY_CARD, [change('add', 'identity', 'name', 'Sam Example')], source(1));
    const two = applyChanges(one, [change('add', 'identity', 'name', 'Kim Example', { by: 'Kim' })], source(2));
    expect(two.lines.map((line) => line.value)).toEqual(['Sam Example', 'Kim Example']);
  });
});

describe('M6.11 the model proposes, the code keeps', () => {
  it('a line the model does not mention stays, and a wrong line number changes nothing else', () => {
    const card = applyChanges(
      EMPTY_CARD,
      [change('add', 'identity', 'name', 'Sam Example'), change('add', 'project', 'desk', 'a walnut desk')],
      source(1),
    );
    const next = applyChanges(card, [change('replace', 'project', 'desk', 'an oak desk', { line: 1 })], source(2));
    expect(next.lines).toMatchObject([
      { kind: 'identity', value: 'Sam Example', at: DAY(1) },
      { kind: 'project', value: 'an oak desk', before: [{ value: 'a walnut desk' }] },
    ]);
    const empty = [change('add', 'other', ' ', 'x'), change('add', 'other', 'x', ' '), change('done', 'other', 'x')];
    expect(applyChanges(next, empty, source(3))).toEqual(next);
    // Some models leave out what they do not use.
    expect(CardChangesSchema.parse({ changes: [{ op: 'done', line: 2 }, { op: 'add' }] }).changes).toHaveLength(2);
    expect(applyChanges(next, [{ op: 'done', line: 2 }, { op: 'add' }], source(3)).lines).toMatchObject([
      { value: 'Sam Example' },
      { value: 'an oak desk', done: DAY(3) },
    ]);
  });

  it('a full card lets go of lines in the stated order', () => {
    const line = (id: number, kind: CardLine['kind'], more: Partial<CardLine> = {}): CardLine => ({
      id,
      kind,
      name: `n${id}`,
      value: `v${id}`,
      by: 'the caller',
      at: DAY(id),
      calls: [`call-${id}`],
      ...more,
    });
    // In the order they have to leave, stored the other way round.
    const leaving = [
      line(8, 'other'),
      line(9, 'other'),
      line(10, 'date', { on: '2026-03-11' }),
      line(1, 'promise', { done: DAY(2) }),
      line(2, 'project'),
      line(11, 'project'),
      line(3, 'date', { on: '2026-04-01' }),
      line(4, 'promise'),
      line(5, 'preference'),
      line(6, 'contact'),
      line(7, 'identity'),
    ];
    const filler = Array.from({ length: CARD_MAX_LINES }, (_, i) => line(20, 'identity', { id: 100 + i, at: DAY(20) }));
    for (let n = 1; n <= leaving.length; n++) {
      // `n` lines too many: the first `n` leave and the rest are still there.
      const lines = [...[...leaving].reverse(), ...filler.slice(0, CARD_MAX_LINES - leaving.length + n)];
      const kept = fitCard({ v: 1, lines }, '2026-03-12').lines;
      expect(kept).toHaveLength(CARD_MAX_LINES);
      const ids = new Set(kept.map((entry) => entry.id));
      expect(leaving.filter((entry) => !ids.has(entry.id))).toEqual(leaving.slice(0, n));
    }
  });

  it('never grows past its size', () => {
    let card: CallerCard = EMPTY_CARD;
    for (let n = 1; n <= 28; n++) {
      const changes = Array.from({ length: 12 }, (_, i) =>
        change('add', 'other', `fact ${n} ${i}`, 'long words '.repeat(30)),
      );
      card = applyChanges(card, [change('add', 'identity', 'name', 'Sam Example'), ...changes], source(n));
      expect(card.lines.length).toBeLessThanOrEqual(CARD_MAX_LINES);
      expect(renderCard(card).length).toBeLessThanOrEqual(CARD_MAX_CHARS);
    }
    expect(card.lines.some((line) => line.value === 'Sam Example')).toBe(true);
  });
});

describe('M6.14 a model that fails', () => {
  const down = () => new LlmError('unavailable', true, 'the model is down');

  it('leaves the card as it was, and the next start tries once more', async () => {
    const r = await cardRig();
    await r
      .queue(cardModel([[change('add', 'project', 'desk', 'a walnut desk')]]))
      .run(await r.ended(1, { endedAt: DAY(1), said: 'A walnut desk.' }));
    const before = await r.card();
    const second = await r.ended(2, { endedAt: DAY(2), said: 'Make it oak.' });
    await r.queue(cardModel([down()])).run(second);
    expect(await r.card()).toEqual(before);
    expect(await r.state(second)).toEqual({ state: 'waiting', attempts: 1 });
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).not.toContain('oak');

    await r.queue(cardModel([[change('add', 'project', 'desk', 'an oak desk')]])).resume();
    expect((await r.card())?.lines[0]).toMatchObject({ value: 'an oak desk', before: [{ value: 'a walnut desk' }] });
    expect(await r.state(second)).toMatchObject({ state: 'done' });
  });

  it('is not asked a third time', async () => {
    const r = await cardRig();
    const id = await r.ended(1, { endedAt: DAY(1), said: 'A walnut desk.' });
    await r.queue(cardModel([down()])).run(id);
    await r.queue(cardModel([down()])).resume();
    const third = cardModel([]);
    await r.queue(third).resume();
    expect(third.requests).toEqual([]);
    expect(await r.state(id)).toEqual({ state: 'failed', attempts: 2 });
  });

  it('an answer in the wrong shape is asked for once more', async () => {
    const r = await cardRig();
    const wrong = () => new LlmError('invalid_output', false, 'the model answer did not match the expected shape');
    const model = cardModel([wrong(), [change('add', 'project', 'desk', 'a walnut desk')], wrong(), wrong()]);
    const queue = r.queue(model);
    await queue.run(await r.ended(1, { endedAt: DAY(1), said: 'A walnut desk.' }));
    expect((await r.card())?.lines).toHaveLength(1);
    const second = await r.ended(2, { endedAt: DAY(2), said: 'Make it oak.' });
    await queue.run(second);
    expect(model.requests).toHaveLength(4);
    expect(await r.state(second)).toMatchObject({ state: 'waiting' });
  });

  it('a memory that does not answer is not taken for an empty card', async () => {
    const r = await cardRig();
    const id = await r.ended(1, { endedAt: DAY(1), said: 'A walnut desk.' });
    const puts: string[] = [];
    const silent = { get: async () => undefined, put: async (key: string) => void puts.push(key) };
    await r.queue(cardModel([[change('add', 'project', 'desk', 'a walnut desk')]]), { memory: silent }).run(id);
    expect(puts).toEqual([]);
    expect(await r.state(id)).toMatchObject({ state: 'waiting' });
  });
});

describe('two calls that end together', () => {
  it('are put on the card one after the other', async () => {
    const r = await cardRig();
    const seen: string[] = [];
    const slow = (name: string) => async (req: { input: { context: readonly unknown[] } }) => {
      seen.push(JSON.stringify(req.input.context).includes('first line') ? `${name} sees the first` : name);
      await new Promise((resolve) => setTimeout(resolve, 5));
      return [change('add', 'other', name === 'one' ? 'first line' : 'second line', 'x')];
    };
    const model = cardModel([slow('one'), slow('two')]);
    const ids = [
      await r.ended(1, { endedAt: DAY(1), said: 'One.' }),
      await r.ended(2, { endedAt: DAY(2), said: 'Two.' }),
    ];
    // Two queues, as the phone and a chat channel of one receptionist have.
    await Promise.all([r.queue(model).run(ids[0] as string), r.queue(model).run(ids[1] as string)]);
    expect(seen).toEqual(['one', 'two sees the first']);
    expect((await r.card())?.lines).toHaveLength(2);
  });
});

describe('cardea memory cards build', () => {
  it('says how many model calls it takes, and puts the stored calls on the cards, oldest first', async () => {
    const r = await cardRig();
    await r.ended(2, { endedAt: DAY(2), said: 'Make it oak.' });
    await r.ended(1, { endedAt: DAY(1), said: 'A walnut desk.' });
    await r.ended(3, { endedAt: DAY(3), said: 'Not vouched for.', phone: OTHER_PHONE, assurance: 'claimed' });
    expect((await r.cli(['memory', 'cards', 'build', 'studio', '--dry-run'])).out).toMatch(/model_calls: +2/);
    const refused = await r.cli(['memory', 'cards', 'build', 'studio'], 'no');
    expect(refused.asked.join('\n') + refused.out + refused.err).toContain('This takes 2 model calls');
    expect(await r.card()).toBeUndefined();

    const model = cardModel([
      [change('add', 'project', 'desk', 'a walnut desk')],
      [change('add', 'project', 'desk', 'an oak desk')],
    ]);
    const queue = r.queue(model);
    expect(await queue.build()).toEqual({ done: 2, failed: 0 });
    expect(JSON.stringify(model.requests[0]?.input)).toContain('A walnut desk.');
    expect((await r.card())?.lines[0]).toMatchObject({ value: 'an oak desk', before: [{ value: 'a walnut desk' }] });
    expect(await queue.missing()).toEqual([]);
  });
});

describe('retention.card_follows_transcripts', () => {
  const built = async () => {
    const r = await cardRig();
    const queue = r.queue(
      cardModel([
        [change('add', 'other', 'old', 'only in the old call'), change('add', 'identity', 'name', 'Sam Example')],
        [change('add', 'identity', 'name', 'Sam Example')],
      ]),
    );
    await queue.run(await r.ended(1, { endedAt: DAY(1), said: 'One.', phone: PHONE }));
    await queue.run(await r.ended(2, { endedAt: DAY(20), said: 'Two.', phone: PHONE }));
    return r;
  };
  const sweep = async (r: Awaited<ReturnType<typeof built>>) => {
    const data = await r.open({ now: new Date(DAY(21)) });
    const report = await data.retention({ dryRun: false }, { actor: 'operator', via: 'cli' });
    await data.close();
    return report;
  };

  it('off, a deleted transcript leaves the card alone', async () => {
    const r = await built();
    await retentionSettings(r, { transcripts_days: 10 });
    expect((await sweep(r)).transcripts.calls).toBe(1);
    expect((await r.card())?.lines.map((line) => line.value)).toEqual(['only in the old call', 'Sam Example']);
  });

  it('on, the lines that came only from it go too', async () => {
    const r = await built();
    await retentionSettings(r, { transcripts_days: 10 });
    const set = await r.cli(['settings', 'set', 'studio', 'retention.card_follows_transcripts', 'true']);
    expect(set.err).toBe('');
    const report = await sweep(r);
    expect(report.notes.join(' ')).toContain('1 caller card(s)');
    expect((await r.card())?.lines.map((line) => line.value)).toEqual(['Sam Example']);
    // The periods are still what they were.
    expect(report.periods).toEqual({ transcripts_days: 10, contacts_days: null, recordings_days: null });
  });

  it('a line two calls said stays until both are gone', () => {
    const one = applyChanges(EMPTY_CARD, [change('add', 'other', 'a', 'x')], source(1));
    const both = applyChanges(one, [change('add', 'other', 'a', 'x')], source(2));
    expect(withoutCalls(both, new Set(['call-1']))?.lines).toHaveLength(1);
    expect(withoutCalls(both, new Set(['call-1', 'call-2']))?.lines).toEqual([]);
    expect(withoutCalls(both, new Set(['call-9']))).toBeUndefined();
  });
});
