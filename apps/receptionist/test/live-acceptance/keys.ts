// The keys a live `scripts/live-acceptance` run may use (PANT-2788): only what the operator's setup wizard
// already holds. The wizard home's secrets.env is read through the local secret backend; the carrier,
// speech and model keys are copied into 0600 files in the run's scratch directory and handed to the
// scratch install as `<adapter>.<NAME>_FILE` answers. No key is printed, logged or written elsewhere.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeSecretKey, INSTALL_SCOPE, type SecretKey } from '@cardea/conversation';
import { createLocalSecretBackend, localSecretsPath } from '../../src/adapters/secrets-local.js';

/** The adapters whose keys a run takes from the wizard home: the carrier, speech and chosen model. */
const wanted = (key: SecretKey, llm: string | undefined) =>
  (key.adapterId === 'numbers.plivo' && (key.name === 'AUTH_ID' || key.name === 'AUTH_TOKEN')) ||
  (key.adapterId === 'channel.phone-plivo' && key.name === 'DEEPGRAM_API_KEY') ||
  (llm !== undefined && key.adapterId === llm);

/** Which receptionist's keys a run reads, and the model adapter the wizard chose for it. */
export interface KeyScope {
  slug: string;
  llm?: string;
}

export interface WizardKeys {
  /** The Plivo account the run calls with; undefined when the wizard home does not hold it. */
  authId?: string;
  authToken?: string;
  /** Whether the home holds the Deepgram key the Plivo calls speak and listen with. */
  deepgram: boolean;
  /** `<adapter>.<NAME>_FILE` to a 0600 file in the scratch directory. */
  answers: Record<string, string>;
}

/**
 * The wanted keys named in a secrets.env text, one per adapter and name: the receptionist's own key
 * when it has one, else the install's. Another receptionist's keys are never taken.
 */
export function keysIn(text: string, scope: KeyScope): SecretKey[] {
  const seen = new Map<string, SecretKey>();
  for (const line of text.split('\n')) {
    const key = decodeSecretKey(line.slice(0, Math.max(0, line.indexOf('='))));
    if (!key || !wanted(key, scope.llm) || (key.scope !== scope.slug && key.scope !== INSTALL_SCOPE)) continue;
    const id = `${key.adapterId}/${key.name}`;
    if (!seen.has(id) || key.scope === scope.slug) seen.set(id, key);
  }
  return [...seen.values()];
}

/**
 * Reads the wanted keys of the wizard home `home` and writes them as files under `scratch`. A key the
 * home does not hold is left out; `refusal` in ready.ts names it.
 */
export async function wizardKeys(home: string, scope: KeyScope, scratch: string): Promise<WizardKeys> {
  // Only the names are read here; each value comes through the backend, which checks the file's mode.
  const path = localSecretsPath(home);
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const backend = createLocalSecretBackend({ home, env: {} });
  const answers: Record<string, string> = {};
  const values = new Map<string, string>();
  for (const key of keysIn(text, scope)) {
    const value = await backend.read(key);
    if (!value) continue;
    values.set(`${key.adapterId}/${key.name}`, value);
    const file = join(scratch, `${key.adapterId}.${key.name}`);
    writeFileSync(file, `${value}\n`, { mode: 0o600 });
    answers[`${key.adapterId}.${key.name}_FILE`] = file;
  }
  const authId = values.get('numbers.plivo/AUTH_ID');
  const authToken = values.get('numbers.plivo/AUTH_TOKEN');
  return {
    ...(authId ? { authId } : {}),
    ...(authToken ? { authToken } : {}),
    deepgram: values.has('channel.phone-plivo/DEEPGRAM_API_KEY'),
    answers,
  };
}
