// One Google client for the whole install (s29-google-one-sign-in, PANT-3661). The person gives the client id and
// secret once; one consent then gives one grant that reads and books for every receptionist they choose. All of it
// lives in the install's secrets, not a receptionist's. Only presence and the account name leave this module; the
// secret and the grant go to Google and to the receptionists' own stores, nowhere else.
import { INSTALL_SCOPE, Secret, type SecretBackend, secretKey } from '@cardea/conversation';
import { z } from 'zod';
import { CalendarReadError } from '../../../contracts/calendar.js';
import type { HomePath } from '../../../home/resolve.js';
import { createLocalSecretBackend } from '../../secrets-local.js';
import { fetchIcsFeed } from '../ics-feed/index.js';
import { GOOGLE_CALENDAR_LIST_URL, isCalendarId, isClientId } from './settings.js';
import { createAccessTokens, type GoogleLimits, parseAnswer } from './tokens.js';

/** The adapter id the install's Google values are stored under: no adapter of its own, one name in secrets.env. */
export const GOOGLE_INSTALL = 'google.install';
export const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

const KEYS = {
  clientId: secretKey(INSTALL_SCOPE, GOOGLE_INSTALL, 'CLIENT_ID'),
  clientSecret: secretKey(INSTALL_SCOPE, GOOGLE_INSTALL, 'CLIENT_SECRET'),
  grant: secretKey(INSTALL_SCOPE, GOOGLE_INSTALL, 'REFRESH_TOKEN'),
  account: secretKey(INSTALL_SCOPE, GOOGLE_INSTALL, 'ACCOUNT'),
} as const;

const backendOf = (home: HomePath): SecretBackend => createLocalSecretBackend({ home, env: {} });

/** What the install holds, without a secret: whether the client is given, whether it is granted, and to whom. */
export interface InstallGoogle {
  clientId: string | null;
  client: boolean;
  granted: boolean;
  /** The Google account the grant is for, as Google named it. */
  account: string | null;
}

export async function installGoogle(home: HomePath): Promise<InstallGoogle> {
  const backend = backendOf(home);
  const clientId = (await backend.read(KEYS.clientId)) ?? null;
  const client = clientId !== null && (await backend.read(KEYS.clientSecret)) !== undefined;
  const granted = client && (await backend.read(KEYS.grant)) !== undefined;
  return { clientId, client, granted, account: granted ? ((await backend.read(KEYS.account)) ?? null) : null };
}

/** The client and, once given, the grant: for the consent and for each receptionist's own store. */
export async function installGoogleKeys(
  home: HomePath,
): Promise<{ clientId: string; clientSecret: Secret; grant?: Secret } | undefined> {
  const backend = backendOf(home);
  const clientId = await backend.read(KEYS.clientId);
  const clientSecret = await backend.read(KEYS.clientSecret);
  if (clientId === undefined || clientSecret === undefined) return undefined;
  const grant = await backend.read(KEYS.grant);
  return {
    clientId,
    clientSecret: Secret.of(clientSecret),
    ...(grant === undefined ? {} : { grant: Secret.of(grant) }),
  };
}

/**
 * Stores the install's client; the caller checked the id and that the secret is one printable line. A grant
 * given to another client is no good with this one, so it goes.
 */
export async function storeInstallClient(home: HomePath, clientId: string, clientSecret: Secret): Promise<void> {
  if (!isClientId(clientId)) throw new Error('not a Google client id');
  const backend = backendOf(home);
  if ((await backend.read(KEYS.clientId)) !== clientId) await removeInstallGrant(home);
  await backend.write(KEYS.clientId, clientId);
  await backend.write(KEYS.clientSecret, clientSecret.reveal());
}

export async function storeInstallGrant(home: HomePath, grant: Secret, account: string | null): Promise<void> {
  const backend = backendOf(home);
  await backend.write(KEYS.grant, grant.reveal());
  if (account === null) await backend.remove(KEYS.account);
  else await backend.write(KEYS.account, account);
}

export async function removeInstallGrant(home: HomePath): Promise<void> {
  const backend = backendOf(home);
  await backend.remove(KEYS.grant);
  await backend.remove(KEYS.account);
}

const PrimarySchema = z.object({ id: z.string() });

/**
 * The address of the account the grant is for: the id of its own calendar, which is its address. Asked with the
 * grant itself, so no wider permission is needed. `null` when Google names nothing that looks like one.
 */
export async function googleAccount(opts: {
  clientId: string;
  clientSecret: Secret;
  grant: Secret;
  limits: GoogleLimits;
  signal: AbortSignal;
}): Promise<string | null> {
  const tokens = createAccessTokens({
    clientId: opts.clientId,
    clientSecret: async () => opts.clientSecret,
    refreshToken: async () => opts.grant,
    limits: opts.limits,
  });
  const token = await tokens.get(opts.signal);
  const answer = await fetchIcsFeed(new URL(`${GOOGLE_CALENDAR_LIST_URL}/primary`), {
    ...opts.limits,
    signal: opts.signal,
    maxRedirects: 0,
    statusReason: (status) => (status === 401 || status === 403 ? 'unauthorised' : 'provider_error'),
    request: { method: 'GET', headers: { accept: 'application/json', authorization: `Bearer ${token.reveal()}` } },
  });
  const { id } = parseAnswer(PrimarySchema, answer);
  return id !== 'primary' && id.length <= 254 && isCalendarId(id) ? id : null;
}

/**
 * Gives the grant up at Google. True when Google no longer holds it: given up now, or already gone (Google answers
 * 400 for a token it does not know). False when Google could not be asked.
 */
export async function revokeGoogleGrant(grant: Secret, limits: GoogleLimits, signal: AbortSignal): Promise<boolean> {
  try {
    await fetchIcsFeed(new URL(GOOGLE_REVOKE_URL), {
      ...limits,
      signal,
      maxRedirects: 0,
      statusReason: (status) => (status === 400 ? 'unauthorised' : 'provider_error'),
      request: {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: grant.reveal() }).toString(),
      },
    });
    return true;
  } catch (error) {
    return error instanceof CalendarReadError && error.reason === 'unauthorised';
  }
}
