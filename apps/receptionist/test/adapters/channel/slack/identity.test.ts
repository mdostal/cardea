// C4.37: Identity is derived, never stored raw.
import { describe, expect, it } from 'vitest';
import { slackExternalId } from '../../../../src/adapters/channel/chat-sdk/index.js';
import { slackChannelDescriptor } from '../../../../src/adapters/channel/slack/descriptor.js';
import { SLACK_SECRETS, SlackSettingsSchema } from '../../../../src/adapters/channel/slack/settings.js';
import { deriveContactId } from '../../../../src/contracts/contact.js';
import { FakeSlackHarness, fakeAppToken, fakeBotToken } from '../../../support/fake-slack.js';
import { openGate } from '../../../support/permits.js';
import { flushTicks, memoryScope, scriptedHost } from './_helpers.js';

describe('channel.slack identity', () => {
  it('identity is derived, never stored raw', async () => {
    const userId = 'U0PERSON99';
    const ws1 = 'T0WORKSP1';
    const ws2 = 'T0WORKSP2';

    const idA1 = deriveContactId('salt-rec-a', 'slack', slackExternalId(ws1, userId));
    const idA2 = deriveContactId('salt-rec-a', 'slack', slackExternalId(ws2, userId));
    const idB1 = deriveContactId('salt-rec-b', 'slack', slackExternalId(ws1, userId));
    const idB2 = deriveContactId('salt-rec-b', 'slack', slackExternalId(ws2, userId));

    // All four derived contact ids differ and are opaque `ct_` ids.
    const all = new Set([idA1, idA2, idB1, idB2]);
    expect(all.size).toBe(4);
    for (const id of all) {
      expect(id).toMatch(/^ct_[0-9a-f]{24}$/);
      expect(id).not.toContain(userId);
      expect(id).not.toContain(ws1);
      expect(id).not.toContain(ws2);
    }

    // Settings schema never holds raw workspace/user/channel ids.
    const settingsDoc = SlackSettingsSchema.parse({ mode: 'socket' });
    const serializedSettings = JSON.stringify(settingsDoc);
    expect(serializedSettings).not.toContain(userId);
    expect(serializedSettings).not.toContain(ws1);

    // Full conversation: assurance is carrier_attested and contact id is opaque.
    const fake = new FakeSlackHarness({ teamId: ws1, botUserId: 'U0BOTSELF' });
    const desc = slackChannelDescriptor({ transport: fake.transport });
    const scope = memoryScope('rec-a', {
      [SLACK_SECRETS.BOT_TOKEN]: fakeBotToken('id-bot-token'),
      [SLACK_SECRETS.APP_TOKEN]: fakeAppToken('id-app-token'),
    });
    const channel = await desc.create(scope, settingsDoc, {
      salt: 'salt-rec-a',
      audience: () => 'guests',
      gate: openGate,
      limits: () => ({ idleMinutes: 30, messagesPerMinute: 20, sessionsPerDay: 10, connectionSessionsPerDay: 200 }),
      clock: { now: () => 1_700_000_000_000 },
      resolveContact: (id) => id,
      onError: () => {},
    });

    const { host, sessions } = scriptedHost({ replies: ['Noted.'] });
    const stop = new AbortController();
    const running = channel.run(host, stop.signal);
    await flushTicks();

    await fake.sendMessage({ channel: 'D0IDTEST1', user: userId, text: 'Hello there' });
    await flushTicks();

    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.contactId).toBe(idA1);
    expect(sessions[0]?.assurance).toBe('carrier_attested');
    expect(JSON.stringify(sessions)).not.toContain(userId);
    expect(JSON.stringify(sessions)).not.toContain(ws1);

    stop.abort();
    await running;
    await channel.dispose();
  });
});
