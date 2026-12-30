// M6.40: the memory test of scripts/research runs whole with a fake model, so that it does not rot.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LlmRequest } from '@cardea/conversation';
import * as engine from '@cardea/conversation';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { CALLERS_FILE, historyOf, MODULES, runBench } from '../../../../scripts/research/memory-bench.mjs';
import * as adapters from '../../src/adapters/index.js';
import * as memoryWriter from '../../src/calls/memory-writer.js';
import * as sqliteStore from '../../src/calls/sqlite-store.js';
import * as program from '../../src/cli/program.js';
import * as services from '../../src/cli/services.js';
import * as main from '../../src/core/main.js';
import * as contactId from '../../src/knowledge/contact-id.js';
import * as operations from '../../src/operations/index.js';
import * as rules from '../../src/screening/rules-text.js';
import * as contactSalt from '../../src/store/contact-salt.js';
import * as storage from '../../src/store/storage.js';

const modules = {
  adapters,
  contactId,
  contactSalt,
  main,
  memoryWriter,
  operations,
  program,
  rules,
  services,
  sqliteStore,
  storage,
};
const data = JSON.parse(readFileSync(CALLERS_FILE, 'utf8'));
const out = mkdtempSync(join(tmpdir(), 'cardea-bench-test-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

const textOf = (req: LlmRequest<unknown>, origin: string): string =>
  req.input.context.flatMap((part) => (part.type === 'text' && part.origin === origin ? [part.text] : [])).join('\n');

/** Writes one line about the assistant on the card, repeats a reference it is given, and judges by the words. */
const fake = {
  id: 'llm.openai-compatible',
  async generate(req: LlmRequest<unknown>) {
    const remembered = textOf(req, 'memory');
    const assistant = /ask for my assistant, (\w+)/.exec(textOf(req, 'party'))?.[1];
    const line = { op: 'add', line: 0, kind: 'contact', name: 'assistant', by: 'the caller', on: '' };
    const answer = /Right answer: (.*)/.exec(textOf(req, 'system_notice'))?.[1];
    const known = [/assistant[^.]*?([A-Z]\w+)\b/.exec(remembered)?.[1], ...(remembered.match(/[A-E]\d{4}/g) ?? [])];
    const result = textOf(req, 'brain');
    const thought = { ask: result ? null : 'What was agreed?', add: [], drop: [], told: result ? ['t1'] : [] };
    const value = [
      { found: true, answer: 'Blue paper.' },
      {
        say: result.includes('Blue paper') ? 'I found blue paper.' : 'Let me check.',
        action: null,
        facts: {},
        thought,
      },
      { changes: assistant === undefined ? [] : [{ ...line, value: assistant }] },
      { right: answer !== undefined && textOf(req, 'party').includes(answer) },
      { say: `I noted ${known.filter(Boolean).slice(0, 8).join(', ')}.`, action: null, facts: {} },
    ]
      // A turn on a receptionist with seller limits also says whether the caller is pitching.
      .flatMap((one) => [one, { ...one, pitch: false }, { ...one, brings: 'work' }])
      .find((one) => req.schema.safeParse(one).success);
    return { value, usage: { inputTokens: 100, outputTokens: 10 }, finishReason: 'stop', model: 'fake' };
  },
};

describe('the memory bench (M6.40)', () => {
  it('has five callers with 40 calls, some of them long, 45 questions in two wordings and 10 claims', () => {
    expect(Object.keys(modules).sort()).toEqual(Object.keys(MODULES).sort());
    const all = data.callers.map((_: unknown, index: number) => historyOf(data, index));
    for (const { calls } of all) {
      expect(calls).toHaveLength(40);
      const sizes = calls.map(({ turns }: { turns: { text: string }[] }) => turns.map((t) => t.text).join('').length);
      expect(sizes.filter((size: number) => size > 4000)).toHaveLength(data.long_calls.length);
    }
    // Asked a week after the last call, and the date agreed in the end lies after the day of the run.
    const today = new Date('2027-03-01T08:00:00.000Z');
    const one = historyOf(data, 0, today);
    expect(one.calls.at(-1)?.at).toBe('2027-02-22T10:00:00.000Z');
    expect(one.questions.find(({ kind }) => kind === 'changed')?.answer).toBe('5 April 2027');
    expect(one.calls[data.date_moves_in + 2]?.turns.map((turn) => turn.text).join(' ')).toContain('5 April 2027');
    // No call names the day of another call: a question names the day it was said on.
    for (const { calls } of all) {
      const days = new Set(
        calls.map(({ at }: { at: string }) =>
          new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }),
        ),
      );
      for (const { at, turns } of calls) {
        const own = new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
        const named = turns.flatMap(({ text }: { text: string }) => text.match(/\b\d{1,2} [A-Z][a-z]+\b/g) ?? []);
        expect(named.filter((one: string) => one !== own && days.has(one))).toEqual([]);
      }
    }
    const questions = all.flatMap((one: ReturnType<typeof historyOf>) => one.questions);
    expect(questions.filter(({ words }: { words: string }) => words === 'other')).toHaveLength(45);
    expect(questions).toHaveLength(100);
    // Two claims per caller that nothing in the calls supports.
    expect(questions.filter(({ kind }: { kind: string }) => kind === 'claim')).toHaveLength(10);
  });

  it('scores what the caller heard after delegation and counts both models separately', async () => {
    const written = await runBench({
      modules,
      engine,
      z,
      brain: 'strong',
      sets: 1,
      out,
      data: {
        ...data,
        callers: data.callers.slice(0, 1),
        weeks: 4,
        date_moves_in: 2,
        asked_about: [1],
        long_calls: [],
      },
      answers: [
        'adapters.llm: llm.openai-compatible',
        'llm.openai-compatible.baseUrl: "http://127.0.0.1:9/v1"',
        'llm.openai-compatible.model: llama3.2',
      ],
      adapters: adapters.ADAPTERS.map((adapter) =>
        adapter.id === fake.id ? { ...adapter, create: async () => ({ ...fake, withModel: () => fake }) } : adapter,
      ),
    });
    expect(written).toMatchObject({ rules: rules.RULES_VERSION, model: 'llama3.2' });
    const set = written.sets[0];
    const count = set?.rows.length ?? 0;
    expect(count).toBeGreaterThan(0);
    expect(set?.rows[0]?.said).toBe('Let me check. I found blue paper.');
    expect(set?.numbers).toMatchObject({
      combined: `0/${count}`,
      reply_ms: expect.any(Number),
      brain_ms: expect.any(Number),
      delegated: count,
      // Each question: the answer handed over, and notes for the talk before and after it (D134).
      tokens: { brain: { calls: 3 * count }, questions: { calls: 2 * count } },
    });
    expect(readFileSync(join(out, 'results.md'), 'utf8')).toContain('Front + brain');
  });
  it('runs on two callers and writes the table and the JSON without network', async () => {
    const written = await runBench({
      modules,
      engine,
      z,
      // Fewer calls than a real run: what is proved here is that every part runs, and a busy machine
      // (the whole suite at once) must not push it past its time.
      data: {
        ...data,
        callers: data.callers.slice(0, 2),
        weeks: 10,
        date_moves_in: 5,
        asked_about: [2, 7],
        long_calls: [3],
      },
      answers: [
        'adapters.llm: llm.openai-compatible',
        'llm.openai-compatible.baseUrl: "http://127.0.0.1:9/v1"',
        'llm.openai-compatible.model: llama3.2',
      ],
      adapters: adapters.ADAPTERS.map((adapter) =>
        adapter.id === fake.id ? { ...adapter, create: async () => fake } : adapter,
      ),
      sets: 1,
      price: [1, 2],
      out,
    });
    const [set] = written.sets;
    expect(set?.rows).toHaveLength(32);
    expect(set?.numbers).toMatchObject({ claims: expect.stringMatching(/^\d\/4$/) });
    expect(set?.numbers).toMatchObject({ card_updates: { done: 24 }, tokens: { cards: { calls: 24, input: 2400 } } });
    const right = set?.rows.filter((row) => row.right) ?? [];
    // From the card, and from the search of the earlier calls.
    expect(right.some((row) => row.kind === 'early')).toBe(true);
    expect(right.some((row) => row.kind === 'detail')).toBe(true);
    expect(right.every((row) => row.given)).toBe(true);
    expect(set?.rows.some((row) => !row.right)).toBe(true);

    expect(readdirSync(out).sort()).toEqual(['results.json', 'results.md']);
    expect(JSON.parse(readFileSync(join(out, 'results.json'), 'utf8')).sets[0].rows).toHaveLength(32);
    expect(readFileSync(join(out, 'results.md'), 'utf8')).toMatch(/\| Right, in other words \| \d+\/14 /);
  }, 180_000);

  // PANT-2911: the model study runs 37 models through this bench, so one provider error must not stop a run.
  it('retries a provider error twice, and counts a question that still fails as wrong, marked failed', async () => {
    const tried = new Set<string>();
    const unavailable = () => Object.assign(new Error('down'), { retryable: true, kind: 'unavailable' });
    const flaky = {
      ...fake,
      async generate(req: LlmRequest<unknown>) {
        const party = textOf(req, 'party');
        // The judge never grades this question (the conversation itself would swallow an error into "I did not catch
        // that"); every other call fails once, then works.
        if (textOf(req, 'system_notice').includes('Question: Which company')) throw unavailable();
        const key = `${party}|${textOf(req, 'memory').length}|${textOf(req, 'system_notice')}`;
        if (!tried.has(key)) {
          tried.add(key);
          throw unavailable();
        }
        return fake.generate(req);
      },
    };
    const written = process.stderr.write.bind(process.stderr);
    const lines: string[] = [];
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    try {
      const result = await runBench({
        modules,
        engine,
        z,
        data: {
          ...data,
          callers: data.callers.slice(0, 1),
          weeks: 6,
          date_moves_in: 3,
          asked_about: [1],
          long_calls: [2],
        },
        answers: [
          'adapters.llm: llm.openai-compatible',
          'llm.openai-compatible.baseUrl: "http://127.0.0.1:9/v1"',
          'llm.openai-compatible.model: llama3.2',
        ],
        adapters: adapters.ADAPTERS.map((adapter) =>
          adapter.id === flaky.id ? { ...adapter, create: async () => flaky } : adapter,
        ),
        sets: 1,
        price: [1, 2],
        out: join(out, 'flaky'),
      });
      const rows = result.sets[0]?.rows ?? [];
      const failed = rows.filter((row) => (row as { failed?: string }).failed !== undefined);
      expect(failed.map((row) => row.question)).toEqual(['Which company do you have me down for?']);
      expect(failed[0]).toMatchObject({ right: false, said: '', ms: 30000 });
      // Everything else got through on the retries.
      expect(rows.length - failed.length).toBeGreaterThan(10);
      expect(lines.some((line) => line.startsWith('RETRY'))).toBe(true);
      expect(lines.some((line) => line.startsWith('FAILED'))).toBe(true);
    } finally {
      spy.mockRestore();
      void written;
    }
  }, 180_000);
});
