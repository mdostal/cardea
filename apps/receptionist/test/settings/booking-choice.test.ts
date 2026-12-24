import { describe, expect, it } from 'vitest';
import { settingsShowOperation } from '../../src/operations/ops/settings.js';

// PANT-3419 / UI.80: the browser never names the booking key, so settings.show says which row it is.
const ctxWith = (settings: { setting: string; value: string | number | boolean }[]) =>
  ({
    home: '/nowhere',
    via: 'api',
    services: {
      showSettings: async () => ({ ok: true, receptionist: 'front-desk', revision: 1, settings, adapters: [] }),
    },
  }) as never;

describe('settings.show names the booking choice', () => {
  it('reports booking_choice when the receptionist has the booking setting', async () => {
    const out = await settingsShowOperation.handler(
      ctxWith([
        { setting: 'level', value: 'screening' },
        { setting: 'booking.mode', value: 'hold' },
      ]),
      { slug: 'front-desk' as never },
    );
    expect(out.booking_choice).toEqual({ setting: 'booking.mode', value: 'hold' });
    expect(settingsShowOperation.output.parse(out)).toEqual(out);
  });

  it('leaves it out when there is no booking setting', async () => {
    const out = await settingsShowOperation.handler(ctxWith([{ setting: 'level', value: 'screening' }]), {
      slug: 'front-desk' as never,
    });
    expect(out).not.toHaveProperty('booking_choice');
  });
});
