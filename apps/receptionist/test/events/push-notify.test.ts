// S12.05 (s12-push): a browser session that subscribed, and the fake push service. When an approval
// becomes pending, exactly one push goes to it, and its body, decrypted as the browser decrypts it,
// holds the keys `kind` and `id` and nothing else (D77, D92). The same request again sends nothing.
import { afterEach, describe, expect, it } from 'vitest';
import { generateVapidKeys } from '../../src/adapters/push/webpush.js';
import { createEventBus } from '../../src/events/bus.js';
import { setUiSessionPush } from '../../src/home/token.js';
import { type PushService, startPushService } from '../../src/push/service.js';
import { initialised, operatorTokenOf, signIn, uiServer } from '../control/ui/support.js';
import { createFakePushService } from '../support/fake-push.js';

let service: PushService | undefined;
afterEach(() => {
  service?.close();
  service = undefined;
});

describe('S12.05 a pending approval is pushed to a subscribed browser', () => {
  it('sends exactly one push whose body is only {kind, id}', async () => {
    const home = await initialised();
    const server = uiServer(home);
    const phone = await signIn(server, home);
    const pushService = createFakePushService();
    expect(setUiSessionPush(home, phone.id, pushService.subscribe())).toBe(true);
    const vapid = generateVapidKeys();
    service = startPushService({
      home,
      bus: createEventBus({ clock: { now: () => Date.now() } }),
      vapid: async () => vapid,
      fetch: pushService.fetch,
      warn: () => {},
    });

    const ask = () =>
      server.inject({
        method: 'POST',
        url: '/api/v1/operations/settings.install.set',
        headers: { authorization: `Bearer ${operatorTokenOf(home)}`, 'content-type': 'application/json' },
        payload: JSON.stringify({ key: 'public_base_url', value: 'https://reception.example.test' }),
      });
    const asked = await ask();
    expect(asked.statusCode, asked.body).toBe(202);
    const approvalId = (asked.json() as { data: { pending_approval: { id: string } } }).data.pending_approval.id;
    await service.notifier.settled();

    expect(pushService.sent).toHaveLength(1);
    const [push] = pushService.sent;
    if (push === undefined) throw new Error('no push');
    const body = pushService.decrypt(push) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['id', 'kind']);
    expect(body).toEqual({ kind: 'approval', id: approvalId });
    expect(pushService.signedBy(push, vapid.publicKey)).toBe(true);
    // Only ciphertext crosses the push service: the id is not in the request.
    expect(push.body.toString('latin1')).not.toContain(approvalId);

    // Asking again finds the same pending approval: no second push.
    expect((await ask()).statusCode).toBe(202);
    await service.notifier.settled();
    expect(pushService.sent).toHaveLength(1);
  });
});
