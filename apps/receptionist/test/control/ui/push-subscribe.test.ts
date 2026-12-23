// s12-push: a browser subscribes its own session to web push. `ui.push.key` hands it the install's
// public VAPID key (making the pair once for an install set up before push), `ui.push.subscribe`
// stores the subscription and `ui.push.unsubscribe` deletes it. A browser cannot touch another
// session's push, and an endpoint that is not a public https push service is refused.
import { describe, expect, it } from 'vitest';
import { createLocalSecretBackend } from '../../../src/adapters/secrets-local.js';
import { uiPushSubscriptions } from '../../../src/home/token.js';
import { readVapidKeys } from '../../../src/push/vapid.js';
import { createFakePushService } from '../../support/fake-push.js';
import { initialised, operatorTokenOf, signIn, uiServer } from './support.js';

const call = (token: string, name: string, input: unknown = {}) => ({
  method: 'POST' as const,
  url: `/api/v1/operations/${name}`,
  headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  payload: JSON.stringify(input),
});

describe('s12-push browser subscription', () => {
  it('gives the key, subscribes and unsubscribes the calling session only', async () => {
    const home = await initialised();
    const server = uiServer(home);
    const phone = await signIn(server, home);
    const laptop = await signIn(server, home);

    const key = await server.inject(call(phone.token, 'ui.push.key'));
    expect(key.statusCode, key.body).toBe(200);
    const publicKey = (key.json() as { data: { public_key: string } }).data.public_key;
    expect((await readVapidKeys(createLocalSecretBackend({ home, env: {} })))?.publicKey).toBe(publicKey);
    // The pair is kept: asking again gives the same key.
    expect((await server.inject(call(laptop.token, 'ui.push.key'))).json()).toMatchObject({
      data: { public_key: publicKey },
    });
    expect(key.body).not.toContain('private');

    const subscription = createFakePushService().subscribe();
    const done = await server.inject(call(phone.token, 'ui.push.subscribe', subscription));
    expect(done.statusCode, done.body).toBe(200);
    expect(uiPushSubscriptions(home)).toEqual([{ id: phone.id, receptionists: expect.any(Array), subscription }]);

    // Another browser cannot reach the phone's push.
    const other = await server.inject(call(laptop.token, 'ui.push.unsubscribe', { session: phone.id }));
    expect(other.statusCode).toBe(400);
    expect(uiPushSubscriptions(home)).toHaveLength(1);

    const off = await server.inject(call(phone.token, 'ui.push.unsubscribe'));
    expect(off.statusCode, off.body).toBe(200);
    expect(uiPushSubscriptions(home)).toEqual([]);

    // The operator names the session.
    expect(
      (await server.inject(call(operatorTokenOf(home), 'ui.push.subscribe', { session: laptop.id, ...subscription })))
        .statusCode,
    ).toBe(200);
    expect(uiPushSubscriptions(home).map((s) => s.id)).toEqual([laptop.id]);
    expect((await server.inject(call(operatorTokenOf(home), 'ui.push.unsubscribe'))).statusCode).toBe(400);
  });

  it('refuses an endpoint that is not a public https push service, and malformed keys', async () => {
    const home = await initialised();
    const server = uiServer(home);
    const phone = await signIn(server, home);
    const { keys } = createFakePushService().subscribe();
    for (const endpoint of [
      'http://push.example.test/send/1',
      'https://localhost/send/1',
      'https://127.0.0.1/send/1',
      'https://[::1]/send/1',
      'https://user:pass@push.example.test/send/1',
      'https://intranet/send/1',
    ]) {
      const refused = await server.inject(call(phone.token, 'ui.push.subscribe', { endpoint, keys }));
      expect(refused.statusCode, endpoint).toBe(400);
    }
    const shortKey = await server.inject(
      call(phone.token, 'ui.push.subscribe', {
        endpoint: 'https://push.example.test/send/1',
        keys: { ...keys, p256dh: 'BPublicKeySample' },
      }),
    );
    expect(shortKey.statusCode).toBe(400);
    expect(uiPushSubscriptions(home)).toEqual([]);
  });
});
