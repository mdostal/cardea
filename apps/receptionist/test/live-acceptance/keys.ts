// The keys a live `scripts/live-acceptance` run may use (PANT-2788): only what the operator's setup wizard
// already holds. The wizard home's secrets.env is read through the local secret backend; the carrier,
// speech and model keys are copied into 0600 files in the run's scratch directory and handed to the
// scratch install as `<adapter>.<NAME>_FILE` answers. No key is printed, logged or written elsewhere.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeSecretKey, type SecretKey } from '@cardea/conversation';
import { createLocalSecretBackend, localSecretsPath } from '../../src/adapters/secrets-local.js';

/** The adapters whose keys a run takes from the wizard home. */
const WANTED = (key: SecretKey) =>
  (key.adapterId === 'numbers.plivo' && (key.name === 'AUTH_ID' || key.name === 'AUTH_TOKEN')) ||
  (key.adapterId === 'channel.phone-plivo' && key.name === 'DEEPGRAM_API_KEY') ||
  key.adapterId.startsWith('llm.');

export interface WizardKeys {
  /** The Plivo account the run calls with. */
  authId: string;
  authToken: string;
  /** `<adapter>.<NAME>_FILE` to a 0600 file in the scratch directory. */
  answers: Record<string, string>;
}

/** The names in a secrets.env text that decode to a key, in order, first one per adapter and name. */
export function keysIn(text: string): SecretKey[] {
  const seen = new Map<string, SecretKey>();
  for (const line of text.split('\n')) {
    const key = decodeSecretKey(line.slice(0, Math.max(0, line.indexOf('='))));
    if (key && WANTED(key) && !seen.has(`${key.adapterId}/${key.name}`)) seen.set(`${key.adapterId}/${key.name}`, key);
  }
  return [...seen.values()];
}

/** Reads the wanted keys of the wizard home `home` and writes them as files under `scratch`. */
export async function wizardKeys(home: string, scratch: string): Promise<WizardKeys> {
  // Only the names are read here; each value comes through the backend, which checks the file's mode.
  const path = localSecretsPath(home);
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const backend = createLocalSecretBackend({ home, env: {} });
  const answers: Record<string, string> = {};
  const values = new Map<string, string>();
  for (const key of keysIn(text)) {
    const value = await backend.read(key);
    if (!value) continue;
    values.set(`${key.adapterId}/${key.name}`, value);
    const file = join(scratch, `${key.adapterId}.${key.name}`);
    writeFileSync(file, `${value}\n`, { mode: 0o600 });
    answers[`${key.adapterId}.${key.name}_FILE`] = file;
  }
  const authId = values.get('numbers.plivo/AUTH_ID');
  const authToken = values.get('numbers.plivo/AUTH_TOKEN');
  const missing = [
    ...(authId ? [] : ['the Plivo Auth ID']),
    ...(authToken ? [] : ['the Plivo auth token']),
    ...(values.has('channel.phone-plivo/DEEPGRAM_API_KEY') ? [] : ['the Deepgram key']),
  ];
  if (missing.length > 0 || !authId || !authToken) {
    throw new Error(`The wizard home ${home} does not hold ${missing.join(', ')}. Run \`cardea init\` there first.`);
  }
  return { authId, authToken, answers };
}
