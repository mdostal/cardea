// The host conformance suite (PANT-3029): the one suite every server provider must pass behind the
// `host` contract. Prices are read from the provider at call time, a changed price stops a rental
// before anything is bought, and neither the token nor a provider body reaches an error message.

import type { Secret } from '@cardea/conversation';
import { defineConformance, type Harness } from '@cardea/conversation/testing';
import type { expect } from 'vitest';
import type { HostAdapter } from '../../src/contracts/host.js';

/** One provider over its fake API, as the suite drives it. */
export interface HostFixture {
  id: string;
  host: HostAdapter;
  token: Secret;
  region: string;
  /** A region the provider does not serve. */
  badRegion: string;
  /** A confirmation the provider needs to finish a release, when it asks for one. */
  confirmation?: Secret;
  /** The provider changes the price of the quoted plan. */
  drift(): void;
  /** Every later provider call fails with the token in its body. */
  fail(): void;
  /** Whether anything has been bought. */
  spent(): boolean;
  /** Whether the rented server has been released for good. */
  released(): boolean;
}

async function rejection(run: () => Promise<unknown>): Promise<Error | undefined> {
  try {
    await run();
  } catch (error) {
    return error as Error;
  }
  return undefined;
}

export const hostConformance = defineConformance('host', (adapter, h: Harness<typeof expect>) => {
  const fixture = async () => (await adapter()) as HostFixture;

  h.it('quote names the provider, plan and region with a monthly USD price', async () => {
    const f = await fixture();
    const offer = await f.host.quote(f.region, f.token);
    h.expect(offer.provider).toBe(f.id);
    h.expect(offer.region).toBe(f.region);
    h.expect(offer.plan.length).toBeGreaterThan(0);
    h.expect(offer.monthlyUsd).toMatch(/^\d{1,5}\.\d{2}$/);
    h.expect(Number(offer.monthlyUsd)).toBeGreaterThan(0);
    h.expect(f.spent()).toBe(false);
  });

  h.it('list, when offered, holds the quoted offer', async () => {
    const f = await fixture();
    if (!f.host.list) return;
    const offers = await f.host.list(f.token);
    h.expect(offers).toContainEqual(await f.host.quote(f.region, f.token));
    for (const offer of offers) h.expect(offer.provider).toBe(f.id);
  });

  h.it('quote refuses a region the provider does not serve', async () => {
    const f = await fixture();
    h.expect(await rejection(() => f.host.quote(f.badRegion, f.token))).toBeInstanceOf(Error);
  });

  h.it('the price is read from the provider on every quote', async () => {
    const f = await fixture();
    const before = await f.host.quote(f.region, f.token);
    f.drift();
    const after = await f.host.quote(f.region, f.token);
    h.expect(after.plan).toBe(before.plan);
    h.expect(after.monthlyUsd).not.toBe(before.monthlyUsd);
  });

  h.it('rent refuses an offer whose price changed and buys nothing', async () => {
    const f = await fixture();
    const offer = await f.host.quote(f.region, f.token);
    f.drift();
    const error = await rejection(() => f.host.rent(offer, f.token));
    h.expect(error?.message).toContain('Offer changed');
    h.expect(f.spent()).toBe(false);
  });

  h.it('rent at the quoted price returns an order and a service that inspect reads', async () => {
    const f = await fixture();
    const rented = await f.host.rent(await f.host.quote(f.region, f.token), f.token);
    h.expect(f.spent()).toBe(true);
    h.expect(Number.isInteger(rented.order)).toBe(true);
    if (!rented.service) throw new Error('no service');
    const seen = await f.host.inspect(rented.service, f.token);
    h.expect(seen.service).toBe(rented.service);
    h.expect(seen.state).toMatch(/^[a-zA-Z_-]+$/);
  });

  h.it('release ends the rented server', async () => {
    const f = await fixture();
    const { service } = await f.host.rent(await f.host.quote(f.region, f.token), f.token);
    if (!service) throw new Error('no service');
    const first = await f.host.release(service, f.token);
    const final = f.confirmation ? await f.host.release(service, f.token, f.confirmation) : first;
    h.expect(['requested', 'confirmed']).toContain(first);
    h.expect(final).toBe('confirmed');
    h.expect(f.released()).toBe(true);
  });

  h.it('inspect and release refuse a malformed service before calling the provider', async () => {
    const f = await fixture();
    f.fail();
    for (const service of ['../etc', 'x/../../y', '']) {
      h.expect((await rejection(() => f.host.inspect(service, f.token)))?.message ?? '').not.toContain('HTTP');
      h.expect((await rejection(() => f.host.release(service, f.token)))?.message ?? '').not.toContain('HTTP');
    }
    h.expect(f.released()).toBe(false);
  });

  h.it('a provider failure names no token and no response body', async () => {
    const f = await fixture();
    f.fail();
    const error = await rejection(() => f.host.quote(f.region, f.token));
    h.expect(error).toBeInstanceOf(Error);
    h.expect(error?.message).not.toContain(f.token.reveal());
    h.expect(error?.message).not.toContain('{');
  });
});
