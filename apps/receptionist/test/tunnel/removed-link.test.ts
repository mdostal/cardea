// An install from before 0.1.3 that is still set to the free changing link (D264, PANT-4975). The link is not
// part of Cardea any more. Such an install is told so wherever it looks, nothing is sent to the address of its
// last start, and the stored pair stays consistent once a fixed address is chosen.
import { afterEach, describe, expect, it } from 'vitest';
import { lines } from '../../src/phone/lines.js';
import { readInstallSetting } from '../../src/phone/stored.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { LINK_REMOVED, REMOVED_PROVIDER } from '../../src/tunnel/port.js';
import { runPhoneEffects } from '../../src/wizard/actions.js';
import type { PhoneIntent } from '../../src/wizard/steps/phone.js';
import { freePorts } from '../support/fake-livekit.js';
import { type FakeInstall, fakeInstall, SLUG } from '../support/fake-providers.js';
import { asLeftByTheChangingLink, OLD_LINK_ADDRESS } from '../support/old-link.js';

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

describe('an install still set to the changing link of versions before 0.1.3', () => {
  it('is told at start, on its number, by doctor, by both status commands and when a number is bound', async () => {
    install = fakeInstall({ env: { CARDEA_PORT: String(await freePorts(1)) } });
    const h = install;
    expect((await h.run(['init', '--answers', h.answersFile()])).exitCode).toBe(0);
    await asLeftByTheChangingLink(h.home);
    // The address of the last start leads nowhere and is handed to no reader.
    expect(await readInstallSetting(h.home, 'public_base_url')).toBeUndefined();
    expect(await readInstallSetting(h.home, 'tunnel.provider')).toBe(REMOVED_PROVIDER);

    const sent = h.twilio.calls('incoming.update').length;
    expect((await h.run(['start'])).exitCode).toBe(0);
    expect(h.logged()).toContain(LINK_REMOVED);
    expect((await lines(h.home))[0]).toMatchObject({ bound: 0, problem: LINK_REMOVED });
    // The phone company was not given the old address, nor any other.
    expect(h.twilio.calls('incoming.update')).toHaveLength(sent);
    expect(JSON.stringify(h.twilio.calls('incoming.update'))).not.toContain(OLD_LINK_ADDRESS);

    const doctor = await h.run(['doctor']);
    expect(doctor.exitCode).not.toBe(0);
    expect(doctor.out + doctor.err).toContain(LINK_REMOVED);
    for (const argv of [
      ['public-address', 'show'],
      ['tunnel', 'status'],
    ]) {
      const shown = await h.run(argv);
      expect(shown.out + shown.err, argv.join(' ')).toContain(LINK_REMOVED);
    }
    const bound = await h.run(['numbers', 'bind', SLUG], { confirm: true, isTerminal: true });
    expect(bound.exitCode).not.toBe(0);
    expect(bound.out + bound.err).toContain(LINK_REMOVED);
    expect(h.twilio.calls('incoming.update')).toHaveLength(sent);
  }, 60_000);

  it('drops the address of the last start when a fixed choice is stored, and takes an own address as the choice', async () => {
    install = fakeInstall();
    const h = install;
    expect((await h.run(['init', '--answers', h.answersFile()])).exitCode).toBe(0);
    const stored = async () => {
      const system = await openSystemStore(h.home);
      try {
        const all = await system.installSettings();
        return { provider: all['tunnel.provider'], address: all.public_base_url };
      } finally {
        await system.close();
      }
    };
    const set = async (key: string, value: string) => {
      const system = await openSystemStore(h.home);
      try {
        await system.setInstallSetting(key, value, {});
      } finally {
        await system.close();
      }
    };

    await asLeftByTheChangingLink(h.home);
    await set('tunnel.provider', 'tailscale');
    // Not hidden now, but gone: the free fixed address is published at the next start, and nothing points at the old one.
    expect(await stored()).toEqual({ provider: 'tailscale', address: undefined });

    await asLeftByTheChangingLink(h.home);
    await set('public_base_url', 'https://desk.example.test');
    expect(await stored()).toEqual({ provider: 'own_url', address: 'https://desk.example.test' });

    // The same address as the old one, given on purpose, is an own address too.
    await asLeftByTheChangingLink(h.home);
    await set('public_base_url', OLD_LINK_ADDRESS);
    expect(await stored()).toEqual({ provider: 'own_url', address: OLD_LINK_ADDRESS });
  }, 60_000);

  it('a phone setup stored by such a version writes nothing, then goes on with the fixed choice made since', async () => {
    const intent = {
      number: { choice: 'skip', buy: 'named' },
      publicAddress: { provider: REMOVED_PROVIDER },
    } as unknown as PhoneIntent;
    const wrote: string[] = [];
    const deps = (now: string) => ({
      stored: {},
      receptionistId: 'r1',
      bindings: { bindRoute: async () => undefined as never },
      install: {
        get: async (key: string) => (key === 'tunnel.provider' ? now : undefined),
        set: async (key: string) => {
          wrote.push(key);
        },
      },
      saveNumber: async () => undefined,
    });
    expect(await runPhoneEffects(deps(REMOVED_PROVIDER), intent)).toMatchObject({ ok: false, reason: LINK_REMOVED });
    const after = await runPhoneEffects(deps('tailscale'), intent);
    expect(after.ok).toBe(true);
    expect(after.lines.join(' ')).toContain('the free fixed address chosen since is kept');
    expect(wrote).toEqual([]);
  });
});
