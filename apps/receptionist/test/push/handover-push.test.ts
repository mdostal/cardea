// The handover push of a receptionist (s12-push): a live handover asks for a device only when one can
// be reached, `push.handover` on, VAPID keys stored and a subscribed session for the receptionist; the
// push is urgent and only `{kind, id}`.
import { afterEach, describe, expect, it } from 'vitest';
import { generateVapidKeys, type VapidKeys } from '../../src/adapters/push/webpush.js';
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

async function started(opts: { subscribed?: boolean; vapid?: VapidKeys | undefined } = {}) {
  const home = await initialised();
  const server = uiServer(home);
  const session = await signIn(server, home);
  const pushService = createFakePushService();
  if (opts.subscribed !== false) expect(setUiSessionPush(home, session.id, pushService.subscribe())).toBe(true);
  const vapid = 'vapid' in opts ? opts.vapid : generateVapidKeys();
  service = startPushService({
    home,
    bus: createEventBus({ clock: { now: () => Date.now() } }),
    vapid: async () => vapid,
    fetch: pushService.fetch,
    warn: () => {},
  });
  return { home, pushService, service };
}

describe('the handover push', () => {
  it('applies with a subscribed session, keys and the kind on, and sends an urgent {kind, id}', async () => {
    const { pushService, service } = await started();
    const push = service.handover('studio');
    expect(await push.applies()).toBe(true);

    push.notify('session-1');
    await service.notifier.settled();
    expect(pushService.sent).toHaveLength(1);
    const [sent] = pushService.sent;
    if (sent === undefined) throw new Error('no push');
    expect(pushService.decrypt(sent)).toEqual({ kind: 'handover', id: 'session-1' });
    expect(sent.headers.urgency).toBe('high');
  });

  it('does not apply without a subscription', async () => {
    expect(await (await started({ subscribed: false })).service.handover('studio').applies()).toBe(false);
  });

  it('does not apply without VAPID keys', async () => {
    expect(await (await started({ vapid: undefined })).service.handover('studio').applies()).toBe(false);
  });

  it('does not apply for a receptionist with push.handover off', async () => {
    const { home, service: on } = await started();
    const run = await cardea({ CARDEA_HOME: home }, 'settings', 'set', 'studio', 'push.handover', 'false');
    expect(run.exitCode, run.err).toBe(0);
    expect(await on.handover('studio').applies()).toBe(false);
    expect(await on.handover('annex').applies()).toBe(true);
  });
});
