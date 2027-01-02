// PANT-3025: the SIP trunk is chosen as the carrier from answers. One answer sets the SIP channel, its numbers
// and the LiveKit voice runtime; the trunk credentials go to the secret store only; nothing is bought and no
// public address is asked for.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { type FakeInstall, fakeInstall, NO_PHONE } from '../support/fake-providers.js';

const PASSWORD = 'sip-password-sentinel-7f3a';
let h: FakeInstall | undefined;

afterEach(async () => {
  await h?.close();
  h = undefined;
});

function sipAnswers(install: FakeInstall, overrides: Record<string, string | boolean | undefined> = {}): string {
  writeFileSync(join(install.scratch, 'sip.user'), 'example-user', { mode: 0o600 });
  writeFileSync(join(install.scratch, 'sip.pass'), PASSWORD, { mode: 0o600 });
  return install.answersFile({
    ...NO_PHONE,
    'reach.phone': true,
    'reach.carrier': 'sip-trunk',
    'channel.phone-sip.carrier': 'flowroute',
    'channel.phone-sip.trunk_host': 'sip.example.com',
    'channel.phone-sip.numbers': '+13125550100, +13125550104',
    'channel.phone-sip.transport': 'udp',
    'channel.phone-sip.forward_mode': 'bridge',
    'channel.phone-sip.SIP_USERNAME_FILE': join(install.scratch, 'sip.user'),
    'channel.phone-sip.SIP_PASSWORD_FILE': join(install.scratch, 'sip.pass'),
    'screening.greeting': 'Welcome to our studio.',
    ...overrides,
  });
}

it('sets up a SIP trunk receptionist on the LiveKit runtime with the credentials only in the secret store', async () => {
  h = fakeInstall();
  const init = await h.run(['init', '--answers', sipAnswers(h)]);
  expect(init.err).toBe('');
  expect(init.out).toContain('receptionist: studio');

  const doctor = (await h.run(['doctor'])).out;
  expect(doctor).toContain('channel.phone-sip: SIP trunk credentials are set');
  expect(doctor).toContain('numbers.sip-trunk');
  expect(doctor).toContain('voice_runtime.livekit');

  const shown = (await h.run(['settings', 'show', 'studio'])).out;
  expect(shown).toContain('sip.example.com');
  expect(shown).toContain('+13125550104');
  expect(h.printed()).not.toContain(PASSWORD);
  expect(h.outbound).toEqual([]);
});

it('refuses numbers that are not +E.164 and creates nothing', async () => {
  h = fakeInstall();
  const init = await h.run(['init', '--answers', sipAnswers(h, { 'channel.phone-sip.numbers': '555 0100' })]);
  expect(init.err).toContain('+E.164');
  expect((await h.run(['receptionist', 'list'])).out).not.toContain('studio');
});
