// S12.06 (s12-push): each push kind is a receptionist setting, on by default. A kind switched off
// sends no push for that receptionist; the other kinds and the other receptionist still push. An
// approval that names no receptionist goes while any receptionist has `push.approval` on.
import { afterEach, describe, expect, it } from 'vitest';
import { generateVapidKeys } from '../../src/adapters/push/webpush.js';
import { PUSH_KINDS } from '../../src/contracts/push.js';
import { createEventBus } from '../../src/events/bus.js';
import type { HomePath } from '../../src/home/resolve.js';
import { setUiSessionPush } from '../../src/home/token.js';
import { type PushService, startPushService } from '../../src/push/service.js';
import { cardea } from '../cli/helpers.js';
import { initialised, operatorTokenOf, signIn, uiServer } from '../control/ui/support.js';
import { createFakePushService } from '../support/fake-push.js';

let service: PushService | undefined;
afterEach(() => {
  service?.close();
  service = undefined;
});

async function set(home: HomePath, slug: string, key: string, value: string): Promise<void> {
  const run = await cardea({ CARDEA_HOME: home }, 'settings', 'set', slug, key, value);
  expect(run.exitCode, run.err).toBe(0);
}

async function subscribed() {
  const home = await initialised();
  const server = uiServer(home);
  const session = await signIn(server, home);
  const pushService = createFakePushService();
  const vapid = generateVapidKeys();
  expect(setUiSessionPush(home, session.id, pushService.subscribe())).toBe(true);
  service = startPushService({
    home,
    bus: createEventBus({ clock: { now: () => Date.now() } }),
    vapid: async () => vapid,
    fetch: pushService.fetch,
    warn: () => {},
  });
  return { home, server, pushService, service };
}

describe('S12.06 a push kind switched off sends no push', () => {
  it('leaves out each kind that is off, for that receptionist only', async () => {
    const { home, pushService, service } = await subscribed();
    for (const kind of PUSH_KINDS) {
      await set(home, 'studio', `push.${kind}`, 'false');
      await service.notifier.notify(kind, `${kind}-studio`, 'studio');
      await service.notifier.notify(kind, `${kind}-annex`, 'annex');
      await service.notifier.settled();
      const bodies = pushService.sent.map((push) => pushService.decrypt(push));
      expect(bodies).not.toContainEqual({ kind, id: `${kind}-studio` });
      expect(bodies).toContainEqual({ kind, id: `${kind}-annex` });
    }
    expect(pushService.sent).toHaveLength(PUSH_KINDS.length);

    await set(home, 'studio', 'push.message', 'true');
    await service.notifier.notify('message', 'message-again', 'studio');
    await service.notifier.settled();
    expect(pushService.sent).toHaveLength(PUSH_KINDS.length + 1);
  });

  it('sends no install-level approval push once every receptionist has approvals off', async () => {
    const { home, server, pushService, service } = await subscribed();
    await set(home, 'studio', 'push.approval', 'false');
    await set(home, 'annex', 'push.approval', 'false');
    const asked = await server.inject({
      method: 'POST',
      url: '/api/v1/operations/settings.install.set',
      headers: { authorization: `Bearer ${operatorTokenOf(home)}`, 'content-type': 'application/json' },
      payload: JSON.stringify({ key: 'public_base_url', value: 'https://reception.example.test' }),
    });
    expect(asked.statusCode, asked.body).toBe(202);
    await service.notifier.settled();
    expect(pushService.sent).toHaveLength(0);
  });
});
