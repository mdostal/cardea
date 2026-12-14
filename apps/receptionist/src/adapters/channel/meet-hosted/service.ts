// Requests to the hosted meeting-bot service (j3-hosted-bot-join). It answers with a status and data,
// or with why there is none; it never throws and never hands on what the service wrote about an error.
//
// Read on 2026-12-14 (docs.recall.ai): `Authorization: <key>`, one key per region; 201 with the bot on
// create; 429 and 507 (no bot free) may carry `Retry-After`; an `Idempotency-Key` on create.
import type { Secret } from '@cardea/conversation';
import type { JoinerClock } from './clock.js';
import { type HostedRegion, serviceUrl } from './settings.js';

export type ServiceAnswer =
  | { kind: 'ok'; data: unknown }
  | { kind: 'refused'; status: number; retryAfterMs?: number }
  /** No answer in time: the request may have been carried out. */
  | { kind: 'silent' }
  /** The service was not reached at all. */
  | { kind: 'unreachable' };

export interface ServiceRequest {
  method: 'GET' | 'POST' | 'DELETE';
  /** Below the service's own address, with a leading slash. */
  path: string;
  body?: unknown;
  headers?: Readonly<Record<string, string>>;
  timeoutMs: number;
}

export interface BotService {
  ask(request: ServiceRequest): Promise<ServiceAnswer>;
}

export interface BotServiceDeps {
  region: HostedRegion;
  apiKey: Secret;
  clock: JoinerClock;
  /** Replaces the global `fetch`; tests pass a stub so nothing reaches the network. */
  fetchImpl?: typeof fetch | undefined;
}

export function createBotService({ region, apiKey, clock, fetchImpl }: BotServiceDeps): BotService {
  return {
    async ask({ method, path, body, headers, timeoutMs }) {
      const late = new AbortController();
      const timer = clock.setTimeout(() => late.abort(), timeoutMs);
      try {
        const response = await (fetchImpl ?? fetch)(`${serviceUrl(region)}${path}`, {
          method,
          headers: {
            ...headers,
            accept: 'application/json',
            authorization: apiKey.reveal(),
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          // The key goes to this host and no other.
          redirect: 'error',
          signal: late.signal,
        });
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          const seconds = Number(response.headers.get('retry-after') ?? Number.NaN);
          const { status } = response;
          return { kind: 'refused', status, ...(seconds >= 0 ? { retryAfterMs: seconds * 1000 } : {}) };
        }
        return { kind: 'ok', data: await response.json().catch(() => undefined) };
      } catch {
        return { kind: late.signal.aborted ? 'silent' : 'unreachable' };
      } finally {
        clock.clearTimeout(timer);
      }
    },
  };
}

/** Worth asking again: the same request may well succeed a moment later. */
export const passing = (answer: ServiceAnswer): boolean =>
  answer.kind === 'silent' ||
  answer.kind === 'unreachable' ||
  (answer.kind === 'refused' && (answer.status === 429 || answer.status >= 500));
