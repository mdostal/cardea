// The RDAP domain lookup (PANT-2942, S13.7): when a sender's domain was registered, read from the
// public RDAP bootstrap service. Only the domain name leaves the machine; no key is needed. Answers
// are cached, a failure is never cached for long, and every failure is `failed` (never a throw), so
// triage holds the message for the operator instead of guessing. Tests pass a fake `fetch`.
import { z } from 'zod';
import type { DomainAge, DomainLookup } from '../../contracts/domain-lookup.js';

/** The public RDAP bootstrap service: it redirects to the registry that holds the domain. */
export const RDAP_BASE_URL = 'https://rdap.org/domain/';

/** How long a found registration date is kept. */
export const RDAP_CACHE_MS = 24 * 60 * 60 * 1000;
/** How long a failed lookup is remembered, so a burst of mail from one domain asks once. */
export const RDAP_FAILURE_CACHE_MS = 5 * 60 * 1000;
export const RDAP_TIMEOUT_MS = 4000;
/** The largest answer read, in bytes. */
export const RDAP_MAX_BYTES = 256 * 1024;
const CACHE_MAX = 2048;

const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const RdapAnswer = z.object({
  events: z.array(z.object({ eventAction: z.string(), eventDate: z.string() })).optional(),
});

export interface RdapOptions {
  fetch?: typeof globalThis.fetch;
  baseUrl?: string;
  timeoutMs?: number;
  now?: () => number;
}

/** Reads the registration date of `domain` from an RDAP answer, or undefined. */
export function registrationDate(answer: unknown): string | undefined {
  const parsed = RdapAnswer.safeParse(answer);
  if (!parsed.success) return undefined;
  const event = parsed.data.events?.find((e) => e.eventAction.toLowerCase() === 'registration');
  if (!event) return undefined;
  const at = Date.parse(event.eventDate);
  return Number.isNaN(at) ? undefined : new Date(at).toISOString();
}

export function rdapDomainLookup(opts: RdapOptions = {}): DomainLookup {
  const doFetch = opts.fetch ?? globalThis.fetch;
  const base = opts.baseUrl ?? RDAP_BASE_URL;
  const timeoutMs = opts.timeoutMs ?? RDAP_TIMEOUT_MS;
  const now = opts.now ?? Date.now;
  const cache = new Map<string, { until: number; age: DomainAge }>();

  async function ask(domain: string): Promise<DomainAge> {
    let response: Response;
    try {
      response = await doFetch(base + encodeURIComponent(domain), {
        headers: { Accept: 'application/rdap+json, application/json' },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      return { kind: 'failed', reason: 'unreachable' };
    }
    if (response.status === 404) return { kind: 'failed', reason: 'not_found' };
    if (response.status !== 200) return { kind: 'failed', reason: 'unreachable' };
    try {
      const text = await response.text();
      if (text.length > RDAP_MAX_BYTES) return { kind: 'failed', reason: 'invalid_answer' };
      const registeredAt = registrationDate(JSON.parse(text));
      return registeredAt ? { kind: 'found', registeredAt } : { kind: 'failed', reason: 'invalid_answer' };
    } catch {
      return { kind: 'failed', reason: 'invalid_answer' };
    }
  }

  return Object.freeze({
    id: 'domain_lookup.rdap',
    async registered(input: string): Promise<DomainAge> {
      const domain = input.trim().toLowerCase();
      if (!DOMAIN.test(domain)) return { kind: 'failed', reason: 'invalid_answer' };
      const cached = cache.get(domain);
      if (cached && cached.until > now()) return cached.age;
      const age = await ask(domain);
      if (cache.size >= CACHE_MAX) cache.clear();
      cache.set(domain, { until: now() + (age.kind === 'found' ? RDAP_CACHE_MS : RDAP_FAILURE_CACHE_MS), age });
      return age;
    },
  });
}
