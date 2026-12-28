// PANT-3544: choosing a phone number in the browser with Plivo, from the company's own area to two purchases, and
// the same search on the command line, the API and MCP, which can look and cannot buy.
import { afterEach, expect, it, vi } from 'vitest';
import { createMcpServer } from '../../../src/control/mcp/server.js';
import { minutePriceOf, PHONE_ROUTE } from '../../../src/control/ui/phone-route.js';
import { operations } from '../../../src/operations/index.js';
import { plivoShop, type ShopNumber, shelf } from '../../support/fake-plivo-shop.js';
import { type FakeInstall, fakeInstall } from '../../support/fake-providers.js';
import { operatorTokenOf } from './support.js';

const KEYS = { AUTH_ID: 'MAEXAMPLEEXAMPLEEXAM', AUTH_TOKEN: 'example-token', DEEPGRAM_API_KEY: 'example-speech-key' };

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
  vi.unstubAllGlobals();
});

/** Example Studio in Springfield, with Plivo connected and a signed-in browser. */
async function connected(stock: ShopNumber[]) {
  const shop = plivoShop(stock);
  const fake = fakeInstall({ keyCheckFetch: async () => Response.json({}) });
  install = fake;
  const must = async (...argv: string[]) => {
    const run = await fake.run(argv, { isTerminal: true, confirm: async () => true });
    expect(run.exitCode, run.err).toBe(0);
    return run.out;
  };
  const about = ['--blurb', 'Design consulting.', '--no-record-audio', '--yes'];
  await must('init', '--receptionist', 'studio', '--brand', 'Example Studio', ...about);
  const fact = ['--kind', 'info', '--title', 'Visit us', '--body', '12 Example Street, Springfield, IL 62701'];
  await must('knowledge', 'add', 'studio', ...fact, '--public');
  await must('start');
  const url = fake.started.at(-1)?.operatorUrl as string;
  const headers = { origin: url, 'content-type': 'application/json' };
  const code = /\b([A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4})\b/.exec(await must('ui', 'pair'))?.[1];
  const signed = await fetch(`${url}/api/v1/ui/session`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ code, device: 'Test browser' }),
  });
  const { token } = (await signed.json()) as { token: string };
  const post = async (ask: object) => {
    const answer = await fetch(`${url}${PHONE_ROUTE}`, {
      method: 'POST',
      headers: { ...headers, authorization: `Bearer ${token}` },
      body: JSON.stringify({ receptionist: 'studio', ...ask }),
    });
    // biome-ignore lint/suspicious/noExplicitAny: the test reads the answer as the page does
    return { status: answer.status, json: (await answer.json()) as any };
  };
  const connect = await post({ company: 'plivo', keys: KEYS });
  expect(connect.json).toMatchObject({ connected: true, company: 'Plivo' });
  return { shop, fake, must, post, url };
}

const numbersOf = (answer: { json: { offers: { number: string }[] } }) => answer.json.offers.map((one) => one.number);

it('starts near the company, narrows down, shows more, and buys two numbers one after the other', async () => {
  const { shop, post } = await connected([
    ...shelf('212', 'NEW YORK', 2),
    ...shelf('217', 'SPRINGFIELD', 25),
    ...shelf('309', 'PEORIA', 2),
    { number: '13095543556', city: 'PEORIA' },
  ]);
  const first = await post({ look: {} });
  expect(first.status).toBe(200);
  expect(first.json).toMatchObject({
    asked: { country: 'US', town: 'Springfield', region: 'IL', toll_free: false },
    near: { from: 'address', town: 'Springfield' },
    filters: { area_code: true, town: true, region: true, contains: true, toll_free: true },
  });
  expect(first.json.offers).toHaveLength(20);
  expect(first.json.offers[0]).toMatchObject({
    number: '+12175550100',
    written: '(217) 555-0100',
    price: { amount: '0.50000', currency: 'USD' },
    calls: true,
    texts: true,
  });
  const next = await post({ look: { country: 'US', town: 'Springfield', region: 'IL', more: first.json.more } });
  expect(numbersOf(next)).toHaveLength(5);
  expect(next.json.more).toBeNull();
  const word = await post({ look: { country: 'US', area_code: '309', contains: 'HELLO' } });
  expect(numbersOf(word)).toEqual(['+13095543556']);

  // Numbers of an earlier list stay on offer; each purchase is an ask of its own.
  expect(shop.bought).toEqual([]);
  expect((await post({ buy: '+12175550100' })).json).toMatchObject({ number: '+12175550100' });
  expect(shop.bought).toEqual(['12175550100']);
  expect((await post({ buy: '+13095543556' })).json).toMatchObject({ number: '+13095543556' });
  expect(shop.bought).toEqual(['12175550100', '13095543556']);
}, 60_000);

it('offers places nearby when there is none, and says when a number is gone without buying another', async () => {
  const { shop, post } = await connected([...shelf('309', 'PEORIA', 3), ...shelf('907', 'JUNEAU', 1)]);
  const none = await post({ look: {} });
  expect(none.json).toMatchObject({ offers: [], more: null });
  expect(none.json.nearby).toEqual([{ area_code: '309', town: 'Peoria', region: 'IL' }]);

  expect(numbersOf(await post({ look: { country: 'US', area_code: '309' } }))).toHaveLength(3);
  shop.take('+13095550101');
  const gone = await post({ buy: '+13095550101' });
  expect(gone.status).toBe(410);
  expect(gone.json.error).toMatchObject({ code: 'gone' });
  expect(shop.bought).toEqual([]);
  expect((await post({})).json.number).toBeNull();
  expect(numbersOf(await post({ look: { country: 'US', area_code: '309' } }))).toEqual([
    '+13095550100',
    '+13095550102',
  ]);
}, 60_000);

it('looks the same way from the command line and the API, where nothing can be bought', async () => {
  const { shop, fake, must, url } = await connected([...shelf('217', 'SPRINGFIELD', 21), ...shelf('309', 'PEORIA', 1)]);
  const out = await must('numbers', 'search', 'studio');
  expect(out).toContain('(217) 555-0100');
  expect(out).toContain('Springfield');
  expect(await must('numbers', 'search', 'studio', '--area-code', '618')).toContain('Peoria');

  const answer = await fetch(`${url}/api/v1/operations/numbers.search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${operatorTokenOf(fake.home)}` },
    body: JSON.stringify({ slug: 'studio', town: 'Springfield', region: 'Illinois' }),
  });
  const text = await answer.text();
  expect(answer.status, text).toBe(200);
  const body = JSON.parse(text);
  expect(body.data.offers).toHaveLength(20);
  // The town came from the phone company, so it travels in the marked part.
  expect(JSON.stringify(body.data)).not.toContain('SPRINGFIELD');
  expect(body.untrusted['offers[0].locality']).toMatchObject({ text: 'Springfield' });
  // A read-only assistant may look too, and has no way to buy.
  const mcp = createMcpServer(operations, { home: fake.home, services: fake.services }, { scope: 'read' });
  try {
    const found = await mcp.callTool('numbers.search', { slug: 'studio', contains: '555-0105', country: 'US' });
    expect(found.isError, JSON.stringify(found)).toBeFalsy();
    expect(JSON.stringify(found)).toContain('+12175550105');
    expect((await mcp.callTool('numbers.buy', { slug: 'studio', number: '+12175550100' })).isError).toBe(true);
  } finally {
    await mcp.close();
  }
  expect(shop.bought).toEqual([]);
}, 60_000);

// PANT-3715, persona finding f14: the look answer carries what a minute of calls costs, so the page can say it
// beside every number before anything is bought.
it('says what a minute costs with the phone company and the speech service, and buys nothing to say it', async () => {
  const { shop, post } = await connected(shelf('217', 'SPRINGFIELD', 2));
  const look = await post({ look: {} });
  expect(look.status).toBe(200);
  expect(look.json.minute).toEqual({
    calls: '0.0055',
    company: 'Plivo',
    speech_included: false,
    speech: { amount: '0.0156', by: 'Deepgram' },
    as_of: 'December 2026',
  });
  expect(shop.bought).toEqual([]);
});

it('prices a minute for each phone company it knows, and nothing for one it does not', () => {
  expect(minutePriceOf('numbers.twilio', null)).toMatchObject({ calls: '0.0785', speech_included: true, speech: null });
  expect(minutePriceOf('numbers.plivo', 'stt.other')).toMatchObject({ calls: '0.0055', speech: null });
  expect(minutePriceOf('numbers.unknown', null)).toBeNull();
  expect(minutePriceOf(null, null)).toBeNull();
});
