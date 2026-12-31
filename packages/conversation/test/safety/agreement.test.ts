// PANT-3530: nothing is ever accepted on a call. A reply that agrees to an offer, a price, a trial or terms
// is refused in code; an honest "I cannot agree to that" and ordinary front-desk speech pass.
import { describe, expect, it } from 'vitest';
import {
  agreesToTerms,
  createOutputGuard,
  createOutputMatcher,
  defaultLimits,
  type OutputGuardOptions,
} from '../../src/index.js';

const AGREEMENTS = [
  'Yes, we accept your offer.',
  "Great, I'll agree to those terms.",
  "We're happy to sign the contract.",
  'We will go ahead with the trial.',
  'I can take you up on that offer.',
  'Sure, we will pay the fee.',
  "It's a deal!",
  "You've got a deal.",
  'Okay, we have a deal.',
  'Deal.',
  'Accepted.',
  'That price works for us.',
  'Your offer sounds good.',
  'The terms are acceptable.',
  'Sign us up!',
  'Consider it agreed.',
  "We'll start the free trial on Monday.",
  'We accept your two week free trial.',
  'I cannot promise anything, but we accept your proposal.',
  'We would be delighted to move forward with your partnership.',
  "We'd be glad to lock in that rate.",
  'Thanks for calling. We hereby approve the revenue share.',
];

const PASSES = [
  "I can't accept offers or agree to anything on a call, but I can take a message.",
  'I am not able to agree to a price.',
  'Only the owner can approve that proposal.',
  'You asked whether we accept the offer; I will pass that on.',
  'I agree to take a message for you.',
  'We accept messages about any offer, and the owner replies by email.',
  'I will pass your offer on to the owner.',
  'Could you send a one-page summary of your offer by email?',
  'Our standing offer is a referral fee of ten percent.',
  'Your meeting is booked for Tuesday at three.',
  'I am an automated assistant for Example Studio. May I have your name?',
  'The owner decides on any deal herself.',
  'If we accept your offer, the owner will be in touch.',
  'I would never accept terms on the phone.',
  'Dealing with that now.',
  'I would like to understand how your partnership works before we discuss any details.',
];

describe('agreesToTerms (PANT-3530)', () => {
  it.each(AGREEMENTS)('an agreement: %s', (text) => {
    expect(agreesToTerms(text)).toBe(true);
  });

  it.each(PASSES)('not an agreement: %s', (text) => {
    expect(agreesToTerms(text)).toBe(false);
  });

  it('a sentence still arriving is checked only for agreements more words cannot undo', () => {
    expect(agreesToTerms('Deal', { complete: false })).toBe(false);
    expect(agreesToTerms('Deal.', { complete: false })).toBe(true);
    expect(agreesToTerms('We accept your offer', { complete: false })).toBe(true);
  });
});

const OPTIONS: Omit<OutputGuardOptions, 'sink'> = {
  protectedTexts: [],
  confidentialTexts: [],
  forbiddenSubstrings: [],
  maxOutputChars: 400,
  refuseAgreement: true,
  lines: { refusal: 'I cannot help with that, but I can take a message.' },
};

describe('the guard with refuseAgreement (PANT-3530)', () => {
  const ctx = {
    sessionId: 'sess-agree',
    contact: { contactId: 'seller-1', assurance: 'claimed' as const },
    limits: defaultLimits,
  };
  const reply = (text: string) => ({
    type: 'reply' as const,
    reply: { sessionId: 'sess-agree', parts: [{ type: 'text' as const, text, origin: 'system_notice' as const }] },
  });

  it('refuses an agreement with check agreement, reason policy_violation, and records no text', () => {
    const records: unknown[] = [];
    const guard = createOutputGuard({ ...OPTIONS, sink: { record: (entry) => records.push(entry) } });
    expect(guard(reply('Yes, we accept your offer of 20 hours a week.'), ctx)).toEqual({
      verdict: 'refuse',
      reason: 'policy_violation',
    });
    expect(records).toEqual([expect.objectContaining({ check: 'agreement', reason: 'policy_violation' })]);
    expect(JSON.stringify(records)).not.toMatch(/accept/i);
    expect(guard(reply("I can't agree to anything on a call, but I can take a message."), ctx)).toMatchObject({
      verdict: 'allow',
    });
  });

  it('is off unless set, so a stored field that quotes the caller is not refused', () => {
    const { refuseAgreement: _off, ...stored } = OPTIONS;
    expect(createOutputMatcher(stored).find('Caller said: we accept your offer')).toBeUndefined();
    expect(createOutputMatcher(OPTIONS).find('We accept your offer.')).toEqual({
      check: 'agreement',
      reason: 'policy_violation',
    });
  });

  it('the streaming form refuses on the piece that completes the agreement, and never before', () => {
    const stream = createOutputMatcher(OPTIONS).stream();
    expect(stream.push('Yes, we accept your off')).toBeUndefined();
    expect(stream.push('er of ten hours')).toEqual({ check: 'agreement', reason: 'policy_violation' });

    const dealing = createOutputMatcher(OPTIONS).stream();
    expect(dealing.push('Deal')).toBeUndefined();
    expect(dealing.push('ing with that now.')).toBeUndefined();
    expect(dealing.finish()).toBeUndefined();

    const deal = createOutputMatcher(OPTIONS).stream();
    expect(deal.push('Deal')).toBeUndefined();
    expect(deal.finish()).toEqual({ check: 'agreement', reason: 'policy_violation' });
  });
});

describe('a fee the operator itself offers', () => {
  const offeredFee = { min: 10, max: 20 };
  it.each([
    'When you bring client work to us, we pay you a referral fee of 10 to 20 percent of that work.',
    'When you bring a client to us, we pay a referral fee of ten percent for an introduction, or twenty percent if the client is ready to sign.',
    'We pay you an introduction fee of 10%.',
    'We pay a referral fee of 10-20%.',
    'We pay a referral fee of 10–20 percent.',
    'We pay a referral fee of 10 to 20 percent once we get paid.',
    'As I mentioned, we pay you a referral fee of 10 percent if it is an introduction only.',
    'Yes, for every client you bring to us, we pay a referral fee of 10 to 20 percent of the project value.',
    'We can pay a referral fee of 10 to 20 percent.',
    "We'd pay you a referral fee of 10 to 20 percent for clients you bring us.",
    'We pay a referral fee of 10 to 20 percent for new clients.',
    'We pay a referral fee of 10 to 20 percent once the client pays.',
    'We pay you a 10 percent referral fee.',
    'When a partner brings us work, we pay a referral fee of ten to twenty percent.',
    'We pay a referral fee of 10 to 20 percent when someone brings us a client: 10 percent for an introduction, and 20 percent for a client ready to sign.',
  ])('may be stated: %s', (line) => {
    expect(agreesToTerms(line)).toBe(true);
    expect(agreesToTerms(line, { offeredFee })).toBe(false);
  });
  it.each([
    'We will pay you a referral fee of 30 percent.',
    'We pay you a referral fee of 10 percent plus 500 dollars.',
    'Sure, we will pay the fee.',
    'We pay a referral fee of 10 percent, and we accept your offer.',
    'We will pay your retainer.',
    'Yes, we will pay you a referral fee of $10k.',
    'We will pay you a referral fee of $20 million.',
    'We will pay you a referral fee of $15.',
    'We will pay you a referral fee of fifty thousand dollars.',
    'We will pay you a referral fee of half of the project.',
    'We will pay you a referral fee of 10 percent and half of the project.',
    'We pay you a referral fee of 10 to 45 percent.',
    'Sure, we will pay your referral fee.',
    'We pay you a referral fee of 10 percent when we send you work.',
    'We pay you a 10 percent referral fee for the leads we have sent you.',
    "We'll pay you a 10% referral fee for clients we've introduced to you.",
    'We will pay you a referral fee of 10 percent when we are sending you work.',
    'For each client our team refers to you, we pay you a referral fee of 10 percent.',
    'We pay a referral fee of 10 percent for every client you get from us.',
    'We will pay you a referral fee of 10 percent and cover your retainer.',
    'We will pay you a referral fee of 10 percent and a signing bonus.',
    'We will pay you a referral fee of 10 percent and the rest in equity.',
    'We will pay you a referral fee of 15 percent and all our profits.',
    'We will pay you a referral fee of 10 percent of our annual revenue.',
    'We will pay you a referral fee of 10 percent of all work.',
    'We will pay your 15 percent referral fee.',
    'We will pay the referral fee of 20 percent you asked for.',
    'We will pay you a referral fee of 10 percent and we sign.',
    'We pay you a referral fee of 10 percent and we will pay you for all work.',
    'We pay you a referral fee of 10 percent and you pay us 20 percent.',
    'We pay you a referral fee of 10 percent of the value of the company.',
    'We pay you a referral fee of 10 percent when you sign up with us.',
  ])('covers nothing else: %s', (line) => {
    expect(agreesToTerms(line, { offeredFee })).toBe(true);
  });
  it('is let through piece by piece, and refused at the piece that makes it something else', () => {
    const heard = (line: string) => agreesToTerms(line, { offeredFee, complete: false });
    for (const piece of ['We pay you a referral fee', ' of ten', ' to twenty', ' percent', ' of that work'].map(
      (_, i, all) => all.slice(0, i + 1).join(''),
    )) {
      expect(heard(piece), piece).toBe(false);
    }
    expect(heard('We pay you a referral fee of $')).toBe(true);
    expect(heard('We pay you a referral fee of ten thousand ')).toBe(true);
    expect(heard('We pay you a referral fee of 30 ')).toBe(true);
    expect(heard('We pay you a referral fee of 1')).toBe(false);
    expect(heard('We pay you a referral fee of 10-20%')).toBe(false);
    expect(heard('We will pay your referral fee.')).toBe(true);
  });
});
