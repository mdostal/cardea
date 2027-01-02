// Where the owner's Drive connection is kept (PANT-5011, D269): the install's secrets, under an adapter id of its
// own, next to the install's Google client and never in a receptionist's store. The grant is a secret and is never
// read back out of this module except to ask Google for a token; the chosen folders are the owner's choice, kept
// with it so that a folder list never outlives the grant it was picked with.
import { INSTALL_SCOPE, Secret, type SecretBackend, secretKey } from '@cardea/conversation';
import { createLocalSecretBackend } from '../../secrets-local.js';
import { type ChosenFolder, ChosenFoldersSchema, DRIVE_GOOGLE_ID } from './settings.js';

const KEYS = {
  grant: secretKey(INSTALL_SCOPE, DRIVE_GOOGLE_ID, 'REFRESH_TOKEN'),
  folders: secretKey(INSTALL_SCOPE, DRIVE_GOOGLE_ID, 'FOLDERS'),
} as const;

const backendOf = (home: string): SecretBackend => createLocalSecretBackend({ home, env: {} });

/** The chosen folders, or none when nothing is connected or what is kept does not read back. */
export async function driveFolders(home: string): Promise<ChosenFolder[]> {
  const backend = backendOf(home);
  if ((await backend.read(KEYS.grant)) === undefined) return [];
  const raw = await backend.read(KEYS.folders);
  if (raw === undefined) return [];
  try {
    const parsed = ChosenFoldersSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

export async function driveGrant(home: string): Promise<Secret | undefined> {
  const grant = await backendOf(home).read(KEYS.grant);
  return grant === undefined ? undefined : Secret.of(grant);
}

/** Keeps a new grant and the folders picked with it, in place of any earlier connection. */
export async function storeDrive(home: string, grant: Secret, folders: readonly ChosenFolder[]): Promise<void> {
  const checked = ChosenFoldersSchema.parse(folders);
  const backend = backendOf(home);
  await backend.write(KEYS.folders, JSON.stringify(checked));
  await backend.write(KEYS.grant, grant.reveal());
}

export async function removeDrive(home: string): Promise<void> {
  const backend = backendOf(home);
  await backend.remove(KEYS.grant);
  await backend.remove(KEYS.folders);
}
