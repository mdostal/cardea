// PANT-3641: the registered-name lookup reaches the phone company under the name its API reference gives it:
// Plivo's Update an Account Phone Number takes `cnam_lookup`, Twilio's IncomingPhoneNumber `VoiceCallerIdLookup`.
// A company with no such switch offers none, so Cardea refuses to turn it on there. Fictional numbers only.
import { Secret } from '@cardea/conversation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { plivoNumbers } from '../../../src/adapters/numbers/plivo/adapter.js';
import { signalWireNumbers } from '../../../src/adapters/numbers/signalwire/adapter.js';
import { telnyxNumbers } from '../../../src/adapters/numbers/telnyx/adapter.js';
import { createTwilioNumbers } from '../../../src/adapters/numbers/twilio/adapter.js';
import { createTwilioClient } from '../../../src/adapters/numbers/twilio/client.js';
import { createFakeTwilioHttp, SENTINEL_SID, SENTINEL_TOKEN } from '../../support/fake-twilio-http.js';

afterEach(() => vi.unstubAllGlobals());

describe('name lookup at the phone company (PANT-3641)', () => {
  it('Plivo is sent cnam_lookup enabled or disabled on the number', async () => {
    const sent: Array<{ method: string; path: string; body: unknown }> = [];
    vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit) => {
      sent.push({
        method: String(init.method),
        path: new URL(url).pathname,
        body: JSON.parse(String(init.body ?? 'null')),
      });
      return Response.json({ message: 'changed' }, { status: 202 });
    });
    const numbers = plivoNumbers('MAEXAMPLE', 'token');
    await numbers.nameLookup?.('14155550103', true);
    await numbers.nameLookup?.('14155550103', false);
    expect(sent).toEqual([
      { method: 'POST', path: '/v1/Account/MAEXAMPLE/Number/14155550103/', body: { cnam_lookup: 'enabled' } },
      { method: 'POST', path: '/v1/Account/MAEXAMPLE/Number/14155550103/', body: { cnam_lookup: 'disabled' } },
    ]);
    await expect(numbers.nameLookup?.('../Account', true)).rejects.toMatchObject({ kind: 'invalid' });
    expect(sent).toHaveLength(2);
  });

  it('Twilio is sent VoiceCallerIdLookup on the incoming number', async () => {
    const sid = `PN${'9'.repeat(32)}`;
    const http = createFakeTwilioHttp({ owned: [{ sid, phoneNumber: '+14155550103' }] });
    const client = createTwilioClient({
      accountSid: Secret.of(SENTINEL_SID),
      authToken: Secret.of(SENTINEL_TOKEN),
      httpClient: http,
    });
    const numbers = createTwilioNumbers(client);
    await numbers.nameLookup?.(sid, true);
    await numbers.nameLookup?.(sid, false);
    expect(http.calls('incoming.update').map((one) => [one.path.endsWith(`/${sid}.json`), one.data])).toEqual([
      [true, { VoiceCallerIdLookup: 'true' }],
      [true, { VoiceCallerIdLookup: 'false' }],
    ]);
  });

  it('a company without a lookup switch offers none', () => {
    expect(signalWireNumbers('example', 'project', 'token').nameLookup).toBeUndefined();
    expect('nameLookup' in telnyxNumbers('KEYEXAMPLE')).toBe(false);
  });
});
