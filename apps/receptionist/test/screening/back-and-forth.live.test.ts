// PANT-3001 against a real model: the three conversations of back-and-forth.test.ts with Gemini Flash in place of
// the scripted model. It costs a few cents and needs a key, so it runs only by hand:
//
//   CARDEA_LIVE_GEMINI_KEY_FILE=<file with the key> [CARDEA_LIVE_MODEL=gemini-3.5-flash] [CARDEA_LIVE_OUT=<dir>] \
//     npx vitest run apps/receptionist/test/screening/back-and-forth.live.test.ts
//
// What code guarantees is asserted (the company question at most twice, nothing on the card asked again); what
// the model chooses to say is written to CARDEA_LIVE_OUT for a person to read, with a soft check on the price.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type LlmAdapter, Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createAiSdkLlm } from '../../src/adapters/llm/ai-sdk.js';
import { CARD_KEY, type CallerCard } from '../../src/calls/card.js';
import type { MemoryCapability } from '../../src/calls/memory-seam.js';
import { ASK_LIMIT } from '../../src/screening/index.js';
import { answering } from '../answers/support.js';
import { runScriptedConversation } from '../support/scripted-conversation.js';

const KEY_FILE = process.env.CARDEA_LIVE_GEMINI_KEY_FILE;
const MODEL = process.env.CARDEA_LIVE_MODEL ?? 'gemini-3.5-flash';
const OUT = process.env.CARDEA_LIVE_OUT;

const ENTRIES = [
  {
    id: 'offer-audit',
    kind: 'offer',
    title: 'Codebase audit price',
    body: 'A codebase audit is a fixed fee of 2,400 US dollars and takes one week.',
  },
  {
    id: 'offer-fractional-cto',
    kind: 'offer',
    title: 'Fractional CTO price',
    body: 'Fractional CTO work is 6,000 US dollars a month for two days a week.',
  },
  {
    id: 'faq-builds',
    kind: 'faq',
    title: 'How builds are priced',
    body: 'Builds are fixed-price: each one is quoted before work starts, after a short call about the scope.',
  },
] as const;

const CARD: CallerCard = {
  v: 1,
  lines: [
    {
      id: 1,
      kind: 'identity',
      name: 'name',
      value: 'Riley Sample',
      by: 'the caller',
      at: '2026-12-01T10:00:00.000Z',
      calls: ['c1'],
    },
    {
      id: 2,
      kind: 'identity',
      name: 'company',
      value: 'Northbridge Partners',
      by: 'the caller',
      at: '2026-12-01T10:00:00.000Z',
      calls: ['c1'],
    },
    {
      id: 3,
      kind: 'project',
      name: 'audit',
      value: 'asked about a codebase audit',
      by: 'the caller',
      at: '2026-12-01T10:00:00.000Z',
      calls: ['c1'],
    },
  ],
};

const vouched = (card: CallerCard): MemoryCapability => ({
  async get(key) {
    return key === CARD_KEY ? structuredClone(card) : undefined;
  },
  async put() {},
});

const repliesOf = (lines: readonly string[]) =>
  lines.filter((line) => line.startsWith('receptionist: ')).map((line) => line.slice('receptionist: '.length));
const asksCompany = (reply: string) =>
  /\b(company|calling from|who are you with)\b/i.test(reply) && reply.includes('?');

function record(name: string, transcript: string): void {
  if (OUT === undefined) return;
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `${name}.txt`), `model: ${MODEL}\n${transcript}`);
}

describe.skipIf(KEY_FILE === undefined)(`PANT-3001 back-and-forth on ${MODEL}`, () => {
  const llm = (): LlmAdapter =>
    createAiSdkLlm({
      providerId: 'google',
      model: MODEL,
      apiKey: Secret.of(readFileSync(KEY_FILE as string, 'utf8').trim()),
    });
  const setup = async () => {
    const a = await answering();
    await a.add(...ENTRIES.map((entry) => ({ ...entry, visibility: 'public' as const })));
    return a;
  };
  const caller = (name: string, lines: string[]) => ({
    name,
    caller: lines,
    model: [],
    expect: { outcome: 'ended' as const },
  });

  it('a caller asking four questions hears the company question twice at most', async () => {
    const a = await setup();
    const run = await runScriptedConversation(
      caller('repeated-question', [
        'Hi, this is Riley Sample. Do you remember me?',
        'How much is a codebase audit?',
        'And what about fractional CTO work, what does that cost?',
        'Great, thanks.',
        'I would rather not say which company.',
      ]),
      { config: a.config, llm: llm(), answers: a.provider },
    );
    record('repeated-question', run.transcript);
    expect(repliesOf(run.lines).slice(1).filter(asksCompany).length).toBeLessThanOrEqual(ASK_LIMIT);
  }, 120_000);

  it('a returning caller is not asked for the name and company on their card', async () => {
    const a = await setup();
    const run = await runScriptedConversation(
      caller('returning-caller', [
        'Hello again, I am calling about the audit we talked about.',
        'Can you put me through?',
      ]),
      { config: a.config, llm: llm(), answers: a.provider, memory: vouched(CARD) },
    );
    record('returning-caller', run.transcript);
    const replies = repliesOf(run.lines).slice(1);
    expect(replies.some(asksCompany)).toBe(false);
    expect(replies.some((reply) => /\bname\b/i.test(reply) && reply.includes('?'))).toBe(false);
  }, 120_000);

  it('a question about the price of a build is answered with how it is set', async () => {
    const a = await setup();
    const run = await runScriptedConversation(
      caller('price-how-set', ['How much would it cost to build an app with you?']),
      { config: a.config, llm: llm(), answers: a.provider },
    );
    record('price-how-set', run.transcript);
    const first = repliesOf(run.lines)[1] ?? '';
    expect(first).toMatch(/quot/i);
    expect(first).not.toMatch(/do not know|don't know/i);
  }, 120_000);
});
