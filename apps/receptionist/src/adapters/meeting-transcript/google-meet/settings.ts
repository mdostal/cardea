// What `meeting_transcript.google-meet` is given (PANT-4313, s45-meet-after): rights of their own on the install's one
// Google client, beside the calendar's grant and never instead of it. Each is asked for by itself, so saying no to one
// leaves the calendar as it is. They are the install's; a receptionist uses them once the adapter was added to it.
import { INSTALL_SCOPE, type Secret, type SecretBackend, secretKey } from '@cardea/conversation';

export const MEET_TRANSCRIPTS = 'meeting_transcript.google-meet';

export const MEET_CLIENT_ID = 'CLIENT_ID';
export const MEET_CLIENT_SECRET = 'CLIENT_SECRET';

/** The two rights: reading meetings and their transcripts, and changing a meeting's own settings. */
export const MEET_RIGHTS = {
  read: { secret: 'READ_GRANT', scope: 'https://www.googleapis.com/auth/meetings.space.readonly' },
  switch: { secret: 'SETTINGS_GRANT', scope: 'https://www.googleapis.com/auth/meetings.space.settings' },
} as const;
export type MeetRight = keyof typeof MEET_RIGHTS;

const keyOf = (name: string) => secretKey(INSTALL_SCOPE, MEET_TRANSCRIPTS, name);

export async function storeMeetRight(
  backend: SecretBackend,
  right: MeetRight,
  given: { clientId: string; clientSecret: Secret; grant: Secret },
): Promise<void> {
  // A right given to another client is no good with this one.
  if ((await backend.read(keyOf(MEET_CLIENT_ID))) !== given.clientId) await removeMeetRights(backend);
  await backend.write(keyOf(MEET_CLIENT_ID), given.clientId);
  await backend.write(keyOf(MEET_CLIENT_SECRET), given.clientSecret.reveal());
  await backend.write(keyOf(MEET_RIGHTS[right].secret), given.grant.reveal());
}

/** The install's client was given again: its new secret counts here too; what another client was given goes. */
export async function renewMeetClient(backend: SecretBackend, clientId: string, clientSecret: Secret): Promise<void> {
  const held = await backend.read(keyOf(MEET_CLIENT_ID));
  if (held === clientId) await backend.write(keyOf(MEET_CLIENT_SECRET), clientSecret.reveal());
  else if (held !== undefined) await removeMeetRights(backend);
}

export async function meetRights(backend: SecretBackend, clientId: string | null): Promise<Record<MeetRight, boolean>> {
  const ours = clientId !== null && (await backend.read(keyOf(MEET_CLIENT_ID))) === clientId;
  const has = async (right: MeetRight) => ours && (await backend.read(keyOf(MEET_RIGHTS[right].secret))) !== undefined;
  return { read: await has('read'), switch: await has('switch') };
}

/** The grants themselves, to give them up at Google. */
export async function meetGrants(backend: SecretBackend): Promise<string[]> {
  const held = await Promise.all(Object.values(MEET_RIGHTS).map(({ secret }) => backend.read(keyOf(secret))));
  return held.filter((one) => one !== undefined);
}

export async function removeMeetRights(backend: SecretBackend): Promise<void> {
  for (const name of [MEET_CLIENT_ID, MEET_CLIENT_SECRET, ...Object.values(MEET_RIGHTS).map((one) => one.secret)])
    await backend.remove(keyOf(name));
}
