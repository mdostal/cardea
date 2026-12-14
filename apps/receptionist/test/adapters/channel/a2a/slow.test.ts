// C4.68: a reply that takes longer than a request may wait. The peer is told the task is working and
// asks again; cancelling it ends the session.
import type { TurnDecision } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { message, rigs, textsOf } from './rig.js';

const { make, closeAll } = rigs();
afterEach(closeAll);

/** A model whose answers come when the test says so. */
function slowModel() {
  const waiting: ((value: TurnDecision) => void)[] = [];
  return {
    answer: () => new Promise<TurnDecision>((resolve) => waiting.push(resolve)),
    waiting,
    reply: (say: string) => waiting.shift()?.({ say, action: null }),
  };
}

describe('C4.68 slow replies', () => {
  it('slow replies become working tasks', async () => {
    const model = slowModel();
    const r = await make({ answer: model.answer });
    const peer = await r.peer();

    let settled = false;
    const asked = r.say(peer, 'Hello.').finally(() => {
      settled = true;
    });
    await r.until(() => model.waiting.length === 1);
    r.time.elapse(29_999);
    await r.until(() => model.waiting.length === 1);
    expect(settled).toBe(false);
    r.time.elapse(1);
    const working = await asked;
    expect(working.status.state).toBe('working');
    expect(textsOf(working)).toEqual([]);
    const get = async () => (await r.rpc('tasks/get', { id: working.id }, peer)).body.result;
    expect((await get()).status.state).toBe('working');

    r.time.elapse(10_000);
    model.reply('Thank you, noted.');
    await r.settle();
    const done = await get();
    expect(done.status.state).toBe('completed');
    expect(textsOf(done)).toEqual(['Thank you, noted.']);
    // What is finished cannot be cancelled.
    expect((await r.rpc('tasks/cancel', { id: working.id }, peer)).body.error.code).toBe(-32002);

    // A second message, cancelled while the model thinks.
    const next = r.say(peer, 'Never mind.', working.contextId);
    await r.until(() => model.waiting.length === 1);
    const [row] = await r.store.all<{ n: number }>('select count(*) as n from calls');
    expect(row?.n).toBe(0);
    const peerTask = (
      await r.rpc(
        'message/send',
        { message: message('And this.', { contextId: working.contextId }), configuration: { blocking: false } },
        peer,
      )
    ).body.result;
    const canceled = await r.rpc('tasks/cancel', { id: peerTask.id }, peer);
    expect(canceled.body.result.status.state).toBe('canceled');
    expect((await next).status.state).toBe('canceled');
    model.reply('Too late.');
    await r.settle();
    expect(await r.calls()).toHaveLength(1);
    expect(JSON.stringify((await r.rpc('tasks/get', { id: peerTask.id }, peer)).body)).not.toContain('Too late');

    // The context goes on as a new session, not the one that was ended.
    const again = r.say(peer, 'Hello again.', working.contextId);
    await r.until(() => model.waiting.length === 1);
    model.reply('Welcome back.');
    expect(textsOf(await again)).toEqual(['Welcome back.']);
    expect(r.ofType('session.started')).toHaveLength(2);
  });
});
