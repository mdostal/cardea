// Web push for this browser (s12-push): the service worker subscribes with the install's public VAPID
// key (`ui.push.key`) and the subscription is stored with this browser's session (`ui.push.subscribe`);
// switching it off drops both (`ui.push.unsubscribe`). A push is `{kind, id}` only; `notify-sw.js` shows
// a fixed line for the kind and opens its screen with the item selected. Runs only from a button.

/** Why this browser cannot take push: no service worker or Push API, or plain http on another address. */
export function pushUnavailable(win: Window & typeof globalThis = window): string | null {
  if (!win.isSecureContext) return 'Push needs this page on https (or on this machine).';
  if (!('serviceWorker' in win.navigator) || !('PushManager' in win)) return 'This browser cannot take push.';
  return null;
}

/** The URL-safe base64 key as the bytes `pushManager.subscribe` takes. */
export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** What a subscription sends to `ui.push.subscribe`, or null when the browser gave no keys. */
export function subscriptionInput(
  subscription: PushSubscription,
): { endpoint: string; keys: { p256dh: string; auth: string } } | null {
  const json = subscription.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!json.endpoint || !p256dh || !auth) return null;
  return { endpoint: json.endpoint, keys: { p256dh, auth } };
}
