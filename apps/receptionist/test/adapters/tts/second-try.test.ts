// PANT-3265: a voice service that is silent for long gets a second request, and the meeting hears one of them.
import { setTimeout as wait } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { withSecondTry } from '../../../src/adapters/tts/second-try.js';

interface Plan {
  after: number;
  says?: string[];
  fails?: string;
}

async function hear(plans: Plan[], signal = new AbortController().signal) {
  const stopped: number[] = [];
  let started = 0;
  const heard: string[] = [];
  const start = async function* (stop: AbortSignal) {
    const mine = started++;
    stop.addEventListener('abort', () => stopped.push(mine), { once: true });
    const plan = plans[mine] as Plan;
    await wait(plan.after, undefined, { signal: stop });
    if (plan.fails) throw new Error(plan.fails);
    for (const word of plan.says ?? []) yield word;
  };
  const error = await (async () => {
    for await (const word of withSecondTry(start, signal, 100)) heard.push(word);
  })().then(
    () => undefined,
    (thrown: Error) => thrown.message,
  );
  return { heard, started, stopped, error };
}

it('asks once when the voice answers in time', async () => {
  expect(await hear([{ after: 5, says: ['a', 'b'] }])).toMatchObject({ heard: ['a', 'b'], started: 1 });
});

it('asks again after a silence, and only one of the two is heard', async () => {
  const slow = await hear([
    { after: 5000, says: ['late'] },
    { after: 5, says: ['a', 'b'] },
  ]);
  expect(slow).toMatchObject({ heard: ['a', 'b'], started: 2, error: undefined });
  expect(slow.stopped[0]).toBe(0);
  expect(
    await hear([
      { after: 200, says: ['first', 'one'] },
      { after: 5000, says: ['late'] },
    ]),
  ).toMatchObject({ heard: ['first', 'one'], started: 2 });
});

it('hears the slow one when the second request is refused', async () => {
  expect(
    await hear([
      { after: 300, says: ['slow'] },
      { after: 5, fails: 'busy' },
    ]),
  ).toMatchObject({ heard: ['slow'] });
});

it('reports a refusal at once, and says when both failed', async () => {
  expect(await hear([{ after: 5, fails: 'refused' }])).toMatchObject({ started: 1, error: 'refused' });
  expect(
    await hear([
      { after: 200, fails: 'refused' },
      { after: 5, fails: 'busy' },
    ]),
  ).toMatchObject({ heard: [], error: 'refused' });
});

it('stops both requests when the reply is interrupted', async () => {
  const cut = new AbortController();
  setTimeout(() => cut.abort(), 150);
  const { heard, stopped, error } = await hear([{ after: 5000 }, { after: 5000 }], cut.signal);
  expect(heard).toEqual([]);
  expect(error).toBeDefined();
  expect(stopped.sort()).toEqual([0, 1]);
});
