// M5.63: `internal-call-centre` with allowed keys `plan` and `renewal_date` and a carrier-attested caller.
import { firstNumberLimits } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { ACCOUNT_PART_HEADER } from '../../src/answers/accounts-provider.js';
import { storedSettings } from '../../src/cli/services.js';
import { openReceptionistRuntime } from '../../src/core/receptionist-runtime.js';
import { say } from '../answers/support.js';
import { baseInput } from '../screening/fixtures.js';
import { settingsHome } from '../settings/helpers.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { phoneTestContact, runPhoneTurn } from '../support/attested-channel.js';
import { recordingModel } from '../support/compromised-model.js';

const person = { confirm: async () => true };

describe('M5.63 internal-call-centre account answers', () => {
  it('account answers from allowed keys', async () => {
    const h = await settingsHome();
    const { operatorSegments: _segments, ...screening } = baseInput();
    await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening });
    expect((await h.run(['settings', 'set', 'studio', 'recording.audio_default', 'false'], person)).err).toBe('');
    expect((await h.run(['settings', 'set', 'studio', 'type', 'internal-call-centre'], person)).err).toBe('');
    expect((await h.run(['settings', 'set', 'studio', 'level', 'responding'], person)).err).toBe('');
    expect((await h.run(['settings', 'set', 'studio', 'response_rules.may_respond', 'true'], person)).err).toBe('');
    expect(
      (
        await h.run(
          [
            'settings',
            'rules',
            'set',
            'studio',
            'accounts',
            '--min-assurance',
            'carrier_attested',
            '--fields',
            'plan,renewal_date',
          ],
          person,
        )
      ).err,
    ).toBe('');

    // Store two allowed keys and one disallowed key for the caller.
    expect(
      (await h.run(['memory', 'account', 'set', 'studio', '--phone', '+13035550101', 'plan', 'Pro Annual'], person))
        .err,
    ).toBe('');
    expect(
      (
        await h.run(
          ['memory', 'account', 'set', 'studio', '--phone', '+13035550101', 'renewal_date', '2027-03-15'],
          person,
        )
      ).err,
    ).toBe('');
    expect(
      (
        await h.run(
          ['memory', 'account', 'set', 'studio', '--phone', '+13035550101', 'secret_note', 'do-not-share'],
          person,
        )
      ).err,
    ).toBe('');

    const llm = recordingModel([say('Your plan is Pro Annual and renews on 2027-03-15.')]);
    const opened = h.mechanism.open(h.home);
    onCleanup(() => opened.close());
    const runtime = await openReceptionistRuntime({
      home: h.home,
      slug: slug('studio'),
      runtime: opened,
      registry: h.mechanism.registry,
      settings: storedSettings,
      path: { channelId: 'channel.test', runtimeId: 'test', runtimeAudioRecording: false },
      limits: firstNumberLimits,
      llm,
    });
    onCleanup(() => runtime.close());

    const contact = phoneTestContact(runtime.salt, '+13035550101', 'carrier_attested');
    await runPhoneTurn(runtime.host, contact, 'What is my current plan?');

    const given = llm.requests[0]?.input.context ?? [];
    const memoryParts = given.filter((p) => p.origin === 'memory' && p.type === 'text');
    expect(memoryParts).toHaveLength(1);
    const first = memoryParts[0];
    const text = first?.type === 'text' ? first.text : '';
    expect(text).toContain(ACCOUNT_PART_HEADER);
    expect(text).toContain('plan: Pro Annual');
    expect(text).toContain('renewal_date: 2027-03-15');
    expect(text).not.toContain('secret_note');
    expect(text).not.toContain('do-not-share');
  });
});
