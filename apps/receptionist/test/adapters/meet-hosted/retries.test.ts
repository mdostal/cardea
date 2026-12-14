// J3.108: a service with trouble is asked a few times more, each time later, and then given up on.
import { describe, expect, it } from 'vitest';
import { CREATE_DELAYS_MS } from '../../../src/adapters/channel/meet-hosted/joiner.js';
import { type CreateFault, SERVICE_MARKER } from '../../support/fake-hosted-bot.js';
import { hostedRig } from './rig.js';

const creates = (rig: ReturnType<typeof hostedRig>) => rig.service.to('POST', '/bot/');

describe('a service with trouble (J3.108)', () => {
  it('bounded retries', async () => {
    expect([...CREATE_DELAYS_MS].sort((a, b) => a - b)).toEqual(CREATE_DELAYS_MS);
    for (const fault of [500, 503, 429, 507, 'silent'] as CreateFault[]) {
      const rig = hostedRig();
      rig.service.faults = Array.from({ length: 10 }, () => fault);
      const joining = rig.join();
      await rig.pass(120_000);
      const result = await joining;
      expect(result, String(fault)).toEqual({ state: 'failed', reason: 'provider_error' });
      expect(JSON.stringify(result)).not.toContain(SERVICE_MARKER);
      expect(creates(rig)).toHaveLength(CREATE_DELAYS_MS.length + 1);
      // The same request each time, so that the service can tell.
      expect(new Set(creates(rig).map(({ headers }) => headers['idempotency-key'])).size).toBe(1);
    }
  });

  it('a passing trouble is got over', async () => {
    const rig = hostedRig();
    rig.service.faults = [503, 'lost'];
    const joining = rig.join();
    await rig.pass(6_000);
    expect((await joining).state).toBe('joined');
    expect(rig.service.bots).toHaveLength(1);
  });

  it('waits as long as the service asks, within reason', async () => {
    const rig = hostedRig();
    rig.service.faults = [
      { status: 429, retryAfter: '8' },
      { status: 429, retryAfter: '86400' },
    ];
    const joining = rig.join();
    await rig.pass(7_000);
    expect(creates(rig)).toHaveLength(1);
    await rig.pass(2_000);
    expect(creates(rig)).toHaveLength(2);
    await rig.pass(16_000);
    expect((await joining).state).toBe('joined');
  });

  it('a key that is refused, or a request it will not take, is not tried again', async () => {
    for (const status of [401, 403, 400]) {
      const rig = hostedRig();
      rig.service.faults = [status];
      expect(await rig.join()).toEqual({ state: 'failed', reason: 'provider_error' });
      expect(creates(rig)).toHaveLength(1);
    }
  });

  it('a service that cannot be reached lets the next way in try', async () => {
    const rig = hostedRig();
    rig.service.up = false;
    const joining = rig.join();
    await rig.pass(20_000);
    expect(await joining).toEqual({ state: 'failed', reason: 'unreachable' });
  });
});
