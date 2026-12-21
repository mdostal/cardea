import type { DoctorFinding, Secret } from '@cardea/conversation';
import { GOOGLE_CALENDAR_LIST_URL, GOOGLE_TOKEN_URL, type GoogleCalendarSettings } from './settings.js';
import { createAccessTokens } from './tokens.js';

export function calendarResult(status: number, body: unknown): DoctorFinding {
  if (status === 200)
    return { level: 'ok', message: 'Google Calendar answered calendarList.get.', fix: 'No action needed.' };
  if (status === 403) {
    const error = (
      body as {
        error?: {
          message?: string;
          errors?: { reason: string }[];
          details?: { reason: string; metadata?: { consumer?: string } }[];
        };
      }
    )?.error;
    const disabled = error?.details?.find((d) => d.reason === 'SERVICE_DISABLED');
    if (disabled || error?.errors?.some((e) => e.reason === 'accessNotConfigured')) {
      const id =
        disabled?.metadata?.consumer?.match(/^projects\/(\d+)$/)?.[1] ??
        error?.message?.match(/project\s+(\d+)\b/i)?.[1];
      return {
        level: 'fail',
        message: 'Google Calendar API is disabled.',
        fix: id
          ? `Enable https://console.developers.google.com/apis/api/calendar-json.googleapis.com/overview?project=${id}`
          : 'Enable Google Calendar API in the OAuth client project.',
      };
    }
    if (error?.errors?.some((e) => e.reason === 'insufficientPermissions'))
      return {
        level: 'warn',
        message: 'The grant cannot read the calendar list.',
        fix: 'Use a Calendar grant with calendar list access to verify this check.',
      };
  }
  return {
    level: 'fail',
    message: 'Google Calendar did not confirm access.',
    fix: 'Check the calendar ID and renew Calendar permission in the wizard.',
  };
}

// A synthetic code cannot grant access. Google may validate it before checking the redirect,
// so invalid_grant alone cannot prove the type of a client.
export const loopback = 'http://127.0.0.1:49152';
export function redirectResult(error: unknown): DoctorFinding {
  if (error === 'redirect_uri_mismatch')
    return {
      level: 'fail',
      message: 'OAuth refused the loopback redirect, as a web client can.',
      fix: `For a web client register the exact http://127.0.0.1:<port> shown by the wizard (probe used ${loopback}). The port changes, so prefer a Desktop app client.`,
    };
  if (error === 'invalid_grant')
    return {
      level: 'warn',
      message:
        'OAuth rejected the test code without reporting a redirect mismatch. Installed client support is unconfirmed.',
      fix: 'Use a Desktop app client for the wizard’s changing http://127.0.0.1:<port> redirect.',
    };
  return {
    level: 'fail',
    message: 'OAuth could not check the wizard redirect.',
    fix: 'Check the Desktop app client ID and secret and retry.',
  };
}
export async function googlePreflight(
  settings: GoogleCalendarSettings,
  secret: Secret | undefined,
  refresh: Secret | undefined,
  request = fetch,
) {
  const signal = AbortSignal.timeout(15000);
  async function calendar() {
    const token = await createAccessTokens({
      clientId: settings.clientId,
      clientSecret: async () => secret,
      refreshToken: async () => refresh,
      limits: { fetchImpl: request },
    }).get(signal);
    const response = await request(`${GOOGLE_CALENDAR_LIST_URL}/${encodeURIComponent(settings.calendar)}`, {
      signal,
      redirect: 'error',
      headers: { Authorization: `Bearer ${token.reveal()}` },
    });
    return calendarResult(response.status, await response.json());
  }
  async function redirect() {
    if (!secret) return redirectResult(undefined);
    const response = await request(GOOGLE_TOKEN_URL, {
      method: 'POST',
      signal,
      redirect: 'error',
      body: new URLSearchParams({
        client_id: settings.clientId,
        client_secret: secret.reveal(),
        code: 'cardea-preflight',
        grant_type: 'authorization_code',
        redirect_uri: loopback,
      }),
    });
    return redirectResult(((await response.json()) as { error?: unknown }).error);
  }
  return Promise.all([
    calendar().catch(() => calendarResult(0, null)),
    redirect().catch(() => redirectResult(undefined)),
  ]);
}
