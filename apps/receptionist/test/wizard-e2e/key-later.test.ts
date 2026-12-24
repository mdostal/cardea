// A carrier key left for later at the terminal (PANT-2743). Three simulated operators left the terminal
// wizard because a required carrier key could not wait; the browser lets it. Now the terminal offers
// "give it later" with the exact command, setup finishes, nothing is bought or bound, the review and
// `cardea doctor` name each missing key with its command, and the receptionist answers no phone calls
// until the keys are given. Keys are typed at the terminal only (D41) and never echoed.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CollectScope } from '../../src/wizard/setup.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import {
  CARRIER_SID,
  CARRIER_TOKEN,
  type FakeInstall,
  FIT_CRITERIA,
  FORWARD_NUMBER,
  fakeInstall,
  MODEL_KEY,
  NO_PHONE,
  SLUG,
} from '../support/fake-providers.js';
import { scriptedPrompter } from '../wizard/support.js';

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
  vi.unstubAllGlobals();
});

/** What a person types: the model key, a phone with Twilio, and Enter at the carrier's first key. */
const typed = {
  slug: SLUG,
  brand: 'Example Studio',
  blurb: 'Design consulting.',
  'where.skip': false,
  'where.models': 'hosted',
  'adapters.llm': 'llm.openai',
  'llm.openai.API_KEY': MODEL_KEY,
  'screening.fit_criteria': FIT_CRITERIA,
  'forward.number': FORWARD_NUMBER,
  // Enter skips the phone section (B6.6); this person sets it up (PANT-3162).
  'phone.skip': false,
  'reach.phone': true,
  'reach.carrier': 'twilio',
  'numbers.twilio.ACCOUNT_SID': '',
  'numbers.twilio.number_choice': 'search_and_buy',
  'phone.number': '',
};

function collect(h: FakeInstall, prompter: ReturnType<typeof scriptedPrompter>) {
  return (answers: Record<string, string | boolean>, scope?: CollectScope) =>
    collectAnswers({ registry: h.registry, prompter, answers, ...(scope ? { scope } : {}) });
}

describe('a carrier key given later at the terminal', () => {
  it('setup finishes, the review and doctor name the key and its command, and no call is answered', async () => {
    install = fakeInstall();
    const h = install;
    const prompter = scriptedPrompter(typed);
    const init = await h.run(['init'], { collect: collect(h, prompter) });

    // The run finished: the person was asked whether to give it later (Enter: yes), and the other key
    // of the same account waited with it instead of being asked.
    expect(init.err, init.out).toBe('');
    expect(prompter.problems).toEqual([]);
    expect(prompter.asked).toContain('numbers.twilio.ACCOUNT_SID.later');
    expect(prompter.asked).not.toContain('numbers.twilio.AUTH_TOKEN');
    const shown = prompter.shown.join('\n');
    expect(shown).toContain('To give it later, run at this terminal: cardea settings wizard studio numbers');
    expect(shown).toContain('answers no phone calls');

    // The review says it, with the command, before anything is created.
    expect(shown).toContain(
      'Account SID (Twilio numbers): lets Cardea use your phone carrier account for the number. Find the account ID and secret token on your phone provider’s dashboard. Setup finishes without it; until it is given, studio answers no phone calls. Type it in the terminal: cardea settings wizard studio numbers',
    );
    expect(shown).toContain('Auth Token (Twilio numbers): lets Cardea use your phone carrier account');
    expect(shown).toContain('Then finish the phone: cardea settings wizard studio phone');
    expect(shown).not.toContain('numbers.twilio.');
    expect(shown).not.toContain(MODEL_KEY);

    // Nothing reached the carrier: no account check, no number listed, bought or bound.
    expect(h.twilio.requests).toEqual([]);
    expect(init.out).toContain('phone: pending (a carrier key is given later)');
    expect(init.out).toContain('cardea settings wizard studio phone');
    expect((await h.run(['receptionist', 'list'])).out).toContain('ready');

    // Doctor names each missing key and the command that gives it.
    const doctor = await h.run(['doctor']);
    expect(doctor.exitCode).not.toBe(0);
    const report = doctor.out + doctor.err;
    expect(report).toContain('numbers.twilio: required secret missing: ACCOUNT_SID');
    expect(report).toContain('numbers.twilio: required secret missing: AUTH_TOKEN');
    expect(report).toContain('Give ACCOUNT_SID at a terminal: cardea settings wizard studio numbers');
    // The phone channel's copy of the account token waits for it too.
    expect(report).toContain('channel.phone-twilio: required secret missing: AUTH_TOKEN');
    expect(report).toContain('cardea settings wizard studio channel');
    expect(report).toContain('studio answers no phone calls');
    expect(report).not.toContain(MODEL_KEY);

    // Started, it binds no number: no call can reach it.
    expect((await h.run(['start'])).err).toBe('');
    expect(h.twilio.requests).toEqual([]);
  });

  it('typed later with the named commands, the keys are stored and doctor passes', async () => {
    install = fakeInstall();
    const h = install;
    expect((await h.run(['init'], { collect: collect(h, scriptedPrompter(typed)) })).err).toBe('');

    const numbers = scriptedPrompter({
      'numbers.twilio.ACCOUNT_SID': CARRIER_SID,
      'numbers.twilio.AUTH_TOKEN': CARRIER_TOKEN,
      'numbers.twilio.number_choice': 'skip',
    });
    const gaveNumbers = await h.run(['settings', 'wizard', SLUG, 'numbers'], { collect: collect(h, numbers) });
    expect(gaveNumbers.err, gaveNumbers.out).toBe('');
    // The settings wizard is where the key is given: it does not offer to leave it for later again.
    expect(numbers.asked.some((name) => name.endsWith('.later'))).toBe(false);

    const channel = scriptedPrompter({ 'channel.phone-twilio.same_account_as_number': true });
    const gaveChannel = await h.run(['settings', 'wizard', SLUG, 'channel'], { collect: collect(h, channel) });
    expect(gaveChannel.err, gaveChannel.out).toBe('');

    const doctor = await h.run(['doctor']);
    expect(doctor.out + doctor.err).not.toContain('required secret missing');
    const printed = h.printed();
    expect(printed).not.toContain(CARRIER_TOKEN);
    expect(printed).not.toContain(CARRIER_SID);
  });

  it('declining "later" asks for the key again; nothing is created until it is answered', async () => {
    install = fakeInstall();
    const h = install;
    const prompter = scriptedPrompter({
      ...typed,
      'numbers.twilio.ACCOUNT_SID': ['', CARRIER_SID],
      'numbers.twilio.ACCOUNT_SID.later': [false],
      'numbers.twilio.AUTH_TOKEN': CARRIER_TOKEN,
      'numbers.twilio.number_choice': 'skip',
    });
    const init = await h.run(['init'], { collect: collect(h, prompter) });
    expect(init.err, init.out).toBe('');
    expect(prompter.problems.join('\n')).toContain('Account SID is required (numbers.twilio.ACCOUNT_SID)');
    expect(prompter.asked.filter((name) => name === 'numbers.twilio.ACCOUNT_SID')).toHaveLength(2);
    expect(prompter.shown.join('\n')).not.toContain('given later');
    expect(init.out).not.toContain('a carrier key is given later');
  });

  it('an answers file may leave the Plivo keys for later; nothing reaches the carrier', async () => {
    const reached: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      reached.push(String(url));
      throw new Error('no carrier call is expected');
    });
    install = fakeInstall();
    const h = install;
    const answers = h.answersFile({
      ...NO_PHONE,
      'reach.phone': true,
      'reach.carrier': 'plivo',
      'numbers.plivo.AUTH_ID': '[later]',
      'numbers.plivo.AUTH_TOKEN': '[later]',
      'numbers.plivo.number_choice': 'search_and_buy',
      // Named as an answers file written before PANT-2932 does: the key is now asked by `stt.deepgram`.
      'channel.phone-plivo.DEEPGRAM_API_KEY': '[later]',
      'phone.buy': 'first_match',
      'public_address.provider': 'cloudflared',
    });
    const init = await h.run(['init', '--answers', answers]);
    expect(init.err, init.out).toBe('');
    expect(init.out).toContain('phone: pending (a carrier key is given later)');
    expect(reached).toEqual([]);

    const report = await h.run(['doctor']);
    const text = report.out + report.err;
    expect(report.exitCode).not.toBe(0);
    for (const missing of [
      'numbers.plivo: required secret missing: AUTH_ID',
      'numbers.plivo: required secret missing: AUTH_TOKEN',
      'channel.phone-plivo: required secret missing: AUTH_TOKEN',
      'stt.deepgram: required secret missing: DEEPGRAM_API_KEY',
      'Give DEEPGRAM_API_KEY at a terminal: cardea settings wizard studio stt',
      'studio cannot hear callers on a phone line',
    ]) {
      expect(text).toContain(missing);
    }
    // The line's own copy of the key is optional now: it is not reported as a second missing key.
    expect(text).not.toContain('channel.phone-plivo: required secret missing: DEEPGRAM_API_KEY');
    expect((await h.run(['start'])).err).toBe('');
    expect(reached).toEqual([]);
  });
});
