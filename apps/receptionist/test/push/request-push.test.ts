// PANT-3416: a held booking reaches devices that have it on as a `request` push, only `{kind, id}`;
// switching `push.request` off for a receptionist stops it there.
import { afterEach, describe, expect, it } from 'vitest';
import { generateVapidKeys } from '../../src/adapters/push/webpush.js';
import { createEventBus } from '../../src/events/bus.js';
import { setUiSessionPush } from '../../src/home/token.js';
import { type PushService, startPushService } from '../../src/push/service.js';
import { cardea } from '../cli/helpers.js';
import { initialised, signIn, uiServer } from '../control/ui/support.js';
import { createFakePushService } from '../support/fake-push.js';

let service: PushService | undefined;
afterEach(() => {
  service?.close();
  service = undefined;
});

describe('the held-request push', () => {
  it('sends {kind: request, id} while push.request is on, and nothing once it is off', async () => {
    const home = await initialised();
    const server = uiServer(home);
    const session = await signIn(server, home);
    const pushService = createFakePushService();
    expect(setUiSessionPush(home, session.id, pushService.subscribe())).toBe(true);
    const vapid = generateVapidKeys();
    service = startPushService({
      home,
      bus: createEventBus({ clock: { now: () => Date.now() } }),
      vapid: async () => vapid,
      fetch: pushService.fetch,
      warn: () => {},
    });

    await service.notifier.notify('request', 'bk-1', 'studio');
    await service.notifier.settled();
    expect(pushService.sent).toHaveLength(1);
    const [sent] = pushService.sent;
    if (sent === undefined) throw new Error('no push');
    expect(pushService.decrypt(sent)).toEqual({ kind: 'request', id: 'bk-1' });

    const off = await cardea({ CARDEA_HOME: home }, 'settings', 'set', 'studio', 'push.request', 'false');
    expect(off.exitCode, off.err).toBe(0);
    await service.notifier.notify('request', 'bk-2', 'studio');
    await service.notifier.settled();
    expect(pushService.sent).toHaveLength(1);
  });
});
