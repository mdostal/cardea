import { Secret } from '@cardea/conversation';
import { expect, it } from 'vitest';
import { gmailDescriptor } from '../../../../src/adapters/channel/gmail/descriptor.js';
import { GMAIL, GMAIL_GRANT, grantGmail } from '../../../../src/adapters/channel/gmail/settings.js';
import { createChannelsServices } from '../../../../src/core/channels-services.js';
import { CLI, settingsHome } from '../../../settings/helpers.js';
import { slug } from '../../../store/fixtures.js';
import { settings } from '../../../support/fake-gmail.js';
import { fakeGoogle } from '../../../support/fake-google-calendar.js';

it('S6.25 asks for only read and compose and stores the grant solely in receptionist secrets', async ({
  onTestFinished,
}) => {
  const h = await settingsHome();
  const google = await fakeGoogle();
  onTestFinished(() => google.close());
  google.scope = 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose';
  let asked = '';
  const service = createChannelsServices({
    registry: h.mechanism.registry,
    settings: h.service,
    open: (home) => h.mechanism.open(home),
    gmailGrant: (config, secrets) =>
      grantGmail(
        config,
        secrets,
        (address) => {
          asked = new URL(address).searchParams.get('scope') ?? '';
          void google.sayYes(address);
        },
        { fetchImpl: google.fetchImpl },
      ),
  });
  expect(service.secretFields(GMAIL).map((f) => f.name)).toEqual(['CLIENT_SECRET']);
  expect(service.connectHelp(GMAIL)).toContain('model provider reads');
  const input = {
    slug: slug('studio'),
    adapter: GMAIL,
    settings,
    secrets: new Map([['CLIENT_SECRET', Secret.of(google.clientSecret)]]),
  };
  expect((await service.connect(h.home, input, { ...CLI, via: 'api' })).ok).toBe(false);
  expect(asked).toBe('');
  const result = await service.connect(h.home, input, { ...CLI, confirmedVia: 'prompt' });
  expect(asked).toBe(google.scope);
  expect(result).toMatchObject({ ok: true, changed: true });
  const runtime = h.mechanism.open(h.home);
  onTestFinished(() => runtime.close());
  expect((await runtime.access.secretsFor('studio', gmailDescriptor).get(GMAIL_GRANT))?.reveal()).toBe(
    google.refreshToken,
  );
  const publicData = JSON.stringify([result, await h.stored('studio'), await h.audit('studio')]);
  for (const key of [google.refreshToken, google.clientSecret]) expect(publicData).not.toContain(key);
});
