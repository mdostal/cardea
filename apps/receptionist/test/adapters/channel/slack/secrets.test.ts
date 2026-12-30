// C4.42: Tokens and signing secret never appear in logs, events, records or error messages.
import { describe, expect, it } from 'vitest';
import { slackChannelDescriptor } from '../../../../src/adapters/channel/slack/descriptor.js';
import { SLACK_SECRETS } from '../../../../src/adapters/channel/slack/settings.js';
import { FakeSlackHarness, fakeAppToken, fakeBotToken } from '../../../support/fake-slack.js';
import { openGate, post } from '../../../support/permits.js';
import { flushTicks, memoryScope, scriptedHost } from './_helpers.js';

describe('channel.slack secrets isolation', () => {
  it('tokens never leave the secret store', async () => {
    const botToken = fakeBotToken('super-secret-bot-99999');
    const appToken = fakeAppToken('super-secret-app-88888');
    const signingSecret = 'supersecretsigningkey77777777777';
    const noticeDest = 'C0SECRET99';
    const secrets = [botToken, appToken, signingSecret];

    const capturedErrors: string[] = [];

    // 1. Injected connect error containing appToken
    const fakeConnectErr = new FakeSlackHarness({
      failConnect: new Error(`connect failed using ${appToken} and ${botToken}`),
    });
    const desc1 = slackChannelDescriptor({
      transport: fakeConnectErr.transport,
      reconnectBaseMs: 60_000,
    });
    const scope1 = memoryScope('studio', {
      [SLACK_SECRETS.BOT_TOKEN]: botToken,
      [SLACK_SECRETS.APP_TOKEN]: appToken,
    });
    const ch1 = await desc1.create(
      scope1,
      { mode: 'socket' },
      {
        salt: 'salt-sec',
        audience: () => 'guests',
        gate: openGate,
        limits: () => ({ idleMinutes: 30, messagesPerMinute: 20, sessionsPerDay: 10, connectionSessionsPerDay: 200 }),
        clock: { now: () => 1_700_000_000_000 },
        resolveContact: (id) => id,
        onError: (e) => capturedErrors.push(e instanceof Error ? e.message : String(e)),
      },
    );
    const stop1 = new AbortController();
    const run1 = ch1.run(scriptedHost().host, stop1.signal);
    await flushTicks();
    stop1.abort();
    await run1;
    await ch1.dispose();

    // 2. Injected deliver & notify errors containing botToken and signingSecret
    const fakeDeliverErr = new FakeSlackHarness({
      noticeDestination: noticeDest,
      failDeliver: new Error(`deliver failed with ${botToken}`),
      failNotify: new Error(`notify failed with ${botToken} and ${signingSecret}`),
    });
    const desc2 = slackChannelDescriptor({ transport: fakeDeliverErr.transport });
    const scope2 = memoryScope('studio', {
      [SLACK_SECRETS.BOT_TOKEN]: botToken,
      [SLACK_SECRETS.SIGNING_SECRET]: signingSecret,
      [SLACK_SECRETS.NOTICE_DESTINATION]: noticeDest,
    });
    const ch2 = await desc2.create(
      scope2,
      { mode: 'webhook' },
      {
        salt: 'salt-sec',
        audience: () => 'guests',
        gate: openGate,
        limits: () => ({ idleMinutes: 30, messagesPerMinute: 20, sessionsPerDay: 10, connectionSessionsPerDay: 200 }),
        clock: { now: () => 1_700_000_000_000 },
        resolveContact: (id) => id,
        onError: (e) => capturedErrors.push(e instanceof Error ? e.message : String(e)),
      },
    );

    await post(ch2, { id: 'D0SEC1' }, 'hello').catch((e: unknown) => {
      capturedErrors.push(e instanceof Error ? e.message : String(e));
    });
    await ch2.notify?.({ text: 'notice' }).catch((e: unknown) => {
      capturedErrors.push(e instanceof Error ? e.message : String(e));
    });
    await ch2.dispose();

    expect(capturedErrors.length).toBeGreaterThanOrEqual(3);
    const allOutput = capturedErrors.join('\n');
    for (const secret of secrets) {
      expect(allOutput).not.toContain(secret);
    }
  });
});
