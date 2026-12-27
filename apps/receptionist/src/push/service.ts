// Push notifications in the running service (s12-push): the webpush adapter with the install's VAPID
// keys, the notifier following the bus, and the approvals hook. The composition root starts it. The keys
// are read for each push, so a pair `ui.push.key` makes later counts without a restart;
// without one there is nothing to sign with, so no push goes and nothing else changes.
import { createWebPushAdapter, type VapidKeys } from '../adapters/push/webpush.js';
import type { PushKind, PushPort } from '../contracts/push.js';
import { setApprovalPendingHook } from '../control/approvals/store.js';
import { listReceptionists } from '../core/init.js';
import type { ConversationEventBus } from '../events/index.js';
import type { HomePath } from '../home/resolve.js';
import { uiPushSubscriptions } from '../home/token.js';
import { pushKindOn } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import { readReceptionistFile } from '../store/receptionist-store.js';
import { parseSlug } from '../store/slug.js';
import { storedDeliversNow } from './delivery.js';
import { createPushNotifier, type PushNotifier, type PushNotifierDeps } from './notify.js';
import { vapidSubject } from './vapid.js';

export interface PushServiceOptions {
  home: HomePath;
  bus: Pick<ConversationEventBus, 'subscribeAll'>;
  /** The install's VAPID keys as stored now; undefined when there are none yet. */
  vapid(): Promise<VapidKeys | undefined>;
  /** The install's public address as stored now; the VAPID subject when it is `https:`. */
  publicBaseUrl?(): Promise<string | undefined>;
  warn: PushNotifierDeps['warn'];
  /** Tests pass the fake push service's fetch. */
  fetch?: typeof fetch;
}

/** The handover push of one receptionist, as a live handover asks for it (live-handover.ts). */
export interface HandoverPush {
  /** `push.handover` on, VAPID keys stored and a subscribed session that reaches the receptionist, as now. */
  applies(): Promise<boolean>;
  /** Sends the urgent `{kind: 'handover', id: <session>}` push; the session's `message` push is left out. */
  notify(sessionId: string): void;
}

export interface PushService {
  readonly notifier: PushNotifier;
  handover(slug: string): HandoverPush;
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
  const push: PushPort = {
    async send(target, payload, sendOpts) {
      const vapid = await opts.vapid().catch(() => undefined);
      if (vapid === undefined) return 'failed';
      const base = await opts.publicBaseUrl?.().catch(() => undefined);
      const adapter = createWebPushAdapter({
        vapid,
        subject: vapidSubject(base),
        ...(opts.fetch === undefined ? {} : { fetch: opts.fetch }),
      });
      return adapter.send(target, payload, sendOpts);
    },
  };
  const notifier = createPushNotifier({
    home: opts.home,
    push,
    kindOn: (slug, kind) => storedKindOn(opts.home, slug, kind),
    deliversNow: (slug, kind, id) => storedDeliversNow(opts.home, slug, kind, id),
    warn: opts.warn,
  });
  const unfollow = notifier.follow(opts.bus);
  setApprovalPendingHook((approval) => {
    void notifier.notify('approval', approval.id, approval.receptionistSlug);
  });
  return {
    notifier,
    handover: (slug) => ({
      async applies() {
        if (!uiPushSubscriptions(opts.home).some((s) => s.receptionists.includes(slug))) return false;
        if ((await opts.vapid().catch(() => undefined)) === undefined) return false;
        return storedKindOn(opts.home, slug, 'handover');
      },
      notify(sessionId) {
        notifier.handedOver(sessionId);
        void notifier.notify('handover', sessionId, slug, { urgent: true });
      },
    }),
    close() {
      setApprovalPendingHook(undefined);
      unfollow();
    },
  };
}
