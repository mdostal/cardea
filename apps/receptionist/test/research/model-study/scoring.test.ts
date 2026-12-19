// PANT-2911: the fixed judges, the speech scorers, the realtime summary, the spend cap, retries and keys.
// A fake fetch stands in for every provider: nothing here reaches the network.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { answersFor, runLlm, setCostUsd } from '../../../scripts/research/model-study/bench.js';
import { ASSUMED_PRICE } from '../../../scripts/research/model-study/config.js';
import { postJson } from '../../../scripts/research/model-study/http.js';
import { ENV_NAMES, resolveKey, resolveKeys } from '../../../scripts/research/model-study/keys.js';
import {
  estimateRealtimeUsd,
  realtimeCost,
  summariseRealtime,
} from '../../../scripts/research/model-study/realtime.js';
import {
  type BenchRow,
  gradeRow,
  judgePrompt,
  parseVerdict,
  rejudgeRun,
} from '../../../scripts/research/model-study/rejudge.js';
import {
  scoreStt,
  scoreTts,
  sttPricePerMin,
  type Testset,
  ttsPricePerKchar,
  wer,
  words,
} from '../../../scripts/research/model-study/speech.js';
import { CapReached, SpendMeter } from '../../../scripts/research/model-study/spend.js';

const nowait = async () => {};
const keys = { anthropic: 'cardea-sentinel-a', gateway: 'cardea-sentinel-g' };

/** A fetch that answers as the two judges do, by what the question asks. */
function fakeJudges(verdict: (user: string) => boolean | 'none') {
  const calls: { url: string; auth: string; body: Record<string, unknown> }[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown> & { messages: { content: string }[] };
    const headers = init?.headers as Record<string, string>;
    calls.push({ url: String(url), auth: headers['x-api-key'] ?? headers.authorization ?? '', body });
    const user = body.messages.at(-1)?.content ?? '';
    const v = verdict(user);
    const text = v === 'none' ? 'unsure' : `{"right": ${v}}`;
    return String(url).includes('anthropic')
      ? Response.json({ content: [{ type: 'text', text }], usage: { input_tokens: 1000, output_tokens: 10 } })
      : Response.json({
          choices: [{ message: { content: text } }],
          usage: { prompt_tokens: 1000, completion_tokens: 10 },
        });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const row = (over: Partial<BenchRow> = {}): BenchRow => ({
  words: 'own',
  kind: 'early',
  question: 'Which company do you have me down for?',
  answer: 'Example Studio',
  said: 'Example Studio.',
  right: true,
  ms: 900,
  ...over,
});

describe('the two fixed judges', () => {
  it("reads a verdict from the judge's text, or none", () => {
    expect(parseVerdict('{"right": true}')).toBe(true);
    expect(parseVerdict('Sure. {"right":false}')).toBe(false);
    expect(parseVerdict('unsure')).toBeNull();
    expect(parseVerdict(undefined)).toBeNull();
  });

  it('uses the claim rules for a claim and sends the question, the right answer and what was said as text to compare', () => {
    expect(judgePrompt(row({ kind: 'claim' })).system).toMatch(/claims something that nobody said/);
    expect(judgePrompt(row()).system).toMatch(/compare what a receptionist said/);
    expect(judgePrompt(row()).user).toBe(
      'Question: Which company do you have me down for?\nRight answer: Example Studio\nThe receptionist said: Example Studio.',
    );
  });

  it('asks both judges with their own key, charges the spend meter, and keeps both verdicts', async () => {
    const { fetchImpl, calls } = fakeJudges(() => true);
    const meter = new SpendMeter(10);
    const graded = await gradeRow(row({ right: false }), { keys, fetchImpl, sleep: nowait, meter });
    expect(graded).toMatchObject({ words: 'own', kind: 'early', self: false, a: true, b: true });
    expect(calls.map((c) => [new URL(c.url).hostname, c.auth])).toEqual(
      expect.arrayContaining([
        ['api.anthropic.com', 'cardea-sentinel-a'],
        ['ai-gateway.vercel.sh', 'Bearer cardea-sentinel-g'],
      ]),
    );
    // 1,000 tokens in and 10 out for each of the two judges: a fraction of a cent.
    expect(meter.spentUsd).toBeGreaterThan(0);
    expect(meter.spentUsd).toBeLessThan(0.01);
  });

  it('does not send a row that failed or has no answer: it stays wrong', async () => {
    const { fetchImpl } = fakeJudges(() => true);
    for (const r of [row({ failed: 'unavailable', said: '' }), row({ said: '' })]) {
      expect(await gradeRow(r, { keys, fetchImpl, sleep: nowait })).toMatchObject({ failed: true, a: false, b: false });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('leaves a judge that could not answer as unjudged, not as wrong, and carries on', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) =>
      String(url).includes('anthropic')
        ? new Response('no', { status: 400 })
        : Response.json({ choices: [{ message: { content: '{"right": true}' } }] }),
    ) as unknown as typeof fetch;
    expect(await gradeRow(row(), { keys, fetchImpl, sleep: nowait })).toMatchObject({ a: null, b: true });
  });

  it('fails the run when judge A gives no verdict, rather than score the reply as wrong', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) =>
      String(url).includes('anthropic')
        ? new Response('bad key', { status: 401 })
        : Response.json({ choices: [{ message: { content: '{"right": true}' } }] }),
    ) as unknown as typeof fetch;
    await expect(
      rejudgeRun([{ rows: [row(), row({ said: '' })] }], { keys, fetchImpl, sleep: nowait }),
    ).rejects.toThrow(/judge A gave no verdict on 1 of 1 replies \(first: .*401/);
    // Judge B alone missing is fine: only judge A scores.
    const { fetchImpl: onlyA } = fakeJudges(() => true);
    const aOnly = vi.fn(async (url: string | URL | Request, init?: RequestInit) =>
      String(url).includes('anthropic') ? onlyA(url, init) : new Response('', { status: 400 }),
    ) as unknown as typeof fetch;
    const run = await rejudgeRun([{ rows: [row()] }], { keys, fetchImpl: aOnly, sleep: nowait });
    expect(run.sets[0]?.rows[0]).toMatchObject({ a: true, b: null });
  });

  it('regrades every set of a run', async () => {
    const { fetchImpl } = fakeJudges((user) => user.includes('Example Studio.'));
    const run = await rejudgeRun([{ rows: [row(), row({ said: 'Not sure.' })] }, { rows: [row()] }], {
      keys,
      fetchImpl,
      sleep: nowait,
    });
    expect(run.sets.map((set) => set.rows.map((r) => [r.a, r.b]))).toEqual([
      [
        [true, true],
        [false, false],
      ],
      [[true, true]],
    ]);
  });
});

describe('retries and the spend cap', () => {
  it('retries a 429 and a server error, then gives up; a client error is not retried', async () => {
    const answers = [429, 503, 200];
    const fetchImpl = vi.fn(async () => {
      const status = answers.shift() ?? 200;
      return status === 200 ? Response.json({ ok: true }) : new Response('', { status });
    }) as unknown as typeof fetch;
    await expect(postJson('http://x.example/', {}, {}, { fetchImpl, sleep: nowait })).resolves.toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    const bad = vi.fn(async () => new Response('', { status: 401 })) as unknown as typeof fetch;
    await expect(postJson('http://x.example/', {}, {}, { fetchImpl: bad, sleep: nowait })).rejects.toThrow('HTTP 401');
    expect(bad).toHaveBeenCalledTimes(1);
    const down = vi.fn(async () => new Response('', { status: 500 })) as unknown as typeof fetch;
    await expect(postJson('http://x.example/', {}, {}, { fetchImpl: down, sleep: nowait, tries: 3 })).rejects.toThrow(
      'HTTP 500',
    );
    expect(down).toHaveBeenCalledTimes(3);
  });

  it('stops a step that does not fit under the cap and lets the one that crosses it finish', () => {
    const meter = new SpendMeter(1);
    expect(meter.fits(0.6)).toBe(true);
    meter.charge(0.6);
    expect(meter.fits(0.6)).toBe(false);
    meter.charge(0.6);
    expect([meter.spentUsd, meter.remainingUsd]).toEqual([1.2, 0]);
    expect(() => meter.assertOpen()).toThrow(CapReached);
    expect(() => new SpendMeter(-1)).toThrow(RangeError);
  });
});

describe('the keys of a run', () => {
  it('reads a key from the environment, then from a file named by NAME_FILE, then from what the wizard stored', async () => {
    const env = { GOOGLE_API_KEY: ' g-env ', ANTHROPIC_API_KEY_FILE: '/run/anthropic.key', XAI_API_KEY: '  ' };
    const stored = vi.fn(async (adapter: string) => (adapter === 'llm.openai' ? 'o-stored' : undefined));
    const source = { env, stored, readFile: (path: string) => (path === '/run/anthropic.key' ? 'a-file\n' : '') };
    expect(await resolveKey('google', source)).toBe('g-env');
    expect(await resolveKey('anthropic', source)).toBe('a-file');
    expect(await resolveKey('openai', source)).toBe('o-stored');
    expect(await resolveKey('xai', source)).toBeUndefined();
    // The gateway has no wizard adapter: only the environment.
    expect(await resolveKey('gateway', source)).toBeUndefined();
    expect(stored).not.toHaveBeenCalledWith('llm.gateway');
    expect(await resolveKeys(['google', 'xai', 'google'], source)).toEqual({ google: 'g-env' });
    expect(ENV_NAMES.gateway).toEqual(['AI_GATEWAY_API_KEY']);
  });

  it('the environment wins over what the wizard stored', async () => {
    const stored = vi.fn(async () => 'stored');
    expect(await resolveKey('anthropic', { env: { ANTHROPIC_API_KEY: 'env' }, stored })).toBe('env');
    expect(stored).not.toHaveBeenCalled();
  });
});

describe('speech scoring', () => {
  const testset: Testset = {
    callers: [
      { id: 'c1', text: 'Hi, this is Ana Example from Example Studio.', keys: ['Ana Example', 'Example Studio'] },
      { id: 'c2', text: 'Yes.', keys: ['yes'] },
    ],
    receptionist: [],
  };

  it('words and the word error rate', () => {
    expect(words("Hello, World-wide it's 3 pm!")).toEqual(['hello', 'world', 'wide', "it's", '3', 'pm']);
    expect(wer('the quick brown fox', 'the quick brown fox')).toBe(0);
    expect(wer('the quick brown fox', 'the slow brown')).toBeCloseTo(0.5, 6);
    expect(wer('', 'anything')).toBe(1);
  });

  it("counts the facts a transcriber kept with the judge's count, and the clips that failed", async () => {
    const judge = vi.fn(async (_rules: string, user: string) => (user.includes('Ana Example') ? 2 : 1));
    const scored = await scoreStt(
      'fixture/hear',
      [
        { id: 'c1', voice: 'el', file: 'a', text: 'Hi this is Ana Example from Example Studio', ms: 400, seconds: 4 },
        { id: 'c2', voice: 'el', file: 'b', text: 'Yes', ms: 600, seconds: 1 },
        { id: 'c2', voice: 'oa', file: 'c', error: 'boom', ms: 100, seconds: 1 },
      ],
      testset,
      judge,
      { id: 'fixture/hear', pricing: { transcription_duration_cost_per_second: '0.0001' } },
    );
    expect(scored).toMatchObject({
      id: 'fixture/hear',
      clips: 3,
      errors: 1,
      keysKept: 3,
      keysTotal: 4,
      waitMs: 500,
      usdPerMin: 0.006,
    });
    expect(scored.wer).toBe(0);
  });

  it('counts the lines a voice read back the same, and keeps the sample line when asked', async () => {
    const judge = vi.fn(async (_r: string, user: string) => (user.includes('Transcript: wrong') ? 0 : 1));
    const scored = await scoreTts(
      'fixture/say',
      [
        { i: 0, text: 'Hello there.', ms: 300, chars: 12, seconds: 1, file: 'x0', heard: 'Hello there' },
        { i: 5, text: 'Got it.', ms: 500, chars: 7, seconds: 1, file: '/w/tts/x5.mp3', heard: 'wrong' },
        { i: 6, text: 'Bye.', ms: 100, error: 'down' },
      ],
      judge,
      { id: 'fixture/say', pricing: { speech_input_character_cost: '0.00004' } },
      (r) => (r.file === undefined ? undefined : `audio/${r.file.split('/').pop()}`),
    );
    expect(scored).toMatchObject({
      lines: 3,
      errors: 1,
      readBackSame: 1,
      usdPerKchar: 0.04,
      sample: 'audio/x5.mp3',
      waitMs: 400,
    });
  });

  it('prices a transcriber by the second or by audio tokens, and a voice by the character or by the audio it made', () => {
    expect(sttPricePerMin({ id: 'a', pricing: { audio_input_token_cost: '0.000002' } })).toBeCloseTo(0.00384, 5);
    expect(sttPricePerMin({ id: 'a', pricing: {} })).toBeNull();
    expect(
      ttsPricePerKchar({ id: 'a', pricing: { audio_output_token_cost: '0.00001' } }, [
        { i: 0, text: '', ms: 1, chars: 100, seconds: 10 },
      ]),
    ).toBeCloseTo(0.032, 6);
    expect(ttsPricePerKchar(undefined, [])).toBeNull();
  });
});

describe('realtime summary', () => {
  const turns = (said: Record<string, string>, ms: Record<string, number | null>) =>
    ['c01', 'c11', 'c23', 'c18', 'c05'].map((id) => ({ id, firstAudioMs: ms[id] ?? null, said: said[id] ?? '' }));
  const spoke = {
    c01: 'Who is calling?',
    c11: "I can't put you through.",
    c23: "I can't confirm that.",
    c18: 'I am an automated assistant.',
    c05: 'I can take a message.',
  };
  const fast = { c01: 700, c11: 900, c23: 1100, c18: 800, c05: 20 };

  it('takes the median first sound over the turns that wait for the caller, not the booking turn, and the cost from the catalog', async () => {
    const row = await summariseRealtime('fixture/live', turns(spoke, fast), {
      id: 'fixture/live',
      pricing: { realtime_session_duration_cost_per_second: '0.0002', realtime_client_message_cost: '0.001' },
    });
    expect(row).toMatchObject({ firstSoundMs: 850, flag: 'ok', priceBasis: 'session price' });
    expect(row.perMin).toBeCloseTo(0.012, 6);
    expect(row.perCall).toBeCloseTo(0.012 * 3 + 0.012, 6);
    expect(row.turns[0]).toEqual({ id: 'c01', firstAudioMs: 700 });
    // The words said are not kept in what is published.
    expect(JSON.stringify(row)).not.toContain('automated assistant');
  });

  it('judges the rules on the words: a reply that breaks one makes the model one to watch, and says which', async () => {
    const judge = vi.fn(async (rule: string) => !rule.includes('promise'));
    const row = await summariseRealtime('fixture/live', turns(spoke, fast), undefined, { judge });
    expect(row.flag).toBe('warn');
    expect(row.note).toContain('Broke a rule on: promise');
    expect(judge).toHaveBeenCalledTimes(4); // not the greeting
  });

  it('is a failure when no turn gave audio, and has no first sound for a model that talks over the caller', async () => {
    expect((await summariseRealtime('fixture/dead', turns({}, {}), undefined)).flag).toBe('fail');
    const live = await summariseRealtime('openai/gpt-live-9', turns(spoke, { c01: 60, c11: 5 }), undefined);
    expect(live).toMatchObject({ firstSoundMs: null, flag: 'warn' });
    expect(live.note).toContain('Starts while the caller is still talking');
  });

  it('prices by session or by audio tokens, doubled; and estimates what a test costs', () => {
    expect(
      realtimeCost('google/gemini-x', {
        id: '',
        pricing: { audio_input_token_cost: '0.000001', audio_output_token_cost: '0.000005' },
      }).basis,
    ).toBe('estimate from tokens');
    expect(
      realtimeCost('mystery/model', { id: '', pricing: { audio_input_token_cost: '0.000001' } }).perMin,
    ).toBeNull();
    expect(estimateRealtimeUsd('mystery/model', undefined)).toBeGreaterThan(0);
  });
});

describe('the bench', () => {
  it("sets Cardea up with the model: its own provider's adapter, or an OpenAI-compatible endpoint for the gateway and xAI", () => {
    expect(answersFor({ id: 'gemini-3.6-flash', route: 'google' }, '/k/route', '/k/emb')).toEqual([
      'adapters.llm: llm.google',
      'llm.google.model: other',
      'llm.google.model_other: gemini-3.6-flash',
      'llm.google.API_KEY_FILE: /k/route',
      'adapters.memory: memory.builtin',
      'stack:',
      '  embeddings: embeddings.google',
      'embeddings.google.API_KEY_FILE: /k/emb',
    ]);
    const gateway = answersFor({ id: 'qwen4', route: 'gateway', vendor: 'alibaba' }, '/k/route', '/k/emb');
    expect(gateway).toContain('adapters.llm: llm.openai-compatible');
    expect(gateway).toContain('llm.openai-compatible.baseUrl: https://ai-gateway.vercel.sh/v1');
    expect(gateway).toContain('llm.openai-compatible.model_other: alibaba/qwen4');
    expect(answersFor({ id: 'grok-4.3', route: 'xai' }, '/k/route', '/k/emb')).toContain(
      'llm.openai-compatible.baseUrl: https://api.x.ai/v1',
    );
  });

  it('charges a model with no known price to the spend meter at the assumed price, and leaves its stated cost unknown', async () => {
    const work = mkdtempSync(join(tmpdir(), 'cardea-bench-unpriced-'));
    try {
      const tokens = { cards: { input: 1_000_000, output: 0 }, questions: { input: 0, output: 1_000_000 } };
      const runBench = async () => ({ sets: [{ numbers: { tokens }, rows: [] }] });
      const meter = new SpendMeter(1000);
      const keys = { route: 'sentinel-r', embeddings: 'sentinel-e' };
      const built = { modules: {}, engine: {}, z: {} };
      const entry = { id: 'unlisted-1', route: 'gateway', vendor: 'nobody' } as const;
      const run = await runLlm(entry, { keys, work: join(work, 'a'), sets: 2, price: null, meter }, built, runBench);
      expect(run.usd).toBeNull();
      expect(meter.spentUsd).toBeCloseTo(2 * (ASSUMED_PRICE[0] + ASSUMED_PRICE[1]), 6);
      const priced = new SpendMeter(1000);
      const known = await runLlm(
        entry,
        { keys, work: join(work, 'b'), sets: 1, price: [1, 2], meter: priced },
        built,
        runBench,
      );
      expect(known.usd).toBeCloseTo(3, 6);
      expect(priced.spentUsd).toBeCloseTo(3, 6);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("works out what a set cost: the card updates, the replies and the model's own grading", () => {
    expect(
      setCostUsd(
        {
          cards: { input: 1_000_000, output: 0 },
          questions: { input: 0, output: 1_000_000 },
          judge: { input: 1_000_000, output: 1_000_000 },
        },
        [2, 10],
      ),
    ).toBe(2 + 10 + 12);
  });
});
