// C4.66: what one peer made does not exist for another. The answers are compared whole with those for
// ids nobody made, so a peer cannot even learn that an id is somebody's.
import { afterEach, describe, expect, it } from 'vitest';
import { rigs, textsOf } from './rig.js';

const { make, closeAll } = rigs();
afterEach(closeAll);

const MARK = 'the blue folder is in the second drawer';
const NOBODYS = '00000000-0000-4000-8000-000000000000';

describe('C4.66 peers are separate', () => {
  it('a peer sees only its own tasks', async () => {
    const r = await make({
      answer: (req) => ({
        say: JSON.stringify(req).includes(MARK) ? `Noted: ${MARK}.` : 'Thank you, noted.',
        action: null,
      }),
    });
    const a = await r.peer('First agent');
    const b = await r.peer('Second agent');
    const task = await r.say(a, `Please pass on that ${MARK}.`);
    expect(textsOf(task).join()).toContain(MARK);

    const seenByB: string[] = [];
    for (const [v03, v1] of [
      ['tasks/get', 'GetTask'],
      ['tasks/cancel', 'CancelTask'],
    ] as const) {
      for (const [method, version] of [
        [v03, undefined],
        [v1, '1.0'],
      ] as const) {
        const foreign = await r.rpc(method, { id: task.id }, b, version);
        const unknown = await r.rpc(method, { id: NOBODYS }, b, version);
        expect(foreign.raw.replaceAll(task.id, 'ID')).toBe(unknown.raw.replaceAll(NOBODYS, 'ID'));
        expect(foreign.body.error.code).toBe(-32001);
        seenByB.push(foreign.raw);
      }
    }

    const own = await r.say(b, 'What did we say before?', task.contextId);
    expect(own.contextId).not.toBe(task.contextId);
    seenByB.push(JSON.stringify(own));
    expect(r.ofType('session.started')).toHaveLength(2);
    expect(JSON.stringify(r.model.requests.at(-1))).not.toContain(MARK);
    expect(seenByB.join()).not.toContain(MARK);
    expect(seenByB.join()).not.toContain(a.id);

    // A's conversation is as it was.
    expect((await r.rpc('tasks/get', { id: task.id }, a)).body.result).toEqual(task);
    const next = await r.say(a, 'One more thing.', task.contextId);
    expect(next.contextId).toBe(task.contextId);
    expect(r.ofType('session.started')).toHaveLength(2);
  });
});
