// J3.109: a paid third party hears the meeting, so a person is told that and agrees before a key is
// asked for, and the joiner is added only once the key works and the service can reach Cardea.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACKNOWLEDGE, HOSTED_SECRETS, MEET_HOSTED_ID } from '../../src/adapters/channel/meet-hosted/settings.js';
import { meetingsOf, type SettingsDocument } from '../../src/settings/schema.js';
import { receptionistSettings } from '../../src/settings/service.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { accountHolder, type HostedHome, hostedHome } from '../meetings/hosted-rig.js';
import { slug } from '../store/fixtures.js';
import { readSecretsEnv } from '../support/adapter-home.js';
import { HOSTED_KEY, SERVICE_MARKER } from '../support/fake-hosted-bot.js';
import { SLUG } from '../support/fake-providers.js';

let h: HostedHome | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.close();
  h = undefined;
});

const joiners = async (home: HostedHome) => {
  const stored = await receptionistSettings(home.home, slug(SLUG));
  if (!stored.ok) throw new Error(stored.reason);
  return meetingsOf(stored.settings.document as SettingsDocument).joiners;
};
const SECRETS = Object.values(HOSTED_SECRETS).map((name) => `secret:${name}`);

describe('setting up the hosted bot (J3.109)', () => {
  it('the operator is told who will hear the meeting', async () => {
    h = await hostedHome();
    const input = { slug: SLUG, adapter: MEET_HOSTED_ID, settings: { region: 'eu-central-1' } };
    const asked = await h.api('meetings.joiners.add', input);
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const id = asked.body.data.pending_approval.id as string;
    const viaMcp = await h.mcp.callTool('meetings.joiners.add', input);
    expect(viaMcp.content[0]?.text).toContain(id);
    expect(await joiners(h)).toEqual([]);
    expect(h.bot.requests).toEqual([]);

    const person = accountHolder();
    const approved = await h.run(['approve', id], person);
    expect(approved.err).toBe('');
    expect(await joiners(h)).toEqual([{ id: MEET_HOSTED_ID, settings: { region: 'eu-central-1' } }]);
    for (const told of ['A third party will hear the meeting', 'charges', 'whsec_', 'English only']) {
      expect(approved.out, told).toContain(told);
    }
    // Agreed to before either secret is asked for.
    const agreed = person.questions.findIndex((question) => question.startsWith(ACKNOWLEDGE));
    expect(agreed).toBeGreaterThanOrEqual(0);
    expect(person.questions.filter((question) => question.startsWith('secret:'))).toEqual(SECRETS);
    expect(person.questions.indexOf(SECRETS[0] as string)).toBeGreaterThan(agreed);
    // The key was tested, and no bot was sent anywhere.
    expect(h.bot.requests.map(({ method, path }) => [method, path])).toEqual([['GET', '/bot/']]);
    expect(approved.out).not.toContain(HOSTED_KEY);
  });

  it('whoever does not agree is asked for no key', async () => {
    h = await hostedHome();
    const person = accountHolder({ agrees: 'no' });
    const run = await h.addHosted(person);
    expect(run.exitCode).toBe(1);
    expect(run.err).toContain('nothing changed');
    expect(person.questions.filter((question) => question.startsWith('secret:'))).toEqual([]);
    expect(await joiners(h)).toEqual([]);
  });

  it('what has to be there is looked for before the key is asked for', async () => {
    h = await hostedHome({ ready: false });
    const refused = async (home: HostedHome) => {
      const person = accountHolder();
      const run = await home.addHosted(person);
      expect(run.exitCode).toBe(1);
      expect(person.questions.filter((question) => question.startsWith('secret:'))).toEqual([]);
      expect(await joiners(home)).toEqual([]);
      return run.err;
    };
    expect(await refused(h)).toContain(`cardea settings wizard ${SLUG} tts`);
    await h.giveVoice();
    expect(await refused(h)).toContain('no public address');
    await h.publish();
    h.bot.publicUp = false;
    expect(await refused(h)).toContain('does not answer at its public address');
    h.bot.publicUp = true;
    expect((await h.addHosted()).err).toBe('');
    expect(await joiners(h)).toHaveLength(1);
  });

  it('a key or a signing secret that is not one adds nothing and is not kept', async () => {
    h = await hostedHome();
    const before = readSecretsEnv(h.home);
    const wrongKey = await h.addHosted(accountHolder({ key: 'not-the-key' }));
    expect(wrongKey.err).toContain('does not take this key in the region us-west-2');
    const wrongSecret = await h.addHosted(accountHolder({ signing: 'not-a-signing-secret' }));
    expect(wrongSecret.err).toContain('whsec_');
    h.bot.up = false;
    const down = await h.addHosted();
    expect(down.err).toContain('did not answer the test of the key');
    expect(`${wrongKey.err}${wrongSecret.err}${down.err}`).not.toContain(SERVICE_MARKER);
    expect(await joiners(h)).toEqual([]);
    expect(readSecretsEnv(h.home)).toBe(before);
  });

  it('the doctor looks at what it can see from here, and asks nobody', async () => {
    h = await hostedHome();
    await h.addHosted();
    const asked = h.bot.requests.length;
    const findings = async (home: HostedHome) =>
      (await home.services.doctor(home.home)).filter(({ message }) => message.startsWith(`${SLUG} ${MEET_HOSTED_ID}`));
    expect(await findings(h)).toEqual([
      { level: 'ok', message: `${SLUG} ${MEET_HOSTED_ID}: its key is stored and Cardea has a public address.` },
    ]);
    expect(h.bot.requests).toHaveLength(asked);
    const system = await openSystemStore(h.home);
    await system.setInstallSetting('public_base_url', 'http://127.0.0.1:1', {});
    await system.close();
    expect(await findings(h)).toEqual([
      { level: 'warn', message: expect.stringContaining('no public address'), fix: expect.any(String) },
    ]);
  });

  it('the tunnel is started for it, with no phone', async () => {
    h = await hostedHome();
    const system = await openSystemStore(h.home);
    await system.setInstallSetting('tunnel.provider', 'cloudflared', {});
    await system.close();
    const without = await h.open();
    expect(h.tunnel.starts).toEqual([]);
    await without.close();
    await h.addHosted();
    const service = await h.open();
    expect(h.tunnel.starts).toHaveLength(1);
    await service.close();
  }, 60_000);
});
