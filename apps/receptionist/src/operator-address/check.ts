// The address check (D92): before an operator address is stored, Cardea fetches a one-time nonce from
// this operator listener through that address. The nonce is written to a private file in the home by
// the process that checks (the wizard, `operator_address.set` or `cardea doctor`); the operator
// listener, and only it, answers it once at `/_cardea/operator-address/<id>`, to a request whose Host
// is the address being checked, and deletes it. The public listener has no such route, so an address
// that reaches the public listener, or anything else, fails the check.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { readPrivateFile, withHomeLock, writePrivateFile } from '../home/private-file.js';
import type { HomePath } from '../home/resolve.js';
import type { OpenRoute } from '../http/operator.js';
import type { Fetcher } from '../tunnel/check.js';
import { hostOf } from './port.js';

export const ADDRESS_CHECK_PREFIX = '/_cardea/operator-address/';
export const ADDRESS_CHECK_ROUTE = `${ADDRESS_CHECK_PREFIX}:id`;
const CHECK_FILE = 'operator-address-check.json';
const CHECK_TTL_MS = 60_000;
const DEFAULT_CHECK_TIMEOUT_MS = 15_000;
const RETRY_MS = 500;

interface PendingCheck {
  id: string;
  nonce: string;
  /** The host name the request must arrive with. */
  host: string;
  expiresAt: number;
}

function readPending(home: HomePath, now: number): PendingCheck | undefined {
  const text = readPrivateFile(home, CHECK_FILE);
  if (text === undefined) return undefined;
  try {
    const parsed = JSON.parse(text) as Partial<PendingCheck>;
    if (
      typeof parsed.id !== 'string' ||
      typeof parsed.nonce !== 'string' ||
      typeof parsed.host !== 'string' ||
      typeof parsed.expiresAt !== 'number' ||
      parsed.expiresAt <= now
    ) {
      return undefined;
    }
    return parsed as PendingCheck;
  } catch {
    return undefined;
  }
}

/** The host of the check in progress, if one is; the host guard lets it reach the check route only. */
export function pendingCheckHost(home: HomePath, now: number = Date.now()): string | undefined {
  return readPending(home, now)?.host;
}

const equal = (a: string, b: string): boolean =>
  Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** The nonce of check `id` when `host` is the address it is for; the check is used up either way it matches. */
export function takeNonce(home: HomePath, id: string, host: string, now: number = Date.now()): string | undefined {
  return withHomeLock(home, CHECK_FILE, () => {
    const pending = readPending(home, now);
    if (pending === undefined || !equal(pending.id, id) || pending.host !== host) return undefined;
    rmSync(join(home, CHECK_FILE), { force: true });
    return pending.nonce;
  });
}

/** The operator-listener route that answers a check, with why it needs no token. */
export function addressCheckMount(home: HomePath, clock: () => number = Date.now) {
  const openRoutes: readonly OpenRoute[] = [
    {
      url: ADDRESS_CHECK_ROUTE,
      reason:
        'the operator address check: answers a one-time nonce, written by a terminal process moments before, once, and only to its own address',
    },
  ];
  return {
    openRoutes,
    register(app: FastifyInstance) {
      app.get<{ Params: { id: string } }>(ADDRESS_CHECK_ROUTE, async (request, reply) => {
        const host = /^(\[[^\]]+\]|[^:]+)(?::\d+)?$/.exec(request.headers.host ?? '')?.[1]?.toLowerCase() ?? '';
        const nonce = takeNonce(home, request.params.id, host, clock());
        if (nonce === undefined) return reply.code(404).send({ error: 'not_found' });
        return reply.header('cache-control', 'no-store').send({ nonce });
      });
    },
  };
}

export type AddressCheck = { ok: true } | { ok: false; reason: string };

/**
 * Fetches a fresh nonce through `url` and compares it. Retried for a few seconds, since a new serve may
 * take a moment; the pending check is removed at the end whatever happened. Never throws.
 */
export async function checkAddress(
  home: HomePath,
  url: string,
  fetcher: Fetcher = fetch,
  opts: { timeoutMs?: number; now?: () => number } = {},
): Promise<AddressCheck> {
  const now = opts.now ?? Date.now;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;
  const pending: PendingCheck = {
    id: randomBytes(16).toString('hex'),
    nonce: randomBytes(24).toString('base64url'),
    host: hostOf(url),
    expiresAt: now() + CHECK_TTL_MS,
  };
  withHomeLock(home, CHECK_FILE, () => writePrivateFile(home, CHECK_FILE, JSON.stringify(pending)));
  const deadline = Date.now() + timeoutMs;
  let reason = 'no answer';
  try {
    for (;;) {
      try {
        const response = await fetcher(`${url.replace(/\/+$/, '')}${ADDRESS_CHECK_PREFIX}${pending.id}`, {
          signal: AbortSignal.timeout(Math.max(1, Math.min(5_000, deadline - Date.now()))),
        });
        const body = await response.text();
        if (response.status === 200) {
          const nonce = (JSON.parse(body) as { nonce?: unknown }).nonce;
          if (typeof nonce === 'string' && equal(nonce, pending.nonce)) return { ok: true };
          // The nonce is spent on the first answer, so a wrong one is final.
          return { ok: false, reason: 'the address answered, but not with the nonce of this operator listener' };
        }
        reason = `the address answered with status ${response.status}, not this operator listener`;
      } catch (error) {
        const name = error instanceof Error ? error.name : 'Error';
        reason = name === 'TimeoutError' || name === 'AbortError' ? 'no answer in time' : `the fetch failed (${name})`;
      }
      if (Date.now() + RETRY_MS >= deadline) return { ok: false, reason };
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  } finally {
    withHomeLock(home, CHECK_FILE, () => {
      const left = readPending(home, Number.NEGATIVE_INFINITY);
      if (left?.id === pending.id) rmSync(join(home, CHECK_FILE), { force: true });
    });
  }
}
