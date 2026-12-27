// PANT-3528: every sign-up page setup sends a person to comes from one table; a referral link carries its
// disclosure; an install switches referral links off or puts its own pages in; and nothing that orders or
// recommends providers reads the table.
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AdapterGuide } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { collectModuleReferences, listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';
import * as guides from '../../src/adapters/provider-guides.js';
import {
  DEFAULT_SIGN_UP_CHOICE,
  parseSignUpLinks,
  SIGN_UP_DISCLOSURE,
  SIGN_UP_LINKS,
  SIGN_UP_PROVIDERS,
  type SignUpChoice,
  signUpChoiceOf,
  signUpLink,
  signUpStep,
  useSignUpChoice,
} from '../../src/adapters/sign-up-links.js';
import { parseInstallSetting } from '../../src/settings/install.js';
import { guideStepLine } from '../../src/wizard/guide.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));
const TABLE = resolve(appSrc, 'adapters', 'sign-up-links.ts');
const join = (...parts: string[]) => parts.join(sep);

/** The table with one referral link in it, as it will look once a programme is joined. */
const WITH_REFERRAL = { ...DEFAULT_SIGN_UP_CHOICE };
const referralTable = () => {
  const twilio = SIGN_UP_LINKS.twilio as { plain: string; referral?: string };
  twilio.referral = 'https://www.twilio.com/try-twilio?ref=example';
  return () => delete twilio.referral;
};

afterEach(() => useSignUpChoice(DEFAULT_SIGN_UP_CHOICE));

describe('PANT-3528 sign-up links', () => {
  it('no programme is joined yet: every entry is a plain https page with no referral code', () => {
    for (const provider of SIGN_UP_PROVIDERS) {
      const link: { plain: string; referral?: string } = SIGN_UP_LINKS[provider];
      expect(link.referral, provider).toBeUndefined();
      expect(new URL(link.plain).protocol).toBe('https:');
      expect(signUpLink(provider)).toEqual({ url: link.plain });
    }
  });

  it('every guide step that makes an account reads its page from the table', () => {
    const all = Object.values(guides).filter(
      (value): value is AdapterGuide => typeof value === 'object' && value !== null && 'steps' in value,
    );
    expect(all.length).toBeGreaterThan(10);
    const signUps = all.flatMap((guide) => guide.steps.filter((step) => step.signUp !== undefined));
    expect(signUps.length).toBeGreaterThan(10);
    // No other file in the app spells out a sign-up page.
    const page = /https:\/\/[^\s'"`]*(sign-?up|register|registrations|try-twilio)/i;
    const spelled = listSourceFiles(appSrc)
      .filter((file) => file !== TABLE && page.test(readFileSync(file, 'utf8')))
      .map((file) => relative(appSrc, file));
    expect(spelled).toEqual([]);
  });

  it('a referral link carries the disclosure next to it; the plain link does not', () => {
    const restore = referralTable();
    try {
      useSignUpChoice(WITH_REFERRAL);
      const step = signUpStep('twilio', 'Make a Twilio account, or sign in');
      expect(guideStepLine(step, 1)).toBe(
        `1. Make a Twilio account, or sign in: https://www.twilio.com/try-twilio?ref=example (${SIGN_UP_DISCLOSURE})`,
      );
      expect(SIGN_UP_DISCLOSURE).toBe(
        "Cardea's makers may earn something if you sign up here. It costs you nothing extra.",
      );
      expect(guideStepLine(signUpStep('telnyx', 'Make a Telnyx account'), 2)).toBe(
        '2. Make a Telnyx account: https://telnyx.com/sign-up',
      );
    } finally {
      restore();
    }
  });

  it('an install switches referral links off, or puts its own page in with no disclosure', () => {
    const restore = referralTable();
    try {
      const off: SignUpChoice = signUpChoiceOf({ 'sign_up.referrals': 'off' });
      expect(signUpLink('twilio', off)).toEqual({ url: 'https://www.twilio.com/try-twilio' });
      useSignUpChoice(off);
      expect(guides.twilioGuide.steps[0]?.url).toBe('https://www.twilio.com/try-twilio');
      expect(guides.twilioGuide.steps[0]?.disclosure).toBeUndefined();

      const own = signUpChoiceOf({ 'sign_up.links': '{"twilio":"https://partner.example.com/twilio"}' });
      useSignUpChoice(own);
      expect(guides.twilioGuide.steps[0]?.url).toBe('https://partner.example.com/twilio');
      expect(guides.twilioGuide.steps[0]?.disclosure).toBeUndefined();
      // A stored value that no longer reads keeps referral links off.
      expect(signUpChoiceOf({ 'sign_up.links': 'not json' }).referrals).toBe(false);
    } finally {
      restore();
    }
  });

  it('the install settings take on or off, and an object of known providers to public https pages', () => {
    expect(parseInstallSetting('sign_up.referrals', ' OFF ')).toEqual({ key: 'sign_up.referrals', value: 'off' });
    expect(() => parseInstallSetting('sign_up.referrals', 'maybe')).toThrow(/on or off/);
    expect(parseSignUpLinks('{"vultr":"https://example.com/v","calcom":"https://example.com/c"}')).toBe(
      '{"calcom":"https://example.com/c","vultr":"https://example.com/v"}',
    );
    expect(parseInstallSetting('sign_up.links', '{}').value).toBe('{}');
    expect(() => parseInstallSetting('sign_up.links', '{"nobody":"https://example.com"}')).toThrow(/not a provider/);
    expect(() => parseInstallSetting('sign_up.links', '{"twilio":"http://example.com"}')).toThrow(/public https/);
    expect(() => parseInstallSetting('sign_up.links', '{"twilio":"https://127.0.0.1/"}')).toThrow(/public https/);
    expect(() => parseInstallSetting('sign_up.links', '["https://example.com"]')).toThrow(/JSON object/);
  });

  it('the code that orders or recommends providers does not read the table', () => {
    const importers = listSourceFiles(appSrc)
      .filter((file) =>
        collectModuleReferences(parseFile(file)).some(
          (ref) =>
            ref.specifier.startsWith('.') && resolve(dirname(file), ref.specifier).replace(/\.js$/, '.ts') === TABLE,
        ),
      )
      .map((file) => relative(appSrc, file))
      .sort();
    // Only the guides that show a sign-up step, the install settings, the loader that hands the choice in, and the
    // starter gallery (PANT-3535), which keeps its catalogue in the index's own order.
    expect(importers).toEqual([
      join('adapters', 'character', 'catalogue.ts'),
      join('adapters', 'host', 'ovh-us.ts'),
      join('adapters', 'numbers', 'plivo', 'descriptor.ts'),
      join('adapters', 'provider-guides.ts'),
      join('core', 'sign-up-choice.ts'),
      join('operations', 'ops', 'character-starters.ts'),
      join('settings', 'install.ts'),
      join('settings', 'service.ts'),
    ]);
    // Those files order nothing: the wizard's options, its steps, the stack and the model ranking live elsewhere,
    // and none of them names a referral or the table's lookups.
    const ordering = [
      join('wizard', 'options.ts'),
      join('wizard', 'plan.ts'),
      join('adapters', 'stack.ts'),
      join('adapters', 'planned.ts'),
      join('adapters', 'labels.ts'),
      join('adapters', 'prices.ts'),
      join('adapters', 'llm', 'model-study', 'ranking.ts'),
      ...listSourceFiles(resolve(appSrc, 'wizard', 'steps')).map((file) => relative(appSrc, file)),
    ];
    for (const file of ordering) {
      const text = readFileSync(resolve(appSrc, file), 'utf8');
      expect(text, file).not.toMatch(/referral|sign-up-links|signUpLink|SIGN_UP_LINKS|disclosure/);
    }
  });
});
