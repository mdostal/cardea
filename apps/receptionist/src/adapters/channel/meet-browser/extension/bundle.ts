// Writes the Cardea extension for one receptionist (D96, PANT-3236): a folder the operator loads once in
// the receptionist's own Chrome profile (chrome://extensions, Load unpacked). Cardea writes it from the
// code it runs, so the extension always has the page calls of this release and nothing else.
//
// - Access is the meeting's site only (https://meet.google.com/*). No cookies, tabs, debugger, history or
//   storage permission; the worker acts only in windows it opened itself.
// - The manifest carries a key made for this receptionist, so the extension's id is fixed; Cardea's bridge
//   takes a connection only from that id, and then only with the token written beside it.
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { callsSource, PAGE_CALLS, RELAY_CALLS } from './calls.js';
import { extensionWorker } from './worker.js';

export const EXTENSION_FOLDER = 'meet-extension';
const STATE_FILE = 'meet-extension.json';

/** What the bridge needs to know about one receptionist's extension. */
export interface ExtensionIdentity {
  /** The folder the operator loads. */
  folder: string;
  /** The extension's id, fixed by its key. */
  id: string;
  token: string;
  /** Which code it runs: a hash of its worker. A loaded extension with another needs a reload. */
  version: string;
  port: number;
}

/** Permissions the extension asks for, and no others. */
export const EXTENSION_PERMISSIONS = Object.freeze(['scripting', 'webNavigation', 'alarms'] as const);
export const EXTENSION_HOSTS = Object.freeze(['https://meet.google.com/*'] as const);

/** Chrome's id of an extension: the first 128 bits of the SHA-256 of its public key, in letters a to p. */
export function extensionId(publicKeyDer: Buffer): string {
  return createHash('sha256')
    .update(publicKeyDer)
    .digest('hex')
    .slice(0, 32)
    .replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + Number.parseInt(c, 16)));
}

interface State {
  token: string;
  key: string;
}

function readState(file: string): State | undefined {
  try {
    const state = JSON.parse(readFileSync(file, 'utf8')) as Partial<State>;
    if (typeof state.token === 'string' && /^[A-Za-z0-9_-]{32,}$/.test(state.token) && typeof state.key === 'string')
      return { token: state.token, key: state.key };
  } catch {
    /* Made below. */
  }
  return undefined;
}

/** The worker's source with this receptionist's settings and the page calls of this release. */
export function workerSource(config: { port: number; token: string; version: string }): string {
  return [
    '// Written by Cardea (D96). Do not edit: Cardea writes this folder again when it changes.',
    `const CALLS = ${callsSource(PAGE_CALLS)};`,
    `const RELAY = ${callsSource(RELAY_CALLS)};`,
    `(${extensionWorker.toString()})(${JSON.stringify(config)}, CALLS, RELAY);`,
    '',
  ].join('\n');
}

export function manifest(key: string) {
  return {
    manifest_version: 3,
    name: 'Cardea Meet',
    version: '1.0.0',
    description: 'Lets this Cardea receptionist join Google Meet in this Chrome profile.',
    key,
    minimum_chrome_version: '116',
    background: { service_worker: 'background.js' },
    permissions: [...EXTENSION_PERMISSIONS],
    host_permissions: [...EXTENSION_HOSTS],
  };
}

const writeIfChanged = (file: string, text: string) => {
  if (!existsSync(file) || readFileSync(file, 'utf8') !== text) writeFileSync(file, text, { mode: 0o600 });
};

/** Writes (or keeps) the extension of the receptionist whose adapter scope is `dir`. */
export function writeExtension(dir: string, port: number): ExtensionIdentity {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stateFile = join(dir, STATE_FILE);
  let state = readState(stateFile);
  if (!state) {
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    state = {
      token: randomBytes(32).toString('base64url'),
      key: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    };
    writeFileSync(stateFile, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  }
  const folder = resolve(dir, EXTENSION_FOLDER);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o700);
  writeIfChanged(join(folder, 'manifest.json'), `${JSON.stringify(manifest(state.key), null, 2)}\n`);
  return configureWorker({ folder, id: extensionId(Buffer.from(state.key, 'base64')), token: state.token }, port);
}

/** Publish the actual listening port before launching the profile. */
export function configureWorker(
  { folder, id, token }: Pick<ExtensionIdentity, 'folder' | 'id' | 'token'>,
  port: number,
): ExtensionIdentity {
  const version = createHash('sha256')
    .update(workerSource({ port, token: '', version: '' }))
    .digest('hex')
    .slice(0, 16);
  writeIfChanged(join(folder, 'background.js'), workerSource({ port, token, version }));
  return { folder, id, token, version, port };
}
