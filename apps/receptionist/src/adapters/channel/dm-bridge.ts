// One signed turn per operator API request. No background reader or delivery transport.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { WizardStep } from '@cardea/conversation';
import { normaliseProfile } from '../../channels/text/linkedin-profile.js';
import type { Store } from '../../store/sqlite.js';

export const DM = 'channel.dm-bridge';
export const SIGNING_KEY = 'SIGNING_KEY';
export const bridge = {
  id: DM,
  secrets: [{ name: SIGNING_KEY, purpose: 'Authenticates local DM readers.', required: true, receptionistOnly: true }],
} as const;
export const bridgeWizard: WizardStep = {
  id: 'dm-bridge',
  title: 'Local DM bridge',
  help: 'Generate 32 random bytes as 64 lowercase hex digits. Give the same key only to the local reader for this receptionist. Replies wait for you to copy and send.',
  fields: [{ name: SIGNING_KEY, label: 'DM signing key (64 lowercase hex digits)', kind: 'secret', required: true }],
};
export interface DirectMessage {
  source: string;
  sender: string;
  name: string;
  text: string;
}
export interface SignedMessage extends DirectMessage {
  id: string;
  timestamp: number;
  signature: string;
}

export function party(message: DirectMessage) {
  if (message.source === 'linkedin') {
    const profile = normaliseProfile(message.sender);
    return profile ? { kind: 'linkedin' as const, profile } : undefined;
  }
  return { kind: 'dm' as const, profile: `${message.source}:${message.sender}` };
}

export const validKey = (value: string) => /^[a-f0-9]{64}$/.test(value);

export async function acceptSigned(store: Store, slug: string, message: SignedMessage, key: string) {
  const { source, sender, name, text, id, timestamp, signature } = message;
  const now = Math.floor(Date.now() / 1000);
  if (!validKey(key) || Math.abs(now - timestamp) > 300) return false;
  const data = JSON.stringify([DM, slug, source, sender, name, text, id, timestamp]);
  const expected = createHmac('sha256', Buffer.from(key, 'hex')).update(data).digest();
  const actual = Buffer.from(signature, 'hex');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return false;
  // Reserve before invoking a model. Retain only an opaque id past restarts.
  const ref = createHmac('sha256', Buffer.from(key, 'hex'))
    .update(JSON.stringify([source, id]))
    .digest('hex');
  await store.run('DELETE FROM dm_receipts WHERE expires_at < ?', [now]);
  return (
    (await store.run('INSERT OR IGNORE INTO dm_receipts (ref,expires_at) VALUES (?,?)', [ref, now + 86400])).changes ===
    1
  );
}
