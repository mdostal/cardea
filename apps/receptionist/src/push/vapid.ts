// The install's VAPID key pair (s12-push). The wizard makes it once and keeps it in the secrets backend
// under the install scope; the running service and `ui.push.key` read it from there. Only the public
// key ever leaves the backend.
import { INSTALL_SCOPE, type SecretBackend, secretKey } from '@cardea/conversation';
import { generateVapidKeys, type VapidKeys, validVapidKeys, WEBPUSH_ADAPTER_ID } from '../adapters/push/webpush.js';

export const VAPID_PUBLIC_KEY = secretKey(INSTALL_SCOPE, WEBPUSH_ADAPTER_ID, 'VAPID_PUBLIC_KEY');
export const VAPID_PRIVATE_KEY = secretKey(INSTALL_SCOPE, WEBPUSH_ADAPTER_ID, 'VAPID_PRIVATE_KEY');

/** The stored pair, or undefined when there is none or it does not hold together. */
export async function readVapidKeys(backend: SecretBackend): Promise<VapidKeys | undefined> {
  const publicKey = await backend.read(VAPID_PUBLIC_KEY);
  const privateKey = await backend.read(VAPID_PRIVATE_KEY);
  if (publicKey === undefined || privateKey === undefined) return undefined;
  const keys = { publicKey, privateKey };
  return validVapidKeys(keys) ? keys : undefined;
}

/**
 * The stored pair, made and kept first when there is none (or a broken one). Re-running the wizard
 * keeps the pair it has: a new one would orphan every browser's subscription.
 */
export async function ensureVapidKeys(backend: SecretBackend): Promise<{ keys: VapidKeys; created: boolean }> {
  const stored = await readVapidKeys(backend);
  if (stored !== undefined) return { keys: stored, created: false };
  const keys = generateVapidKeys();
  await backend.write(VAPID_PRIVATE_KEY, keys.privateKey);
  await backend.write(VAPID_PUBLIC_KEY, keys.publicKey);
  return { keys, created: true };
}

/** A non-personal contact for push services when the install has no `https:` address (D60). */
export const VAPID_FALLBACK_SUBJECT = 'mailto:push@cardea.invalid';

/** The VAPID `sub` claim: the install's public address when it is `https:`, else the fallback. */
export function vapidSubject(publicBaseUrl: string | undefined): string {
  try {
    if (publicBaseUrl !== undefined && new URL(publicBaseUrl).protocol === 'https:')
      return new URL(publicBaseUrl).origin;
  } catch {
    // Not a URL: the fallback.
  }
  return VAPID_FALLBACK_SUBJECT;
}
