// PANT-2522: a text channel is `running` only while it is connected to its platform. A token of the right
// shape that the platform refuses is accepted at the terminal, so the first thing an operator sees of it is
// the state of the channel: in the CLI, which is another process than the service, and over the API.
import { afterEach, describe, expect, it } from 'vitest';
import { runningService } from '../../src/home/run-file.js';
import {
  type ChannelsInstall,
  channelsInstall,
  DISCORD,
  PLATFORM_SECRETS,
  personFor,
  SLACK,
  SLUG,
  slackAccount,
  TELEGRAM,
  TYPED,
  until,
} from '../acceptance/channels-rig.js';

let c: ChannelsInstall | undefined;
afterEach(async () => {
  await c?.close();
  c = undefined;
});

interface Row {
  adapter: string;
  state: string;
  reason?: string | null;
}

describe('the state of a text channel (PANT-2522)', () => {
  it.each([
    [SLACK, 'slack'],
    [TELEGRAM, 'telegram'],
    [DISCORD, 'discord'],
  ] as const)('%s is connecting, with the reason, until the platform takes it', async (adapter, platform) => {
    c = await channelsInstall();
    const i = c;
    const far = i.platforms()[platform];
    // What a platform may well do: repeat the token it refuses.
    far.refuse(new Error(`invalid_auth\nfor ${TYPED[adapter].BOT_TOKEN}`));
    await i.must(['channels', 'connect', SLUG, adapter], personFor(adapter));

    const over = async () => (await i.listed())[0] as Row;
    await until(async () => (await over())?.reason?.includes('invalid_auth') === true);
    expect(await over()).toMatchObject({ adapter, state: 'connecting' });

    // The same from the command, as a person reads it, and in the two that look at everything.
    expect(runningService(i.h.home)).toBeDefined();
    const listed = JSON.parse((await i.must(['channels', 'list', SLUG, '--json'])).out) as { channels: Row[] };
    expect(listed.channels).toMatchObject([
      { adapter, state: 'connecting', reason: expect.stringContaining('invalid_auth') },
    ]);
    const status = (await i.must(['status', '--json'])).out;
    expect(status).toMatch(/"connecting"/);
    const doctor = await i.h.run(['doctor', '--json']);
    const said = (JSON.parse(doctor.out) as { level: string; message: string; fix?: string }[]).find(
      ({ message }) => message.includes(adapter) && message.includes('still trying'),
    );
    expect(said).toMatchObject({
      level: 'warn',
      fix: expect.stringContaining(`channels disconnect ${SLUG} ${adapter}`),
    });
    for (const text of [JSON.stringify(listed), status, doctor.out, i.h.logged()]) {
      for (const secret of PLATFORM_SECRETS) expect(text).not.toContain(secret);
    }

    // The platform takes it: nothing has to be restarted.
    far.refuse();
    await until(async () => (await over()).state === 'running');
    expect((await over()).reason ?? null).toBeNull();
    expect((await i.must(['channels', 'list', SLUG])).out).toContain('running');
  });

  it('is connecting again after a drop, and the command says not_started once the service is gone', async () => {
    c = await channelsInstall();
    const i = c;
    await i.connect(SLACK);
    const { slack } = i.platforms();
    slack.refuse(new Error('socket refused'));
    slack.dropSocket();
    await until(async () => (await i.listed())[0]?.state === 'connecting');
    slack.refuse();
    await until(async () => (await i.listed())[0]?.state === 'running');
    await i.serveGuests(SLACK);
    expect(await i.write(slackAccount(), 'Hello again.')).not.toBe('');

    await i.h.started[0]?.close();
    const listed = JSON.parse((await i.must(['channels', 'list', SLUG, '--json'])).out) as { channels: Row[] };
    expect(listed.channels).toMatchObject([{ adapter: SLACK, state: 'not_started' }]);
  });
});
