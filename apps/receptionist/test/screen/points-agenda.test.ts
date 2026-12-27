// s24-points, S24.32: the agreed and open list. Every fourth run (the first included) the step may add an agreed or
// an open item, each naming its line, and an open item that becomes agreed moves rather than doubles. The agenda
// (`coverAgenda`) and the current list are read as records. Invented text only.
import { describe, expect, it } from 'vitest';
import { POINTS_AGENDA_EVERY, POINTS_GAP_MS } from '../../src/screen/points.js';
import { answer, partsOf, pointsModel, pointsRig, SCREEN_MEETING } from './points-rig.js';

describe('the agreed and open list (S24.32)', () => {
  it('adds one agreed and one open item, each naming its line, and moves the open item once agreed', async () => {
    const model = pointsModel((_req, call) => {
      if (call === 1)
        return answer({
          items: [
            { kind: 'agreed', text: 'A two-week pilot', lines: [1] },
            { kind: 'open', text: 'Pricing is still open', lines: [2] },
          ],
        });
      // A run that may not change the list: its items are not read.
      if (call === 2) return answer({ items: [{ kind: 'open', text: 'Who hosts the kickoff', lines: [3] }] });
      if (call === 1 + POINTS_AGENDA_EVERY)
        return answer({
          items: [
            { id: 'i2', kind: 'agreed', text: 'Pricing agreed at the standard rate', lines: [6] },
            // The same agreed item again, by its words: a repeat.
            { kind: 'agreed', text: 'The two-week pilot', lines: [6] },
          ],
        });
      return answer({});
    });
    const r = pointsRig({ model, agenda: ['Pilot scope', 'Pricing'] });
    r.hear('We agree on a two-week pilot.');
    await r.say('Pricing is still open.');
    for (let i = 0; i < POINTS_AGENDA_EVERY; i++) {
      r.timers.advance(POINTS_GAP_MS);
      await r.say(i === POINTS_AGENDA_EVERY - 1 ? 'Fine, the standard rate it is for pricing.' : `Remark ${i}.`);
    }
    expect(model.calls).toHaveLength(1 + POINTS_AGENDA_EVERY);

    const changes = r.of('screen.agenda').map((e) => [e.data.itemId, e.data.kind, e.data.change, e.data.lines]);
    expect(changes).toEqual([
      ['i1', 'agreed', 'added', [1]],
      ['i2', 'open', 'added', [2]],
      ['i2', 'agreed', 'moved', [2, 6]],
    ]);
    expect(r.step.items.map((item) => [item.id, item.kind])).toEqual([
      ['i1', 'agreed'],
      ['i2', 'agreed'],
    ]);
    expect(r.drops()).toEqual([['item', 'repeat']]);
    for (const event of r.of('screen.agenda')) {
      expect(event.audience).toBe('operator_only');
      expect(event.untrusted.text?.source).toBe('companion_note');
    }
    // The room keeps one item per id, of its latest kind.
    const kept = r.room.access('studio').meeting(SCREEN_MEETING);
    expect(kept?.items.map((item) => [item.id, item.kind])).toEqual([
      ['i1', 'agreed'],
      ['i2', 'agreed'],
    ]);

    // The run that moved it read the agenda and the list as records.
    const fifth = partsOf(model.calls[POINTS_AGENDA_EVERY]);
    expect(fifth).toContainEqual({ origin: 'memory', text: 'Agenda: Pricing' });
    expect(fifth).toContainEqual({ origin: 'memory', text: 'List item i2 (open): Pricing is still open' });
  });

  it('drops an item when the model gives its id with drop', async () => {
    const model = pointsModel((_req, call) =>
      call === 1
        ? answer({ items: [{ kind: 'open', text: 'Who signs the contract', lines: [1] }] })
        : answer({ items: [{ id: 'i1', kind: 'open', text: '', lines: [], drop: true }] }),
    );
    const r = pointsRig({ model });
    await r.say('Who signs the contract on your side?');
    for (let i = 0; i < POINTS_AGENDA_EVERY; i++) {
      r.timers.advance(POINTS_GAP_MS);
      await r.say(`Remark ${i}.`);
    }
    const dropped = r.of('screen.agenda').at(-1);
    expect(dropped?.data).toMatchObject({ itemId: 'i1', change: 'dropped' });
    expect(dropped?.untrusted).toEqual({});
    expect(r.step.items).toEqual([]);
  });
});
