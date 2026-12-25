// @vitest-environment node
// Settings > Phone line speaks the route's language (PANT-3453): the page's own client walks the real phone route,
// with the fake phone company behind the real phone setup, through every step the page takes.
import { expect, it } from 'vitest';
import { GOOD, OFFERED, phoneServer, WRONG } from '../../../receptionist/test/control/ui/phone-support.ts';
import { initialised, SAME_ORIGIN, signIn } from '../../../receptionist/test/control/ui/support.ts';
import { OperationError } from '../../src/api/client';
import { createPersonClient } from '../../src/api/person';
import { createMemorySession } from '../../src/api/session';

it("walks the page's steps against the route: company, keys, numbers with prices, Buy, restart", async () => {
  const home = await initialised();
  const { app, company, restarts } = phoneServer(home);
  const { token } = await signIn(app, home);
  const person = createPersonClient({
    session: createMemorySession(token),
    fetch: async (url, init) => {
      const answer = await app.inject({
        method: 'POST',
        url: String(url),
        headers: { ...SAME_ORIGIN, ...(init?.headers as Record<string, string>) },
        payload: String(init?.body),
      });
      return new Response(answer.body, { status: answer.statusCode });
    },
  });

  const line = await person.phoneLine('studio');
  expect(line).toMatchObject({ inside: false, carrier: null, number: null, other_channel: null });
  const telnyx = line.carriers.find((one) => one.id === 'telnyx');
  expect(telnyx?.keys.map((key) => key.name)).toEqual(['API_KEY']);

  await expect(person.phoneCarrier('studio', 'telnyx', { API_KEY: WRONG })).rejects.toBeInstanceOf(OperationError);
  expect(await person.phoneCarrier('studio', 'telnyx', { API_KEY: GOOD })).toEqual({
    carrier: 'telnyx',
    stored: true,
    checked: true,
  });
  expect((await person.phoneLine('studio')).carrier).toBe('telnyx');

  const shown = await person.phoneNumbers('studio', 'US');
  const offer = shown.offers.find((one) => one.e164 === OFFERED);
  expect(offer?.monthly_price).toEqual({ amount: '1.00', currency: 'USD' });

  // The company moved the price after the page showed it: nothing is bought.
  company.state.price = '1.50';
  await expect(
    person.phoneBuy('studio', { number: OFFERED, country: 'US', price: offer?.monthly_price ?? null, owned: false }),
  ).rejects.toBeInstanceOf(OperationError);
  expect(company.bought).toEqual([]);

  const again = (await person.phoneNumbers('studio', 'US')).offers.find((one) => one.e164 === OFFERED);
  const bought = await person.phoneBuy('studio', {
    number: OFFERED,
    country: 'US',
    price: again?.monthly_price ?? null,
    owned: false,
  });
  expect(bought).toMatchObject({ number: OFFERED, how: 'bought', monthly_price: { amount: '1.50', currency: 'USD' } });
  expect(company.bought).toEqual([OFFERED]);
  expect((await person.phoneLine('studio')).number).toBe(OFFERED);

  expect(await person.restart()).toEqual({ restarted: true });
  expect(restarts).toHaveLength(1);
});
