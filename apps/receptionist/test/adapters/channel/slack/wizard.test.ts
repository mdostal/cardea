// C4.41: The wizard obtains the tokens, validates shape offline, and doctor reports missing tokens offline.
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { slackChannelDescriptor } from '../../../../src/adapters/channel/slack/descriptor.js';
import { SLACK_SECRETS } from '../../../../src/adapters/channel/slack/settings.js';
import { SLACK_APP_MANIFEST, SLACK_WIZARD_STEP } from '../../../../src/adapters/channel/slack/wizard.js';
import { fakeAppToken, fakeBotToken } from '../../../support/fake-slack.js';
import { memoryScope } from './_helpers.js';

describe('channel.slack wizard and doctor', () => {
  it('the wizard obtains the tokens', async () => {
    const desc = slackChannelDescriptor();

    // Manifest and steps are printed in help.
    expect(SLACK_WIZARD_STEP.help).toContain(SLACK_APP_MANIFEST);
    expect(SLACK_WIZARD_STEP.help).toContain('Create New App');

    // Token fields are masked (`kind: 'secret'`).
    const byName = new Map(SLACK_WIZARD_STEP.fields.map((f) => [f.name, f]));
    expect(byName.get(SLACK_SECRETS.BOT_TOKEN)?.kind).toBe('secret');
    expect(byName.get(SLACK_SECRETS.APP_TOKEN)?.kind).toBe('secret');
    expect(byName.get(SLACK_SECRETS.SIGNING_SECRET)?.kind).toBe('secret');
    expect(byName.get(SLACK_SECRETS.NOTICE_DESTINATION)?.kind).toBe('secret');

    // Wrong token shape is refused offline before anything is stored.
    expect(
      SLACK_WIZARD_STEP.check?.({
        mode: 'socket',
        [SLACK_SECRETS.BOT_TOKEN]: 'not-a-bot-token',
        [SLACK_SECRETS.APP_TOKEN]: fakeAppToken('valid-app-token-1234'),
      }),
    ).toBeDefined();
    expect(
      SLACK_WIZARD_STEP.check?.({
        mode: 'socket',
        [SLACK_SECRETS.BOT_TOKEN]: fakeBotToken('valid-bot-token-1234'),
        [SLACK_SECRETS.APP_TOKEN]: 'bad-app-token',
      }),
    ).toBeDefined();

    // Valid answers pass offline check and land in the receptionist's secret namespace.
    const answers = {
      mode: 'socket',
      [SLACK_SECRETS.BOT_TOKEN]: fakeBotToken('valid-bot-token-1234'),
      [SLACK_SECRETS.APP_TOKEN]: fakeAppToken('valid-app-token-1234'),
      [SLACK_SECRETS.NOTICE_DESTINATION]: 'C0NOTICES1',
    };
    expect(SLACK_WIZARD_STEP.check?.(answers)).toBeUndefined();

    const scope = memoryScope('studio', {});
    await scope.secrets.set(SLACK_SECRETS.BOT_TOKEN, Secret.of(answers[SLACK_SECRETS.BOT_TOKEN]));
    await scope.secrets.set(SLACK_SECRETS.APP_TOKEN, Secret.of(answers[SLACK_SECRETS.APP_TOKEN]));
    await scope.secrets.set(SLACK_SECRETS.NOTICE_DESTINATION, Secret.of(answers[SLACK_SECRETS.NOTICE_DESTINATION]));
    expect((await scope.secrets.get(SLACK_SECRETS.BOT_TOKEN))?.reveal()).toBe(answers[SLACK_SECRETS.BOT_TOKEN]);
    expect((await scope.secrets.get(SLACK_SECRETS.APP_TOKEN))?.reveal()).toBe(answers[SLACK_SECRETS.APP_TOKEN]);

    // With no token, offline doctor reports what is missing without a network call.
    const findingsMissing = await desc.doctor!({
      scopeId: 'studio',
      displayName: 'Studio',
      dir: '/tmp/unused-studio',
      env: () => undefined,
      hasSecret: async () => false,
    });
    expect(findingsMissing.some((f) => f.level === 'fail' && f.message.includes(SLACK_SECRETS.BOT_TOKEN))).toBe(true);
    expect(findingsMissing.some((f) => f.level === 'fail' && f.message.includes(SLACK_SECRETS.APP_TOKEN))).toBe(true);

    // With tokens set, doctor reports ok.
    const findingsOk = await desc.doctor!({
      scopeId: 'studio',
      displayName: 'Studio',
      dir: '/tmp/unused-studio',
      env: () => undefined,
      hasSecret: async (name) => name === SLACK_SECRETS.BOT_TOKEN || name === SLACK_SECRETS.APP_TOKEN,
    });
    expect(findingsOk.filter((f) => f.level === 'fail')).toHaveLength(0);
  });
});
