// The push port (s12-push, D92): one notification to one browser that subscribed. The body is exactly
// `{kind, id}` and never anything a caller said (D77): the screen the click opens reads the rest over the
// operator API, behind the session's own token.

/** What a push is about; each kind can be switched off in the receptionist's settings (`push.<kind>`). */
export const PUSH_KINDS = [
  'approval',
  'handover',
  'booking',
  'message',
  'notes',
  'cover',
  'request',
  'companion',
  'missed',
] as const;
export type PushKind = (typeof PUSH_KINDS)[number];

/** The whole body of a push: the kind and the id of the item the click opens, nothing else. */
export interface PushPayload {
  kind: PushKind;
  id: string;
}

/** A browser's subscription as the Push API gives it (`PushSubscription.toJSON()`), keys in base64url. */
export interface PushSubscriptionTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/**
 * - `sent`: the push service took it;
 * - `gone`: the subscription no longer exists (404 or 410), so it is deleted;
 * - `failed`: anything else; the subscription stays.
 */
export type PushResult = 'sent' | 'gone' | 'failed';

export interface PushPort {
  /** Encrypts `payload` for `target` and hands it to its push service. Never rejects. */
  send(target: PushSubscriptionTarget, payload: PushPayload, opts?: { urgent?: boolean }): Promise<PushResult>;
}

/**
 * Where a caller the receptionist puts through is taken (`handover.ring`, PANT-3653): the operator's phone, a
 * signed-in browser that takes notifications, or that browser first and then the phone.
 */
export const HANDOVER_RINGS = ['phone', 'app', 'app_then_phone'] as const;
export type HandoverRing = (typeof HANDOVER_RINGS)[number];
