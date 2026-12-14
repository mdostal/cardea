// C4.92: Wizard prints the steps, masks token input, refuses wrong token shape before storage,
// and offline doctor reports missing token without any network call.
import { describe, expect, it } from 'vitest';
import { discordChannelDescriptor } from '../../../../src/adapters/channel/discord/descriptor.js';
import { DISCORD_SECRETS } from '../../../../src/adapters/channel/discord/settings.js';
import { DISCORD_WIZARD_STEP } from '../../../../src/adapters/channel/discord/wizard.js';
import { fakeDiscordBotToken } from '../../../support/fake-discord.js';

describe('channel.discord wizard and doctor', () => {
  it('the wizard obtains the token', async () => {
    const desc = discordChannelDescriptor();
    expect(desc.wizardSteps).toContain(DISCORD_WIZARD_STEP);

    // Help text prints the setup steps and mentions the exact intents.
    expect(DISCORD_WIZARD_STEP.help).toContain('discord.com/developers/applications');
    expect(DISCORD_WIZARD_STEP.help).toContain('DirectMessages');
    expect(DISCORD_WIZARD_STEP.help).toContain('GuildMessages');

    // Token and notice destination fields are masked (`secret`).
    const tokenField = DISCORD_WIZARD_STEP.fields.find((f) => f.name === DISCORD_SECRETS.BOT_TOKEN);
    const destField = DISCORD_WIZARD_STEP.fields.find((f) => f.name === DISCORD_SECRETS.NOTICE_DESTINATION);
    expect(tokenField?.kind).toBe('secret');
    expect(tokenField?.required).toBe(true);
    expect(destField?.kind).toBe('secret');

    // Wrong token shape is refused before storage.
    expect(DISCORD_WIZARD_STEP.check?.({ [DISCORD_SECRETS.BOT_TOKEN]: 'not-a-discord-token' })).toBeTruthy();

    // Wrong notice destination shape is refused before storage.
    expect(
      DISCORD_WIZARD_STEP.check?.({
        [DISCORD_SECRETS.BOT_TOKEN]: fakeDiscordBotToken('wiz-bad-dest'),
        [DISCORD_SECRETS.NOTICE_DESTINATION]: 'not-a-snowflake',
      }),
    ).toBeTruthy();

    // Valid token + valid snowflake destination pass.
    expect(
      DISCORD_WIZARD_STEP.check?.({
        [DISCORD_SECRETS.BOT_TOKEN]: fakeDiscordBotToken('wiz-ok'),
        [DISCORD_SECRETS.NOTICE_DESTINATION]: '200000000000000099',
      }),
    ).toBeUndefined();

    // Offline doctor reports missing token without making any network call.
    const missingFindings = await desc.doctor!({
      scopeId: 'studio',
      displayName: 'Studio',
      dir: '/nonexistent',
      env: () => undefined,
      hasSecret: async () => false,
    });
    expect(missingFindings.some((f) => f.level === 'fail' && f.message.includes(DISCORD_SECRETS.BOT_TOKEN))).toBe(true);
    expect(
      missingFindings.some((f) => f.level === 'warn' && f.message.includes(DISCORD_SECRETS.NOTICE_DESTINATION)),
    ).toBe(true);

    // When both secrets are present, doctor reports ok.
    const okFindings = await desc.doctor!({
      scopeId: 'studio',
      displayName: 'Studio',
      dir: '/nonexistent',
      env: () => undefined,
      hasSecret: async () => true,
    });
    expect(okFindings.every((f) => f.level === 'ok')).toBe(true);
  });
});
