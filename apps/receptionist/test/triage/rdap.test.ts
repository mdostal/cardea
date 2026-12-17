// PANT-2942: the RDAP domain lookup adapter over a fake `fetch`. It reads the registration event,
// caches answers, keeps failures short, and turns every failure into `failed`, never a throw.
import { describe, expect, it } from 'vitest';
import {
  RDAP_CACHE_MS,
  RDAP_FAILURE_CACHE_MS,
  rdapDomainLookup,
  registrationDate,
} from '../../src/adapters/domain-lookup/rdap.js';

function fakeFetch(answer: (url: string) => Response | Error) {
  const urls: string[] = [];
  const fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    const out = answer(url);
    if (out instanceof Error) throw out;
    return out;
  }) as typeof globalThis.fetch;
  return { fetch, urls };
}

const rdapAnswer = (date: string) =>
  new Response(
    JSON.stringify({
      objectClassName: 'domain',
      ldhName: 'NORTHBRIDGE-PARTNERS.EXAMPLE',
      events: [
        { eventAction: 'last changed', eventDate: '2026-12-10T00:00:00Z' },
        { eventAction: 'registration', eventDate: date },
      ],
    }),
    { status: 200, headers: { 'content-type': 'application/rdap+json' } },
  );

describe('rdap domain lookup', () => {
  it('reads the registration date and caches it for a day', async () => {
    let now = 1_000_000;
    const f = fakeFetch(() => rdapAnswer('2026-12-09T08:00:00Z'));
    const lookup = rdapDomainLookup({ fetch: f.fetch, now: () => now, baseUrl: 'https://rdap.invalid/domain/' });
    expect(lookup.id).toBe('domain_lookup.rdap');
    expect(await lookup.registered('Northbridge-Partners.example')).toEqual({
      kind: 'found',
      registeredAt: '2026-12-09T08:00:00.000Z',
    });
    expect(f.urls).toEqual(['https://rdap.invalid/domain/northbridge-partners.example']);
    now += RDAP_CACHE_MS - 1;
    await lookup.registered('northbridge-partners.example');
    expect(f.urls).toHaveLength(1);
    now += 2;
    await lookup.registered('northbridge-partners.example');
    expect(f.urls).toHaveLength(2);
  });

  it('turns network errors, other statuses and bad answers into failed, and retries them soon', async () => {
    let now = 0;
    let mode: 'throw' | '404' | '500' | 'junk' | 'no-event' = 'throw';
    const f = fakeFetch(() => {
      if (mode === 'throw') return new TypeError('fetch failed');
      if (mode === '404') return new Response('{}', { status: 404 });
      if (mode === '500') return new Response('{}', { status: 500 });
      if (mode === 'junk') return new Response('not json', { status: 200 });
      return new Response(JSON.stringify({ events: [{ eventAction: 'expiration', eventDate: '2030-01-01' }] }));
    });
    const lookup = rdapDomainLookup({ fetch: f.fetch, now: () => now });
    const cases = [
      ['throw', 'unreachable'],
      ['404', 'not_found'],
      ['500', 'unreachable'],
      ['junk', 'invalid_answer'],
      ['no-event', 'invalid_answer'],
    ] as const;
    for (const [m, reason] of cases) {
      mode = m;
      now += RDAP_FAILURE_CACHE_MS + 1;
      expect(await lookup.registered('hireventure.example'), m).toEqual({ kind: 'failed', reason });
    }
    expect(f.urls).toHaveLength(cases.length);
  });

  it('never asks about something that is not a domain', async () => {
    const f = fakeFetch(() => rdapAnswer('2020-01-01T00:00:00Z'));
    const lookup = rdapDomainLookup({ fetch: f.fetch });
    for (const bad of ['', 'localhost', 'a b.example', '../etc/passwd', `${'x'.repeat(300)}.example`]) {
      expect(await lookup.registered(bad)).toEqual({ kind: 'failed', reason: 'invalid_answer' });
    }
    expect(f.urls).toEqual([]);
  });

  it('parses only a registration event with a real date', () => {
    expect(registrationDate({ events: [{ eventAction: 'Registration', eventDate: '2024-05-01' }] })).toBe(
      '2024-05-01T00:00:00.000Z',
    );
    expect(registrationDate({ events: [{ eventAction: 'registration', eventDate: 'soon' }] })).toBeUndefined();
    expect(registrationDate('nope')).toBeUndefined();
  });
});
