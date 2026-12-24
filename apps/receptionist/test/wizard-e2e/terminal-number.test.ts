// The staged actions at the terminal (s1-wizard-e2e, D41, D45): a person who asks for a phone number
// and names none is shown the numbers the carrier offers, with the account just typed held in
// memory only, and buys one by typing it back. Looking is read-only; the purchase happens after
// apply, once, for exactly the number typed. A mistyped number buys nothing and creates nothing.
import { afterEach, describe, expect, it } from 'vitest';
import { collectAnswers } from '../../src/wizard/setup.js';
import { freePorts } from '../support/fake-livekit.js';
import {
  CARRIER_SID,
  CARRIER_TOKEN,
  type FakeInstall,
  FIT_CRITERIA,
  FORWARD_NUMBER,
  fakeInstall,
  MODEL_KEY,
  SLUG,
} from '../support/fake-providers.js';
import { scriptedPrompter } from '../wizard/support.js';

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

const PICKED = '+14155550103';

/** What a person types; every other question is answered with Enter. */
const typed = (confirm: string) => ({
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
  'numbers.twilio.ACCOUNT_SID': CARRIER_SID,
  'numbers.twilio.AUTH_TOKEN': CARRIER_TOKEN,
  'numbers.twilio.number_choice': 'search_and_buy',
  // "Buy a new number" asks for no number before the review (PANT-3162); it is picked from the list.
  'phone.number': PICKED,
  'phone.confirm': confirm,
});

describe('choosing the number at the terminal', () => {
  it('the person picks from the carrier’s list and buys by typing the number back', async () => {
    install = fakeInstall({ env: { CARDEA_PORT: String(await freePorts(1)) }, twilio: { accountType: 'Trial' } });
    const h = install;
    const prompter = scriptedPrompter(typed(PICKED));
    const init = await h.run(['init'], {
      collect: (answers) => collectAnswers({ registry: h.registry, prompter, answers }),
    });
    expect(init.err).toBe('');
    expect(init.exitCode).toBe(0);
    expect(prompter.problems).toEqual([]);

    // The phone path's three adapters were not asked for by id; the model's default was Enter.
    expect(prompter.asked).not.toContain('adapters.channel');
    expect(prompter.asked).not.toContain('adapters.numbers');
    expect(prompter.asked.filter((field) => field === 'phone.number')).toHaveLength(1);
    expect(prompter.asked.at(-1)).toBe('phone.confirm');

    // What the person saw before buying: the account, the trial limits, the offers with the price
    // exactly as the carrier reported it.
    const shown = prompter.shown.join('\n');
    expect(shown).toMatch(/Carrier account: /);
    expect(shown).toMatch(/trial account/);
    expect(shown).toContain(`${PICKED}  Example City  1.15 USD a month, as the carrier reports it`);
    expect(shown).not.toContain(CARRIER_TOKEN);
    expect(shown).not.toContain(MODEL_KEY);

    // One purchase, of the number typed back, and it is the receptionist's number now.
    const created = h.twilio.calls('incoming.create');
    expect(created).toHaveLength(1);
    expect(created[0]?.data.PhoneNumber).toBe(PICKED);
    expect(init.out).toContain('phone: ready');
    expect((await h.run(['settings', 'show', SLUG])).out).toContain(PICKED);
    expect((await h.run(['doctor'])).exitCode).toBe(0);
  });

  it('a number typed back wrongly buys nothing and creates nothing', async () => {
    install = fakeInstall();
    const h = install;
    const prompter = scriptedPrompter(typed('+14155550199'));
    const init = await h.run(['init'], {
      collect: (answers) => collectAnswers({ registry: h.registry, prompter, answers }),
    });
    expect(init.exitCode).toBe(1);
    expect(init.err).toContain('Nothing was created');
    expect(prompter.problems.join('\n')).toContain('Nothing was bought');
    expect(h.twilio.calls('incoming.create')).toEqual([]);
    expect((await h.run(['receptionist', 'list'])).exitCode).toBe(1);
  });

  it('a wrong account is reported before anything is created, without the credentials', async () => {
    install = fakeInstall({ twilio: { errors: { account: { status: 401, code: 20003 } } } });
    const h = install;
    const prompter = scriptedPrompter(typed(PICKED));
    const init = await h.run(['init'], {
      collect: (answers) => collectAnswers({ registry: h.registry, prompter, answers }),
    });
    expect(init.exitCode).toBe(1);
    expect(init.err).toContain('Nothing was created');
    expect(init.err).not.toContain(CARRIER_TOKEN);
    expect(init.err).not.toContain(CARRIER_SID);
    expect(h.twilio.calls('incoming.create')).toEqual([]);
  });
});
