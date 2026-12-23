// Push notifications in the running service (s12-push): the webpush adapter with the install's VAPID
// keys, the notifier following the bus, and the approvals hook. The composition root starts it; without
// VAPID keys there is nothing to sign with, so no push goes and nothing else changes.
import { createWebPushAdapter, type VapidKeys } from '../adapters/push/webpush.js';
import type { PushKind } from '../contracts/push.js';
import { setApprovalPendingHook } from '../control/approvals/store.js';
import { listReceptionists } from '../core/init.js';
import type { ConversationEventBus } from '../events/index.js';
import type { HomePath } from '../home/resolve.js';
import { pushKindOn } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import { readReceptionistFile } from '../store/receptionist-store.js';
import { parseSlug } from '../store/slug.js';
import { createPushNotifier, type PushNotifier, type PushNotifierDeps } from './notify.js';
import { vapidSubject } from './vapid.js';

export interface PushServiceOptions {
  home: HomePath;
  bus: Pick<ConversationEventBus, 'subscribeAll'>;
  vapid: VapidKeys;
  /** The install's public address; the VAPID subject when it is `https:`. */
  publicBaseUrl?: string;
  warn: PushNotifierDeps['warn'];
  /** Tests pass the fake push service's fetch. */
  fetch?: typeof fetch;
}

export interface PushService {
  readonly notifier: PushNotifier;
  close(): void;
}

/**
 * Whether `push.<kind>` is on for `slug` as stored now. An install-level item (no receptionist) goes
 * when any receptionist has the kind on, or when there is none.
 */
export async function storedKindOn(home: HomePath, slug: string | null, kind: PushKind): Promise<boolean> {
  const read = async (one: string) => {
    const parsed = parseSlug(one);
    if (!parsed.ok) return false;
    const { document } = await readReceptionistFile(home, parsed.slug, readSettings);
    return pushKindOn(document, kind);
  };
  if (slug !== null) return read(slug);
  const ready = (await listReceptionists(home)).filter((r) => r.state === 'ready');
  if (ready.length === 0) return true;
  for (const one of ready) if (await read(one.slug)) return true;
  return false;
}

export function startPushService(opts: PushServiceOptions): PushService {
  const notifier = createPushNotifier({
    home: opts.home,
    push: createWebPushAdapter({
      vapid: opts.vapid,
      subject: vapidSubject(opts.publicBaseUrl),
      ...(opts.fetch === undefined ? {} : { fetch: opts.fetch }),
    }),
    kindOn: (slug, kind) => storedKindOn(opts.home, slug, kind),
    warn: opts.warn,
  });
  const unfollow = notifier.follow(opts.bus);
  setApprovalPendingHook((approval) => {
    void notifier.notify('approval', approval.id, approval.receptionistSlug);
  });
  return {
    notifier,
    close() {
      setApprovalPendingHook(undefined);
      unfollow();
    },
  };
}
