// PANT-3537 with real models: each caller of callers.ts talks to a stored receptionist through the same code as
// `cardea try`, on a throwaway home. It costs money and needs a key, so it runs only by hand:
//
//   CARDEA_LAYERED_KEY_FILE=<file with a Google key> CARDEA_LAYERED_OUT=<dir> CARDEA_LAYERED_LABEL=after \
//     [CARDEA_LAYERED_FRONT=gemini-3.6-flash] [CARDEA_LAYERED_DEEP=gemini-4-carbon] [CARDEA_LAYERED_ONLY=partner] \
//     npx vitest run --project application test/research/layered-talk/talk.live.test.ts
//
// Then judge.live.test.ts scores two labels side by side. The file runs unchanged on an older checkout, which is
// how the "before" of the ticket was made. Waits stand for the time speech takes, so a background thought has as
// long as it would on a call.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type LlmAdapter, Secret } from '@cardea/conversation';
import { describe, expect, it, vi } from 'vitest';
import { createAiSdkLlm } from '../../../src/adapters/llm/ai-sdk.js';
import { DEFAULT_ANSWER_RULES } from '../../../src/answers/rules.js';
import { storedSettings } from '../../../src/cli/services.js';
import { openKnowledge } from '../../../src/core/knowledge.js';
import { openTrialReceptionist } from '../../../src/core/stored-try.js';
import { defaultSettings } from '../../../src/settings/presets.js';
import { startTryConversation } from '../../../src/tryit/conversation.js';
import { settingsHome } from '../../settings/helpers.js';
import { slug } from '../../store/fixtures.js';
import { testHomeRoot } from '../../support/test-home.js';
import { CALLERS, type TalkCaller } from './callers.js';
import { askGemini, dollars, keyFrom } from './gemini.js';

const KEY_FILE = process.env.CARDEA_LAYERED_KEY_FILE;
const OUT = process.env.CARDEA_LAYERED_OUT ?? '';
const LABEL = process.env.CARDEA_LAYERED_LABEL ?? 'after';
const FRONT = process.env.CARDEA_LAYERED_FRONT ?? 'gemini-3.6-flash';
const DEEP = process.env.CARDEA_LAYERED_DEEP ?? 'gemini-4-carbon';
const ONLY = process.env.CARDEA_LAYERED_ONLY?.split(',');
const RUNS = Number(process.env.CARDEA_LAYERED_RUNS ?? '1');
const CALLER_MODEL = 'gemini-3.6-flash';
const MAX_TURNS = 14;
/** Characters a second of ordinary speech. */
const SPEECH = 16;

const KNOWLEDGE = [
  ['offer', 'What we build', 'Example Studio builds websites, online shops and booking tools for small businesses.'],
  ['offer', 'System review', 'A review of an existing system is a fixed fee of 1,200 US dollars and takes one week.'],
  [
    'faq',
    'How builds are priced',
    'Builds are quoted at a fixed price before work starts, after a short call about the scope. Work that was not in the scope is quoted separately and only starts after the client says yes.',
  ],
  ['faq', 'Opening hours', 'The studio is open on weekdays from nine to five.'],
  [
    'faq',
    'Buying or building',
    'We advise buying a ready-made tool when it covers most of the work, and building only the part that makes a business different. The number of locations and what the last tool could not do usually decide it.',
  ],
  [
    'faq',
    'Working with partners',
    'We work with a few partners. What matters to us is whether their work fits our clients, who looks after the client afterwards and what happens when a client is unhappy. The team settles any terms itself, in writing.',
  ],
  ['faq', 'Charities', 'We take on two charity projects a year and choose them each January.'],
] as const;

interface Line {
  who: 'caller' | 'receptionist';
  text: string;
  /** For the receptionist: how long the caller waited for it, in milliseconds. */
  ms?: number;
}

interface Call {
  model: string;
  ms: number;
  in: number;
  out: number;
  /** What a deep model answered, to read beside the transcript. */
  value?: unknown;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A model that notes each of its calls. */
function counted(inner: LlmAdapter, calls: Call[]): LlmAdapter {
  return {
    ...inner,
    async generate(req) {
      const from = Date.now();
      try {
        const answer = await inner.generate(req);
        calls.push({
          model: inner.model ?? '',
          ms: Date.now() - from,
          in: answer.usage.inputTokens,
          out: answer.usage.outputTokens,
          value: answer.value,
        });
        return answer;
      } catch (error) {
        calls.push({ model: inner.model ?? '', ms: Date.now() - from, in: 0, out: 0, value: String(error) });
        throw error;
      }
    },
    ...(inner.withModel === undefined
      ? {}
      : { withModel: (model: string) => counted((inner.withModel as (m: string) => LlmAdapter)(model), calls) }),
  };
}

async function nextLine(caller: TalkCaller, lines: readonly Line[], key: string) {
  const { value, usd } = await askGemini<{ say: string; hang_up: boolean }>({
    key,
    model: CALLER_MODEL,
    level: 'minimal',
    system: `${caller.brief}\nYou are on the phone with a company's receptionist. Speak as this person would on a call: one or two short sentences, plain speech, no stage directions. Answer what you are asked, one thing at a time, and do not volunteer everything at once. Hang up (hang_up true, with a short goodbye) once the receptionist has said what happens next and has your contact details, or when you would really give up on it.`,
    prompt: `The call so far:\n${lines.map((line) => `${line.who === 'caller' ? 'You' : 'Receptionist'}: ${line.text}`).join('\n')}\n\nWhat do you say next?`,
    schema: {
      type: 'object',
      properties: { say: { type: 'string' }, hang_up: { type: 'boolean' } },
      required: ['say', 'hang_up'],
    },
  });
  return { ...value, usd };
}

describe.skipIf(KEY_FILE === undefined)(`PANT-3537 layered talk, ${LABEL}: ${FRONT} with ${DEEP}`, () => {
  const wanted = CALLERS.filter((caller) => ONLY === undefined || ONLY.includes(caller.id));
  const jobs = wanted.flatMap((caller) => Array.from({ length: RUNS }, (_, run) => ({ caller, run: run + 1 })));

  /** A receptionist of its own for one talk. */
  async function studio(at: number) {
    const root = join(testHomeRoot(), `talk-${at}`);
    mkdirSync(root, { recursive: true });
    vi.stubEnv('CARDEA_HOME', root);
    const h = await settingsHome().finally(() => vi.unstubAllEnvs());
    const document = defaultSettings('full');
    await h.storeBlock('studio', 'type', 'full');
    await h.storeBlock('studio', 'level', 'responding');
    await h.storeBlock('studio', 'response_rules', {
      ...document.response_rules,
      version: 1,
      may_respond: true,
      answers: DEFAULT_ANSWER_RULES,
      screening: {
        version: 1,
        receptionistName: 'Example Studio',
        fitCriteria: ['A client with a project', 'Urgent repairs'],
        questions: [
          { id: 'name', ask: 'May I have your name?', required: true },
          { id: 'company', ask: 'Which company are you with?', required: true },
          { id: 'reason', ask: 'What is the call about?', required: true },
        ],
        forwardTargets: [],
      },
    });
    if (DEEP !== 'default') await h.storeBlock('studio', 'brain', DEEP === 'off' ? { mode: 'quick' } : { model: DEEP });
    const knowledge = await openKnowledge(h.mechanism, h.home, slug('studio'));
    for (const [kind, title, body] of KNOWLEDGE) await knowledge.addEntry({ kind, title, body, public: true });
    await knowledge.close();
    return h;
  }

  async function hold({ caller, run }: (typeof jobs)[number], h: Awaited<ReturnType<typeof studio>>) {
    const key = keyFrom(KEY_FILE as string);
    const runtime = h.mechanism.open(h.home);
    const calls: Call[] = [];
    const model = counted(createAiSdkLlm({ providerId: 'google', model: FRONT, apiKey: Secret.of(key) }), calls);
    const lines: Line[] = [];
    let ended: unknown;
    let usd = 0;
    try {
      const talk = await startTryConversation({
        slug: 'studio',
        timers: { setInterval, clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout) },
        open: (persona) =>
          openTrialReceptionist(
            {
              home: h.home,
              slug: slug('studio'),
              runtime,
              registry: h.mechanism.registry,
              settings: storedSettings,
              llm: model,
            },
            persona,
          ),
      });
      if (talk.openingLine !== undefined) lines.push({ who: 'receptionist', text: talk.openingLine });
      for (let turn = 0; turn < MAX_TURNS && ended === undefined; turn += 1) {
        let hangUp = false;
        let text = caller.opening[turn];
        if (text === undefined) {
          const next = await nextLine(caller, lines, key);
          usd += next.usd;
          text = next.say;
          hangUp = next.hang_up;
        }
        const heard = lines.at(-1)?.text.length ?? 0;
        await sleep(((heard + text.length) / SPEECH) * 1000);
        lines.push({ who: 'caller', text });
        if (hangUp) break;
        const from = Date.now();
        const answer = await talk.say(text);
        if (answer.kind !== 'replies') throw new Error(`the try took "${text}" as ${answer.kind}`);
        for (const reply of answer.replies) lines.push({ who: 'receptionist', text: reply, ms: Date.now() - from });
        ended = answer.ended;
      }
      await talk.end();
    } finally {
      await runtime.close();
    }
    for (const call of calls) usd += dollars(call.model, call.in, call.out);
    mkdirSync(join(OUT, LABEL), { recursive: true });
    const text = lines
      .map((line) => `${line.who}: ${line.text}${line.ms === undefined ? '' : ` [${(line.ms / 1000).toFixed(1)} s]`}`)
      .join('\n');
    const name = join(OUT, LABEL, `${caller.id}-${run}`);
    writeFileSync(
      `${name}.json`,
      JSON.stringify({ caller: caller.id, run, front: FRONT, deep: DEEP, lines, ended, usd, calls }, null, 2),
    );
    writeFileSync(`${name}.txt`, `${text}\n\nended: ${JSON.stringify(ended)}\nUS dollars: ${usd.toFixed(3)}\n`);
    return lines.length;
  }

  it('every caller has a conversation', async () => {
    // Homes one after the other (they share the test's environment), then all the talks at once.
    const homes: Awaited<ReturnType<typeof studio>>[] = [];
    for (const at of jobs.keys()) homes.push(await studio(at));
    const lengths = await Promise.all(jobs.map((job, at) => hold(job, homes[at] as (typeof homes)[number])));
    for (const length of lengths) expect(length).toBeGreaterThan(2);
  }, 1_200_000);
});
