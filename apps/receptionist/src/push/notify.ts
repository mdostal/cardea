// Push notifications to the operator's browsers (s12-push). One push per item, to every live session
// that subscribed and may reach the receptionist, when the receptionist's `push.<kind>` is on:
//
// - `approval`: an approval became pending (the approvals store tells the hook);
// - `handover`: a live conversation asks for the operator (live-handover.ts sends it, urgent);
// - `booking`: a conversation booked a slot; sent when the conversation ends, with its call id;
// - `message`: a conversation ended with a message taken;
// - `notes`: a call's notes and action items were written, with its call id (PANT-3400).
// - `cover`: people wait in a meeting the operator is late for and the assistant asks before it
//   starts, with the meeting id (PANT-3366).
// - `request`: a booking was held for the operator's yes, with the request id (PANT-3416).
// - `companion`: the internal assistant wrote a private note in a meeting, with the meeting id only, never
//   the note (s18-private-notes).
// - `missed`: a caller got nobody (PANT-3654), with the call id: a phone call that ended after a put-through
//   nobody took and with no message, or that the caller ended before saying a word. A busy answer and a call
//   that never reached Cardea are stored by the phone path, which sends the push itself (`notify`).
//
// The body is `{kind, id}` and nothing else (D77, D92); the click opens the screen for the kind with
// the item selected, and that screen reads the rest with the session's own token. A push is never
// awaited by a conversation; a failure is logged without any text, and a subscription the push service
// says is gone is deleted.
import type { PushKind, PushPort } from '../contracts/push.js';
import type { ConversationEvent, ConversationEventBus } from '../events/index.js';
import type { HomePath } from '../home/resolve.js';
import { setUiSessionPush, uiPushSubscriptions } from '../home/token.js';

export interface PushNotifierDeps {
  home: HomePath;
  push: PushPort;
  /**
   * Whether `push.<kind>` is on for the receptionist `slug` as stored now. `null` is an install-level
   * item (an approval that names no receptionist).
   */
  kindOn(slug: string | null, kind: PushKind): Promise<boolean>;
  /**
   * Whether the item goes out now under `house_rules.delivery` (PANT-3530, push/delivery.ts); absent: always. A
   * held item reaches the operator in the daily list and the app instead.
   */
  deliversNow?(slug: string | null, kind: PushKind, id: string): Promise<boolean>;
  /** Receives failures; never given anything a party wrote. */
  warn(fields: { receptionist: string | null; kind: PushKind; error?: unknown }, message: string): void;
}

export interface PushNotifier {
  /** Sends `{kind, id}` to every subscribed session that may reach `slug`; never rejects. */
  notify(kind: PushKind, id: string, slug: string | null, opts?: { urgent?: boolean }): Promise<void>;
  /** Follows the bus for messages taken and bookings. */
  follow(bus: Pick<ConversationEventBus, 'subscribeAll'>): () => void;
  /** Leaves out the `message` push of a session whose handover push already went (live-handover.ts). */
  handedOver(sessionId: string): void;
  /** Resolves once every push begun so far has been sent or has failed (tests, drain). */
  settled(): Promise<void>;
}

/** Whether a finished conversation is a phone caller who got nobody and left no word (PANT-3654). */
export function missedCall(event: Extract<ConversationEvent, { type: 'session.ended' }>): boolean {
  if (!event.channel.id.startsWith('channel.phone-')) return false;
  const { outcome, reached, why, turns } = event.data;
  if (outcome === 'forwarded') return reached === 'no';
  return outcome === 'ended' && why === 'caller_hung_up' && turns === 0;
}

export function createPushNotifier(deps: PushNotifierDeps): PushNotifier {
  const pending = new Set<Promise<void>>();
  const track = (work: Promise<void>): Promise<void> => {
    pending.add(work);
    void work.finally(() => pending.delete(work));
    return work;
  };
  /** Sessions that booked, until they end; sessions whose handover push went, until they end. */
  const booked = new Set<string>();
  const handed = new Set<string>();

  const send = async (kind: PushKind, id: string, slug: string | null, urgent: boolean): Promise<void> => {
    try {
      if (!(await deps.kindOn(slug, kind))) return;
      if (deps.deliversNow !== undefined && !(await deps.deliversNow(slug, kind, id))) return;
      const targets = uiPushSubscriptions(deps.home).filter((s) => slug === null || s.receptionists.includes(slug));
      await Promise.all(
        targets.map(async (target) => {
          const result = await deps.push.send(target.subscription, { kind, id }, { urgent });
          if (result === 'gone') setUiSessionPush(deps.home, target.id, null);
          else if (result === 'failed') deps.warn({ receptionist: slug, kind }, 'a push was not accepted');
        }),
      );
    } catch (error) {
      deps.warn({ receptionist: slug, kind, error }, 'a push could not be sent');
    }
  };

  const onEvent = (event: ConversationEvent): void => {
    if (event.type === 'conversation.signal' && event.data.signal === 'booked') {
      booked.add(event.sessionId);
      return;
    }
    if (event.type !== 'session.ended') return;
    const slug = event.scopeId;
    const wasBooked = booked.delete(event.sessionId);
    const wasHanded = handed.delete(event.sessionId);
    // Bookings open in Calls until a bookings screen exists: the call when it was stored.
    if (wasBooked) void track(send('booking', event.data.callId ?? event.sessionId, slug, false));
    if (event.data.outcome === 'message_taken' && event.data.messageId !== undefined && !wasHanded)
      void track(send('message', event.data.messageId, slug, false));
    else if (missedCall(event)) void track(send('missed', event.data.callId ?? event.sessionId, slug, false));
  };

  return {
    notify: (kind, id, slug, opts = {}) => track(send(kind, id, slug, opts.urgent === true)),
    follow: (bus) => bus.subscribeAll(onEvent),
    handedOver(sessionId) {
      handed.add(sessionId);
    },
    async settled() {
      while (pending.size > 0) await Promise.all([...pending]);
    },
  };
}
