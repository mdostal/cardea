// PANT-3689: Plivo refuses an address it cannot find yet, which is what a quick tunnel opened seconds ago is. The
// number is connected after a pause, any other refusal is final, and the operator reads Plivo's own reason.
import { afterEach, expect, it, vi } from 'vitest';
import { plivoNumbers } from '../../../src/adapters/numbers/plivo/adapter.js';

afterEach(() => vi.unstubAllGlobals());

const NUMBER = '14155550100';
const VOICE = 'https://fresh.example.test/hooks/route/voice';

/** Plivo with a number and no application; `refusals` answer the first tries to make one. */
function plivo(refusals: object[]) {
  const made: unknown[] = [];
  const linked: unknown[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body = init.body === undefined ? undefined : JSON.parse(String(init.body));
    if (url.endsWith('/Application/')) {
      made.push(body.answer_url);
      const refusal = refusals.shift();
      return refusal ? Response.json(refusal, { status: 400 }) : Response.json({ app_id: '123' }, { status: 201 });
    }
    if (body !== undefined) linked.push(body);
    return Response.json({ application: null });
  });
  const pauses: number[] = [];
  const numbers = plivoNumbers('MAEXAMPLE', 'sentinel-token', async (ms) => {
    pauses.push(ms);
  });
  return { numbers, made, linked, pauses };
}

const UNKNOWN = { error: { answer_url: ['Must be a valid url'] } };

it('sends a new address again until Plivo finds it', async () => {
  const { numbers, made, linked, pauses } = plivo([UNKNOWN, UNKNOWN]);
  await numbers.bind(NUMBER, { voiceUrl: VOICE });
  expect(made).toEqual([VOICE, VOICE, VOICE]);
  expect(pauses).toHaveLength(2);
  expect(linked).toEqual([{ app_id: '123' }]);
});

it('after the pauses says that it is tried again', async () => {
  const { numbers, made } = plivo([UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN]);
  await expect(numbers.bind(NUMBER, { voiceUrl: VOICE })).rejects.toThrow('tries again by itself');
  expect(made).toHaveLength(4);
});

it('any other refusal is final, in Plivo’s words and without a key', async () => {
  const { numbers, made } = plivo([{ error: 'no such <plan> for MAEXAMPLE sentinel-token' }]);
  await expect(numbers.bind(NUMBER, { voiceUrl: VOICE })).rejects.toThrow(
    /^Plivo returned HTTP 400: no such {2}plan {2}for … …$/,
  );
  expect(made).toHaveLength(1);
});
