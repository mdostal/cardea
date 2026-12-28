// The access token of `calendar.google` (J3.61, J3.64): asked for with the refresh token, kept in memory
// only, and asked for again shortly before it expires. What the provider wrote is never in an error.
import { Secret } from '@cardea/conversation';
import { z } from 'zod';
import { type CalendarErrorReason, CalendarReadError } from '../../../contracts/calendar.js';
import { type FetchLike, fetchIcsFeed } from '../ics-feed/index.js';
import { GOOGLE_TOKEN_URL } from './settings.js';

export interface GoogleLimits {
  timeoutMs?: number;
  maxBytes?: number;
  /** Test seam: custom fetch implementation. */
  fetchImpl?: FetchLike;
}

/** A token is replaced this long before it runs out, so that none expires between two pages. */
const EARLY_MS = 60_000;

const TokenAnswerSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
  scope: z.string().optional(),
  refresh_token: z.string().min(1).optional(),
});
export type TokenAnswer = z.infer<typeof TokenAnswerSchema>;

/** The token address answers 400 or 401 for a grant or a client it does not take. Neither gets better by asking again. */
const tokenReason = (status: number): CalendarErrorReason =>
  status === 400 || status === 401 || status === 403 ? 'unauthorised' : 'provider_error';

/** One request to the token address. */
export async function askForToken(
  form: Readonly<Record<string, string>>,
  limits: GoogleLimits,
  signal: AbortSignal,
): Promise<TokenAnswer> {
  const answer = await fetchIcsFeed(new URL(GOOGLE_TOKEN_URL), {
    ...limits,
    signal,
    statusReason: tokenReason,
    // The form holds secrets: it goes to this one address, and to no other that it names.
    maxRedirects: 0,
    request: {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
    },
  });
  return parseAnswer(TokenAnswerSchema, answer);
}

/** A whole JSON answer of the expected shape, or a fixed reason. */
export function parseAnswer<T>(schema: z.ZodType<T>, answer: { text: string; truncated: boolean }): T {
  if (answer.truncated) throw new CalendarReadError('size_cap');
  let json: unknown;
  try {
    json = JSON.parse(answer.text);
  } catch {
    throw new CalendarReadError('provider_error');
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new CalendarReadError('provider_error');
  return parsed.data;
}

/** A failure that may pass by itself, so that one more try is worth it. */
const passing = (error: unknown): boolean =>
  error instanceof CalendarReadError && ['provider_error', 'unreachable', 'timeout'].includes(error.reason);

export interface AccessTokens {
  get(signal: AbortSignal): Promise<Secret>;
  /** The provider refused `token`: the next `get` asks for a new one. */
  refused(token: Secret): void;
}

export function createAccessTokens(opts: {
  clientId: string;
  clientSecret(): Promise<Secret | undefined>;
  refreshToken(): Promise<Secret | undefined>;
  limits: GoogleLimits;
  now?: () => number;
}): AccessTokens {
  const now = opts.now ?? Date.now;
  let held: { token: Secret; until: number } | undefined;

  return {
    async get(signal) {
      if (signal.aborted) throw new CalendarReadError('aborted');
      if (held !== undefined && now() < held.until) return held.token;
      const [secret, refresh] = await Promise.all([opts.clientSecret(), opts.refreshToken()]);
      if (secret === undefined || refresh === undefined) throw new CalendarReadError('missing_secret');
      const ask = () =>
        askForToken(
          {
            client_id: opts.clientId,
            client_secret: secret.reveal(),
            grant_type: 'refresh_token',
            refresh_token: refresh.reveal(),
          },
          opts.limits,
          signal,
        );
      const answer = await ask().catch((error: unknown) => {
        if (signal.aborted || !passing(error)) throw error;
        return ask();
      });
      const token = Secret.of(answer.access_token);
      held = { token, until: now() + answer.expires_in * 1000 - EARLY_MS };
      return token;
    },
    refused(token) {
      if (held?.token === token) held = undefined;
    },
  };
}
