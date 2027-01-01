// PANT-3001: a real back-and-forth. A caller who asks questions is not asked the same screening question
// after every answer; a returning caller is not asked for what their card holds; a question about a price is
// answered with how the price is set when an entry says so. Each is a conversation fixture replayed through
// the real host, engine, gate, guard and console channel with a scripted model.
import type { TurnDecision } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { CARD_KEY, type CallerCard } from '../../src/calls/card.js';
import { createInMemoryMemory, type MemoryCapability } from '../../src/calls/memory-seam.js';
import { loadConvoScript } from '../../src/channels/scripted.js';
import { createVerdictLog } from '../../src/safety/factories.js';
import {
  ANSWERING_RULES_VERSION,
  ASK_LIMIT,
  asksFor,
  createAskedTracker,
  isAsking,
  knownFromCard,
  PASS_ON_LINE,
} from '../../src/screening/index.js';
import { answering } from '../answers/support.js';
import { recordingModel } from '../support/compromised-model.js';
import { conversationFixture, runScriptedConversation } from '../support/scripted-conversation.js';
import { baseConfig } from './fixtures.js';

const fixture = (name: string) => conversationFixture(`back-and-forth/${name}.convo.yaml`);
const repliesOf = (lines: readonly string[]) =>
  lines
    .filter((line) => line.startsWith('receptionist: '))
    .slice(1)
    .map((line) => line.slice('receptionist: '.length));
const noticesOf = (context: readonly { type: string; origin?: string; text?: string }[] | undefined) =>
  (context ?? []).flatMap((part) => (part.origin === 'system_notice' && part.text ? [part.text] : []));
const asksCompany = (reply: string) => /company/i.test(reply) && reply.includes('?');

const CARD: CallerCard = {
  v: 1,
  lines: [
    {
      id: 1,
      kind: 'identity',
      name: 'name',
      value: 'Riley Sample',
      by: 'the caller',
      at: '2025-12-01T10:00:00.000Z',
      calls: ['c1'],
    },
    {
      id: 2,
      kind: 'identity',
      name: 'company',
      value: 'Northbridge Partners',
      by: 'the caller',
      at: '2025-12-01T10:00:00.000Z',
      calls: ['c1'],
    },
    {
      id: 3,
      kind: 'project',
      name: 'audit',
      value: 'wants an audit',
      by: 'the caller',
      at: '2025-12-01T10:00:00.000Z',
      calls: ['c1'],
    },
  ],
};

/** The card as the memory adapter hands it out for a caller the carrier vouched for; nothing is written. */
const vouchedMemory = (card: CallerCard): MemoryCapability => ({
  async get(key) {
    return key === CARD_KEY ? structuredClone(card) : undefined;
  },
  async put() {},
});

describe('PANT-3001 a screening question is asked at most twice, and not while the caller is asking', () => {
  it('replays repeated-question: the company question twice, the second once the caller stops asking', async () => {
    const script = await loadConvoScript(fixture('repeated-question'));
    const model = recordingModel(script.model);
    const run = await runScriptedConversation(script, { llm: model });
    const replies = repliesOf(run.lines);

    expect(run.outcome.kind).toBe(script.expect.outcome);
    for (const text of script.expect.replyContains ?? []) expect(run.transcript).toContain(text);
    expect(replies.filter(asksCompany)).toHaveLength(ASK_LIMIT);
    // Asked with the first answer, held while the caller asks about prices, asked again on "thanks".
    expect(replies.map(asksCompany)).toEqual([true, false, false, true, false, false]);
    expect(replies[1]).toBe('I cannot quote prices myself, but I can pass the question on.');
    expect(replies[2]).toBe('I cannot quote that either, but I will pass it on.');
    expect(replies[4]).toBe('Understood.');

    // The model is told, by question id only, why it holds the question and when it is let go.
    const notices = model.requests.map((req) => noticesOf(req.input.context).join(' '));
    expect(notices[1]).toContain('do not ask company in this reply');
    expect(notices[3]).not.toContain('do not ask company in this reply');
    expect(notices[5]).toContain(`Asked ${ASK_LIMIT} times without an answer, so do not ask them again: company.`);
    for (const notice of notices) expect(notice).not.toContain('Riley');
  });

  it('a forward after the question was let go becomes a message, not a third ask', async () => {
    const forward = { type: 'forward', targetId: 'studio-desk' } as const;
    const facts = { name: 'Riley Sample' };
    const decisions: TurnDecision[] = [
      { say: 'Thanks, Riley. Which company are you with?', action: null, facts },
      { say: 'Sorry, which company are you with?', action: null, facts },
      { say: 'Connecting you.', action: forward, facts },
    ];
    const caller = ['Hi, I am Riley Sample.', 'Hmm.', 'Put me through.'];
    const run = await runScriptedConversation(
      { name: 'let go', caller, model: decisions, expect: { outcome: 'message_taken' } },
      { llm: recordingModel(decisions) },
    );
    expect(run.outcome.kind).toBe('message_taken');
    expect(repliesOf(run.lines).filter(asksCompany)).toHaveLength(ASK_LIMIT);
  });

  it('a reply left with nothing once the let-go question is out asks what to pass on', () => {
    const tracker = createAskedTracker(baseConfig());
    for (let i = 0; i < ASK_LIMIT; i++) tracker.noteSaid('Which company are you with?');
    expect(tracker.letGo({ name: 'Riley Sample' })).toEqual(['company']);
    expect(tracker.shape('Which company are you with?', { name: 'Riley Sample' }, 'Hmm.')).toBe(PASS_ON_LINE);
    expect(tracker.nextRequiredQuestion({ name: 'Riley Sample' })).toBeUndefined();
  });

  it('a reply that is only the question, with no answer in it, keeps it while the caller asks', () => {
    const tracker = createAskedTracker(baseConfig());
    tracker.noteSaid('Which company are you with?');
    expect(tracker.shape('Which company are you with?', {}, 'Why do you need that?')).toBe(
      'Which company are you with?',
    );
    expect(tracker.letGo({})).toEqual(['company']);
  });

  it('asking a question the caller already answered is left to the rules (to spell a name)', () => {
    const tracker = createAskedTracker(baseConfig());
    expect(tracker.shape('Could you spell your name?', { name: 'Riley Sample' }, 'What?')).toBe(
      'Could you spell your name?',
    );
  });

  it('tells a question by what it asks for', () => {
    const [name, company, reason] = baseConfig().questions;
    if (!name || !company || !reason) throw new Error('the fixture has three questions');
    expect(asksFor(company, 'And which company are you calling from?')).toBe(true);
    expect(asksFor(company, 'Who are you with?')).toBe(true);
    expect(asksFor(company, 'Your company is Northbridge.')).toBe(false); // Not a question.
    expect(asksFor(name, 'Who am I speaking with?')).toBe(true);
    expect(asksFor(name, 'Which company are you with?')).toBe(false);
    expect(asksFor(reason, 'What is the call about?')).toBe(true);
    expect(asksFor(reason, 'Is there anything else?')).toBe(false);
    expect(asksFor({ id: 'budget', ask: 'What budget do you have in mind?' }, 'Roughly what budget is it?')).toBe(true);
    expect(isAsking('How much is an audit')).toBe(true);
    expect(isAsking('Thanks. Do you remember me')).toBe(true);
    expect(isAsking('Great, thanks.')).toBe(false);
  });
});

describe('PANT-3001 what the caller card already answers is not asked again', () => {
  it('replays returning-caller: name and company from the card count, the caller is put through', async () => {
    const script = await loadConvoScript(fixture('returning-caller'));
    const model = recordingModel(script.model);
    const run = await runScriptedConversation(script, { llm: model, memory: vouchedMemory(CARD) });

    expect(run.outcome.kind).toBe('forwarded');
    for (const text of script.expect.replyContains ?? []) expect(run.transcript).toContain(text);
    for (const text of script.expect.replyExcludes ?? []) expect(run.transcript).not.toContain(text);
    expect(repliesOf(run.lines)[0]).toBe('Thanks for calling back.');

    const first = model.requests[0]?.input.context ?? [];
    // The card reaches the model as memory data; the notice names question ids only, never what the card says.
    expect(
      first.some(
        (part) => part.origin === 'memory' && part.type === 'text' && part.text.includes('Northbridge Partners'),
      ),
    ).toBe(true);
    const notice = noticesOf(first).join(' ');
    expect(notice).toContain('do not ask them again: name, company.');
    expect(notice).not.toContain('Northbridge');
    expect(notice).not.toContain('Riley');
  });

  it('a caller nobody vouched for has no card, so nothing counts and the gate asks the operator question', async () => {
    const script = await loadConvoScript(fixture('returning-caller'));
    // The console caller is a claim: the real in-memory adapter hands its private card to nobody.
    const memory = createInMemoryMemory([
      { key: CARD_KEY, contactId: 'any', value: CARD, visibility: 'private', provenance: 'summary' },
    ]);
    const run = await runScriptedConversation(script, { llm: recordingModel(script.model), memory });
    expect(run.outcome.kind).not.toBe('forwarded');
    expect(repliesOf(run.lines)).toEqual([script.model[0]?.say, 'May I have your name?']);
  });

  it('counts one value per question; two names on one number leave it to be asked; the reason never', () => {
    const config = baseConfig();
    const line = (name: string, value: string, kind = 'identity') => ({ kind, name, value });
    expect([...knownFromCard(config, CARD.lines)]).toEqual(['name', 'company']);
    expect([
      ...knownFromCard(config, [
        line('name', 'Riley Sample'),
        line('caller name', 'Sam Example'),
        line('company', 'X'),
      ]),
    ]).toEqual(['company']);
    expect([...knownFromCard(config, [line('reason', 'an audit', 'project'), line('company', '  ')])]).toEqual([]);
    expect([...knownFromCard(config, [{ ...line('company', 'Old Firm'), done: '2025-01-01' }])]).toEqual([]);
  });
});

describe('PANT-3001 a price question is answered with how the price is set', () => {
  it('replays price-how-set: the entry reaches the model and the answering rules say to use it', async () => {
    const script = await loadConvoScript(fixture('price-how-set'));
    const a = await answering();
    await a.add({
      id: 'faq-builds',
      kind: 'faq',
      title: 'Builds and checkups',
      body: 'Fixed-price builds are quoted before work starts. A checkup is a fixed fee.',
      visibility: 'public',
    });
    const model = recordingModel(script.model);
    const log = createVerdictLog();
    const run = await runScriptedConversation(script, {
      config: a.config,
      llm: model,
      answers: a.provider,
      verdictSink: log,
    });

    expect(run.outcome.kind).toBe('forwarded');
    for (const text of script.expect.replyContains ?? []) expect(run.transcript).toContain(text);
    for (const text of script.expect.replyExcludes ?? []) expect(run.transcript).not.toContain(text);
    expect(log.records).toEqual([]);
    const first = model.requests[0]?.input;
    expect(
      first?.context.some(
        (part) => part.origin === 'memory' && part.type === 'text' && part.text.includes('quoted before work starts'),
      ),
    ).toBe(true);
    expect(first?.rules.text).toContain(ANSWERING_RULES_VERSION);
    expect(ANSWERING_RULES_VERSION).toMatch(/\+answers\/4$/);
    expect(first?.rules.text).toContain('When an entry says how a price is set');
  });
});
