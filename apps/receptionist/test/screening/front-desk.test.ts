// PANT-3003: "what can you do?" answered like a person at a front desk. Code decides what may be offered (only what
// is on in the conversation) and, on the turn the caller asks, tells the model by question id only what the one
// bridge question back to the screening asks for. The talk tests replay fixtures through the real host, engine, gate,
// guard and console channel with a scripted model. Fixtures use invented firms; the operator's wording lives in
// their install, never here.
import { rulesHash } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { loadConvoScript } from '../../src/channels/scripted.js';
import type { FrontDesk } from '../../src/contracts/index.js';
import {
  asksWhatYouDo,
  createAnsweringRulesProvider,
  createAskedTracker,
  createScreeningPolicy,
  createScreeningRulesProvider,
  DEFAULT_OFFERS,
  deskAbilities,
  deskNotice,
  FILLERS_RULES_SUFFIX,
  fixedRulesText,
  mannerText,
  OFFERS_SHOWN_MAX,
  OPERATOR_BLOCK_START,
  offersFor,
  RULES_VERSION,
} from '../../src/screening/index.js';
import { recordingModel } from '../support/compromised-model.js';
import { conversationFixture, runScriptedConversation } from '../support/scripted-conversation.js';
import { baseConfig } from './fixtures.js';

const fixture = (name: string) => conversationFixture(`front-desk/${name}.convo.yaml`);
const noticesOf = (context: readonly { type: string; origin?: string; text?: string }[] | undefined) =>
  (context ?? []).flatMap((part) => (part.origin === 'system_notice' && part.text ? [part.text] : []));
const ASKING = 'The caller is asking what you can do.';

/** An operator's own offers for an invented firm: one of them needs booking, which this receptionist has off. */
const DESK: FrontDesk = {
  offers: [
    { kind: 'transfer', text: 'pass on a call to the right person' },
    { kind: 'booking', text: 'book you in for a studio visit' },
    { kind: 'message', text: 'take your details for a message' },
    { kind: 'partner_fit', text: 'see whether we are a fit to work together' },
  ],
  examples: [],
  fillers: false,
};
const config = () => ({ ...baseConfig(), desk: DESK });

/** The operator block of a rules text. */
const blockOf = (text: string) => text.slice(text.indexOf(OPERATOR_BLOCK_START));

describe('PANT-3003 what it offers is only what is on', () => {
  it('drops an offer whose need is off, keeps the operator wording and order, and caps the list', () => {
    const all = deskAbilities({ config: baseConfig(), answering: true, booking: true });
    expect(all).toEqual({ knowledge: true, message: true, transfer: true, booking: true, partner_fit: true });
    const noBooking = deskAbilities({ config: baseConfig(), answering: false, booking: false });
    expect(offersFor(DESK.offers, noBooking).map((o) => o.text)).toEqual([
      'pass on a call to the right person',
      'take your details for a message',
      'see whether we are a fit to work together',
    ]);
    // No target and no fit criteria: neither a transfer nor partner fit, whatever was written.
    const bare = deskAbilities({
      config: { ...baseConfig(), forwardTargets: [], fitCriteria: [] },
      answering: false,
      booking: false,
    });
    expect(offersFor(DESK.offers, bare).map((o) => o.kind)).toEqual(['message']);
    const many = Array.from({ length: 8 }, (_, i) => ({ kind: 'message' as const, text: `offer ${i}` }));
    expect(offersFor(many, all)).toHaveLength(OFFERS_SHOWN_MAX);
  });

  it('with no operator offer on, the shipped wording of each kind that is on, naming no company', () => {
    const on = deskAbilities({ config: baseConfig(), answering: true, booking: false });
    expect(offersFor([], on).map((o) => o.text)).toEqual([
      DEFAULT_OFFERS.knowledge,
      DEFAULT_OFFERS.message,
      DEFAULT_OFFERS.transfer,
      DEFAULT_OFFERS.partner_fit,
    ]);
    // Only a booking offer was written and booking is off: the defaults stand in.
    const onlyBooking = [{ kind: 'booking' as const, text: 'book you in' }];
    expect(offersFor(onlyBooking, on).map((o) => o.kind)).not.toContain('booking');
    for (const text of Object.values(DEFAULT_OFFERS)) expect(text).not.toMatch(/[A-Z]/);
  });

  it('the rules list the offers that are on in the operator block, below every fixed rule', () => {
    const text = createScreeningRulesProvider(config()).rules().text;
    const block = blockOf(text);
    expect(block).toContain('What you can offer:\n- pass on a call to the right person');
    expect(text).not.toContain('book you in for a studio visit');
    for (const line of mannerText('normal'))
      expect(text.indexOf(line)).toBeLessThan(text.indexOf(OPERATOR_BLOCK_START));
    expect(text.indexOf('Never claim to be a human.')).toBeLessThan(text.indexOf('What you can offer:'));
    // With booking on, the booking offer is listed; with answering on, so is what the default knowledge offer says.
    const booking = createAnsweringRulesProvider(config(), { booking: true }).rules().text;
    expect(blockOf(booking)).toContain('- book you in for a studio visit');
    const plain = createAnsweringRulesProvider(baseConfig(), { whenUnknown: 'take_message' }).rules().text;
    expect(blockOf(plain)).toContain(`- ${DEFAULT_OFFERS.knowledge}`);
  });

  it('fillers add one sentence and a suffix, and only when on', () => {
    const off = createScreeningRulesProvider(config()).rules().text;
    const on = createScreeningRulesProvider({ ...config(), desk: { ...DESK, fillers: true } }).rules().text;
    expect(off.split('\n')[0]).toBe(`Rules version: ${RULES_VERSION}`);
    expect(on.split('\n')[0]).toBe(`Rules version: ${RULES_VERSION}${FILLERS_RULES_SUFFIX}`);
    const filler = mannerText('normal', true).find((line) => !mannerText('normal').includes(line));
    expect(filler).toMatch(/"hmm"/);
    // PANT-3411: a polite front desk never opens its first answer with a filler, and "uhh" is not one of them.
    expect(filler).toContain('never in your first reply');
    expect(filler).not.toMatch(/uhh/i);
    expect(on).toContain(filler);
    expect(off).not.toContain('"hmm"');
    expect(fixedRulesText(true, RULES_VERSION, undefined, 'call', 'normal', true)).toContain(filler);
  });

  it('tells a question about what it can do from other questions', () => {
    for (const said of [
      'So what can you do?',
      'What can you help me with?',
      'How can you help?',
      'what do you offer',
      'What are you for?',
      "What's your job here?",
      'Why are you in this meeting?',
    ]) {
      expect(asksWhatYouDo(said), said).toBe(true);
    }
    for (const said of [
      'What do you do for a living?',
      'I can do Tuesday.',
      'What is the price?',
      'Can you hear me?',
    ]) {
      expect(asksWhatYouDo(said), said).toBe(false);
    }
  });

  it('the notice names at most two missing questions by id, or none once all are answered', () => {
    expect(deskNotice(['name', 'company', 'reason'])).toContain('of: name, company.');
    expect(deskNotice(['reason'])).toContain('of: reason.');
    expect(deskNotice([])).toContain('no screening question is left to ask');
  });

  it('the bridge asks only what the asked-tracker lets through: not on the card, not asked while they are asking', () => {
    // The caller's card answers the company (PANT-3001): it is never the bridge question.
    const asked = createAskedTracker(baseConfig(), new Set(['company']));
    const question = 'So what can you do for me?';
    expect(asked.askable({}, question)).toEqual(['name', 'reason']);
    // The name was asked once; while the caller is asking it is held, so the bridge moves on to the reason.
    asked.noteSaid('May I have your name?');
    expect(asked.askable({}, question)).toEqual(['reason']);
    expect(asked.askable({}, 'I would like to book a call.')).toEqual(['name', 'reason']);
    // Answered in this conversation, it is not asked; asked twice without an answer, it is let go.
    expect(asked.askable({ reason: 'A studio visit' }, 'I would like to book a call.')).toEqual(['name']);
    asked.noteSaid('May I have your name?');
    expect(asked.askable({ reason: 'A studio visit' }, 'Okay.')).toEqual([]);
  });
});

describe('PANT-3003 the local talk test', () => {
  it('"what can you do?" gets the offers and one bridge question, and the notice is not repeated next turn', async () => {
    const script = await loadConvoScript(fixture('what-can-you-do'));
    const model = recordingModel(script.model);
    const run = await runScriptedConversation(script, { config: config(), llm: model });
    expect(run.outcome.kind).toBe(script.expect.outcome);
    for (const text of script.expect.replyContains ?? []) expect(run.transcript).toContain(text);

    const notices = model.requests.map((req) => noticesOf(req.input.context).join(' '));
    expect(notices[0]).toContain(ASKING);
    expect(notices[0]).toContain('ask in one question for what they have not told you yet of: name, company.');
    expect(notices[1]).not.toContain(ASKING);
    expect(notices[2]).not.toContain(ASKING);
    // The notice is code's word: nothing the caller said is in it.
    for (const notice of notices) for (const line of script.caller) expect(notice).not.toContain(line);

    // One rules object, with the offers that are on, on every turn.
    const policy = createScreeningPolicy(config());
    for (const req of model.requests) {
      expect(rulesHash(req.input.rules)).toBe(policy.rulesHash);
      expect(blockOf(req.input.rules.text)).toContain('- see whether we are a fit to work together');
      expect(req.input.rules.text).not.toContain('studio visit');
    }
  });

  it('with name and company already given, the bridge asks for the reason instead', async () => {
    const script = await loadConvoScript(fixture('known-then-asks'));
    const model = recordingModel(script.model);
    const run = await runScriptedConversation(script, { config: config(), llm: model });
    expect(run.outcome.kind).toBe(script.expect.outcome);
    for (const text of script.expect.replyContains ?? []) expect(run.transcript).toContain(text);

    const notices = model.requests.map((req) => noticesOf(req.input.context).join(' '));
    expect(notices[0]).not.toContain(ASKING);
    expect(notices[1]).toContain(ASKING);
    expect(notices[1]).toContain('of: reason.');
    expect(notices[1]).not.toMatch(/of: [^.]*\b(name|company)\b/);
    expect(notices[2]).not.toContain(ASKING);
  });
});
