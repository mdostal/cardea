// PANT-4151: ending a call at Plivo. Its documentation says that a request without a call id ends every call of the
// account, so nothing but a whole id ever reaches an address. Nothing here reaches the network.
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { plivoNumbers } from '../../../src/adapters/numbers/plivo/adapter.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

function account(answer: () => Response = () => new Response(null, { status: 204 })) {
  const sent: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push(`${init.method} ${new URL(url).pathname}${init.body === undefined ? '' : ` ${init.body}`}`);
    return answer();
  });
  return { sent, numbers: plivoNumbers('MAACCOUNT', 'token') };
}

describe('ending a call at Plivo', () => {
  it('takes back a request, ends one call and moves one, each by its id', async () => {
    const { sent, numbers } = account();
    const id = randomUUID();
    await numbers.cancel(id);
    await numbers.hangUp(id);
    await numbers.moveTo(id, 'https://cardea.example/result');
    expect(sent).toEqual([
      `DELETE /v1/Account/MAACCOUNT/Request/${id}/`,
      `DELETE /v1/Account/MAACCOUNT/Call/${id}/`,
      `POST /v1/Account/MAACCOUNT/Call/${id}/ {"legs":"aleg","aleg_url":"https://cardea.example/result","aleg_method":"POST"}`,
    ]);
  });

  it.each(['', ' ', '/', '..', 'undefined', '123', `${randomUUID()}/..`, `${randomUUID()}?x=1`])(
    'sends nothing for %j',
    async (id) => {
      const { sent, numbers } = account();
      for (const end of [numbers.cancel(id), numbers.hangUp(id), numbers.moveTo(id, 'https://cardea.example/result')])
        await expect(end).rejects.toMatchObject({ kind: 'invalid' });
      expect(sent).toEqual([]);
    },
  );

  it('a line with as many calls as it may have is told from wrong keys, which answer 403 as well', async () => {
    const answers = [{ error: 'Concurrency Limit Breached' }, { error: 'not allowed' }];
    const { numbers } = account(() => Response.json(answers.shift(), { status: 403 }));
    const dial = () => numbers.dial('13035550103', '13035550142', 'https://cardea.example/ring');
    await expect(dial()).rejects.toMatchObject({ kind: 'quota' });
    await expect(dial()).rejects.toMatchObject({ kind: 'auth' });
  });
});
