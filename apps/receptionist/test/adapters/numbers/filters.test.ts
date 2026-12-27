// PANT-3544: every phone company declares how its search can be narrowed, each declared filter reaches the company
// under the name its API reference gives it, and any other narrowing is refused without a request.
import { Secret } from '@cardea/conversation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bandwidthNumbers } from '../../../src/adapters/numbers/bandwidth/adapter.js';
import { plivoNumbers } from '../../../src/adapters/numbers/plivo/adapter.js';
import { signalWireNumbers } from '../../../src/adapters/numbers/signalwire/adapter.js';
import { sinchNumbers } from '../../../src/adapters/numbers/sinch/adapter.js';
import { sipTrunkNumbers } from '../../../src/adapters/numbers/sip-trunk/descriptor.js';
import { telnyxNumbers } from '../../../src/adapters/numbers/telnyx/adapter.js';
import { createTwilioNumbers } from '../../../src/adapters/numbers/twilio/adapter.js';
import { createTwilioClient } from '../../../src/adapters/numbers/twilio/client.js';
import type { NumberQuery, NumbersAdapter } from '../../../src/contracts/numbers.js';
import { SINCH_KEYS } from '../../support/fake-sinch.js';
import { createFakeTwilioHttp, SENTINEL_SID, SENTINEL_TOKEN } from '../../support/fake-twilio-http.js';

afterEach(() => vi.unstubAllGlobals());

type Ask = 'areaCode' | 'town' | 'region' | 'digits' | 'tollFree';
/** What the company is sent for each ask; `null` when it has no such filter. */
type Sent = Record<Ask, Record<string, string> | null>;

const ASKS: Record<Ask, Partial<NumberQuery>> = {
  areaCode: { areaCode: '217' },
  town: { town: 'Springfield', region: 'IL' },
  region: { region: 'IL' },
  digits: { contains: '43556' },
  tollFree: { tollFree: true },
};
const NONE: Sent = { areaCode: null, town: null, region: null, digits: null, tollFree: null };
const IL = { InRegion: 'IL' };

const twilio = () => {
  const http = createFakeTwilioHttp();
  const client = createTwilioClient({
    accountSid: Secret.of(SENTINEL_SID),
    authToken: Secret.of(SENTINEL_TOKEN),
    httpClient: http,
  });
  const sent = () =>
    http.calls('available').map((one) => ({
      path: one.path,
      ...Object.fromEntries(Object.entries(one.params).map(([name, value]) => [name, String(value)])),
    }));
  return { numbers: createTwilioNumbers(client), sent };
};

/** The adapters that call `fetch`: every request is kept and answered with an empty list. */
const over = (make: () => NumbersAdapter, answer: () => Response) => () => {
  const asked: Record<string, string>[] = [];
  vi.stubGlobal('fetch', async (url: string | URL) => {
    const at = new URL(url);
    if (at.pathname.endsWith('/oauth2/token')) return Response.json({ access_token: 'example', expires_in: 3600 });
    asked.push({ path: at.pathname, ...Object.fromEntries(at.searchParams) });
    return answer();
  });
  return { numbers: make(), sent: () => asked };
};

const COMPANIES: [string, () => { numbers: NumbersAdapter; sent(): Record<string, string>[] }, us: Sent, de: Ask[]][] =
  [
    [
      'Plivo',
      over(
        () => plivoNumbers('MAEXAMPLE', 'token'),
        () => Response.json({ objects: [], meta: { next: null } }),
      ),
      {
        areaCode: { pattern: '217', type: 'local' },
        town: { city: 'SPRINGFIELD', type: 'local' },
        region: { pattern: '217', type: 'local' },
        digits: { pattern: '43556' },
        tollFree: { type: 'tollfree' },
      },
      ['areaCode', 'town', 'digits', 'tollFree'],
    ],
    [
      'Twilio',
      twilio,
      {
        areaCode: { AreaCode: '217' },
        town: { InLocality: 'Springfield', ...IL },
        region: IL,
        digits: { Contains: '43556' },
        tollFree: { path: `/2010-04-01/Accounts/${SENTINEL_SID}/AvailablePhoneNumbers/US/TollFree.json` },
      },
      ['town', 'digits', 'tollFree'],
    ],
    [
      'Telnyx',
      over(
        () => telnyxNumbers('KEYEXAMPLE'),
        () => Response.json({ data: [] }),
      ),
      {
        areaCode: { 'filter[national_destination_code]': '217' },
        town: { 'filter[locality]': 'Springfield', 'filter[administrative_area]': 'IL' },
        region: { 'filter[administrative_area]': 'IL' },
        digits: { 'filter[phone_number][contains]': '43556' },
        tollFree: { 'filter[phone_number_type]': 'toll_free' },
      },
      ['areaCode', 'town', 'digits', 'tollFree'],
    ],
    [
      'Bandwidth',
      over(
        () =>
          bandwidthNumbers({
            accountId: '1',
            clientId: 'client',
            clientSecret: 'secret',
            subAccountId: '2',
            locationId: '3',
          }),
        () => new Response('<SearchResult/>'),
      ),
      {
        areaCode: { areaCode: '217', LCA: 'false' },
        town: { city: 'Springfield', state: 'IL' },
        region: { state: 'IL' },
        digits: { localVanity: '43556' },
        tollFree: { tollFreeWildCardPattern: '8**' },
      },
      [],
    ],
    [
      'Sinch',
      over(
        () => sinchNumbers(SINCH_KEYS, ((url: string, init: RequestInit) => fetch(url, init)) as typeof fetch),
        () => Response.json({}),
      ),
      {
        ...NONE,
        areaCode: { 'numberPattern.pattern': '+1217', 'numberPattern.searchPattern': 'START' },
        digits: { 'numberPattern.pattern': '43556', 'numberPattern.searchPattern': 'CONTAINS' },
      },
      ['areaCode', 'digits'],
    ],
    [
      'SignalWire',
      over(
        () => signalWireNumbers('example', 'project', 'token'),
        () => Response.json({ available_phone_numbers: [] }),
      ),
      {
        areaCode: { AreaCode: '217' },
        town: { InLocality: 'Springfield', ...IL },
        region: IL,
        digits: { Contains: '43556' },
        tollFree: { path: '/api/laml/2010-04-01/Accounts/project/AvailablePhoneNumbers/US/TollFree' },
      },
      ['digits', 'tollFree'],
    ],
    [
      'a SIP trunk',
      over(
        () => sipTrunkNumbers(),
        () => new Response(),
      ),
      NONE,
      [],
    ],
  ];

const declared = (numbers: NumbersAdapter, country: string) => {
  const can = numbers.filters(country);
  return (Object.keys(ASKS) as Ask[]).filter((ask) => can[ask]);
};

describe.each(COMPANIES)('the filters of %s', (name, make, us, de) => {
  it('are declared for each country', () => {
    const { numbers } = make();
    expect(declared(numbers, 'US')).toEqual((Object.keys(us) as Ask[]).filter((ask) => us[ask] !== null));
    expect(declared(numbers, 'DE')).toEqual(de);
  });

  it.each(Object.keys(ASKS) as Ask[])('%s goes out under its documented name, or is refused', async (ask) => {
    const { numbers, sent } = make();
    const wanted = us[ask];
    const search = numbers.search({ country: 'US', limit: 5, ...ASKS[ask] });
    if (wanted === null) {
      await expect(search).rejects.toMatchObject({ name: 'NumbersError' });
      expect(sent()).toEqual([]);
      return;
    }
    await search;
    expect(sent()[0]).toMatchObject(wanted);
  });

  it.runIf(name === 'Bandwidth' || name === 'SignalWire')('asks for the state of a town', async () => {
    const { numbers, sent } = make();
    await expect(numbers.search({ country: 'US', town: 'Springfield', limit: 5 })).rejects.toThrow(/state/);
    expect(sent()).toEqual([]);
  });
});
