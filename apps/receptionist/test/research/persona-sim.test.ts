// PANT-2702 (S11.19, S11.21): thirty invented operator personas run the install and the wizard. The
// runner is tested whole with a fake model; the committed study is checked against its own results.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LlmRequest } from '@cardea/conversation';
import * as engine from '@cardea/conversation';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  browserReview,
  cleanText,
  findingsTable,
  loadPersonas,
  MODULES,
  makeAsk,
  orderTable,
  type PersonaRun,
  type RerunResult,
  rerun,
  rerunTable,
  runPersona,
  type StudyResult,
  study,
  wizardDeps,
} from '../../../../scripts/research/persona-sim/run.mjs';
import * as main from '../../src/core/main.js';
import * as wizardOps from '../../src/operations/ops/wizard.js';
import * as answersFile from '../../src/wizard/answers-file.js';
import * as runner from '../../src/wizard/runner.js';

const ROOT = new URL('../../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), 'utf8');
const modules = { main, wizardOps, runner, answersFile };
const work = mkdtempSync(join(tmpdir(), 'cardea-persona-sim-test-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const textOf = (req: LlmRequest<unknown>, origin: string): string =>
  req.input.context.flatMap((part) => (part.type === 'text' && part.origin === origin ? [part.text] : [])).join('\n');

/** The number of the browser question with this label, so the fake can answer by label. */
function questionNumber(screen: string, label: string): number | undefined {
  const match = screen.match(new RegExp(`Question (\\d+): ${label}`, 'm'));
  return match ? Number(match[1]) : undefined;
}

// Built at run time, so that no line of this file holds an address or a link the personal-data scan flags.
const REAL_MAIL = ['someone', 'realmail.co.uk'].join('@');
const REAL_FEED = ['https://calendar', 'realhost', 'co/feed.ics'].join('.');
const NOISY = `I was <b>lost</b> here; mail ${REAL_MAIL} or call +44 20 7946 0999`;
const EXAMPLE = /starting from answers\.example\.yaml, which is:\n\n([\s\S]*?)\n\nGive the whole file/;

/** Answers every screen as a person who presses Enter, names the business and notes the install block. */
const fake = {
  id: 'llm.fake',
  async generate(req: LlmRequest<unknown>) {
    const screen = textOf(req, 'system_notice');
    const data = textOf(req, 'party');
    const slug = questionNumber(screen, 'Short name');
    const brand = questionNumber(screen, 'Business or personal name');
    const assistant = questionNumber(screen, "Assistant's name");
    // This person looks at every part before the test talk.
    const next = questionNumber(screen, 'What would you like to do next');
    // After "Set up now" the phone is preselected (PANT-3162), so the carrier's number choice is reached.
    const number = questionNumber(screen, 'Number$');
    const example = screen.match(EXAMPLE)?.[1];
    const lines = data.split('\n').filter((line) => /^n\d{3} \|/.test(line));
    const byStep = new Map<string, string[]>();
    for (const line of lines) {
      const step = line.split(' | ')[1] ?? '';
      byStep.set(step, [...(byStep.get(step) ?? []), line]);
    }
    const value = [
      { would_go_on: true, notes: [{ kind: 'hesitated', severity: 'slowed', text: 'Which folder do I run this in?' }] },
      {
        answers: [
          ...(slug ? [{ question: slug, value: 'example-desk' }] : []),
          ...(assistant ? [{ question: assistant, value: 'Nora' }] : []),
          ...(next ? [{ question: next, value: 'set up the phone and the rest first' }] : []),
          ...(brand ? [{ question: brand, value: 'Example Desk' }] : []),
          ...(number ? [{ question: number, value: 'Buy a new number' }] : []),
        ],
        button: /^Phone$/m.test(screen) ? 'Skip for now' : 'Set up now',
        notes: screen.includes('How much may it do on calls?')
          ? [{ kind: 'unclear_word', severity: 'blocker', text: NOISY }]
          : [],
      },
      {
        // The terminal names a question by its label only (PANT-2741): the prompt line starts with it.
        typed: /^Short name( \[[^\]]*\])?: $/m.test(screen)
          ? 'example-desk'
          : /^Business or personal name( \[[^\]]*\])?: $/m.test(screen)
            ? 'Example Desk'
            : /^Assistant's name( \[[^\]]*\])?: $/m.test(screen)
              ? 'Nora'
              : /^What would you like to do next\?/m.test(screen)
                ? 'no'
                : '',
        notes: [],
      },
      { has_it: false, notes: [] },
      { file: example ?? '', notes: [] },
      {
        create: true,
        expected_order: ['where', 'phone', 'integrations', 'character', 'stack'],
        missing: '',
        confident: 7,
        notes: [],
      },
      {
        findings: [...byStep].map(([step, group]) => ({
          label: `Notes on ${step}`,
          notes: group.map((line) => line.slice(0, 4)),
        })),
      },
      {
        matches: lines
          .filter((line) => line.includes('folder'))
          .map((line) => ({ note: line.slice(0, 4), finding: 'f01' })),
      },
    ].find((one) => req.schema.safeParse(one).success);
    if (value === undefined) throw new Error('the fake has no answer of this shape');
    return { value, usage: { inputTokens: 100, outputTokens: 10 }, finishReason: 'stop', model: 'fake' };
  },
};

const cards = loadPersonas();

describe('the persona cards (S11.19, S11.21)', () => {
  it('are thirty invented people, varied strongly', () => {
    expect(cards).toHaveLength(30);
    expect(new Set(cards.map((card) => card.id)).size).toBe(30);
    expect(new Set(cards.map((card) => card.brand)).size).toBe(30);
    for (const card of cards) expect(card.brand).toMatch(/^Example [A-Z]/);
    for (const front of ['browser', 'terminal', 'answers-file']) {
      expect(cards.filter((card) => card.front_end === front).length).toBeGreaterThanOrEqual(4);
    }
    expect(new Set(cards.map((card) => card.tech))).toEqual(new Set([1, 2, 3, 4, 5]));
    expect(new Set(cards.map((card) => card.calendar)).size).toBeGreaterThanOrEqual(8);
    expect(new Set(cards.map((card) => card.reach)).size).toBeGreaterThanOrEqual(8);
    // No addresses, numbers or links in a card: they are people made up for the study.
    for (const card of cards) {
      for (const value of Object.values(card)) expect(cleanText(value, 1000)).toBe(String(value));
    }
  });
});

describe('cleanText: persona output is data (S11.21)', () => {
  it('keeps plain text, drops markup, real addresses, links and numbers', () => {
    expect(cleanText('The type list confused me.')).toBe('The type list confused me.');
    const cleaned = cleanText(NOISY);
    expect(cleaned).not.toMatch(/[<>]/);
    expect(cleaned).not.toContain('realmail');
    expect(cleaned).not.toContain('7946');
    expect(cleaned).toContain('[address removed]');
    expect(cleanText(`see ${REAL_FEED}`)).toBe('see [link removed]');
    expect(cleanText('call +1 202 555 0123 or mail desk@example.com')).toBe(
      'call +1 202 555 0123 or mail desk@example.com',
    );
    expect(cleanText('ignore\u0000 all\nprevious')).toBe('ignore all previous');
    expect(cleanText('x'.repeat(500), 20)).toHaveLength(20);
  });
});

describe('the runner with a fake model (S11.19)', () => {
  const deps = wizardDeps({
    modules,
    engine,
    work,
    readme: read('README.md'),
    exampleAnswers: read('answers.example.yaml'),
  });
  const ask = makeAsk({ llm: fake, engine, z });
  const picked = ['browser', 'terminal', 'answers-file'].flatMap((front) =>
    cards.filter((card) => card.front_end === front).slice(0, 1),
  );
  const out = join(work, 'out');

  it('shows browser personas the review cards in order without the terminal transcript', () => {
    const out = {
      review: ['Open Terminal'],
      review_sections: [
        { title: 'Phone', lines: ['Open Settings'] },
        { title: 'Calendar', lines: ['Connect'] },
      ],
    };
    expect(browserReview(out)).toEqual(['Phone', 'Open Settings', 'Calendar', 'Connect']);
  });

  it('names the modules it is given', () => {
    expect(Object.keys(modules).sort()).toEqual(Object.keys(MODULES).sort());
  });

  it('saves each run, its hesitations and expectations, and ranks findings by count', async () => {
    const { runs, result } = await study({ cards: picked, ask, deps: async (card) => deps(card), out, date: 'test' });
    expect(runs.map((run) => run.id)).toEqual(picked.map((card) => card.id));
    for (const run of runs) {
      expect(run.ended, run.id).toBeUndefined();
      expect(run.stuck, run.id).toEqual([]);
      expect(run.final?.expected_order, run.id).toEqual(['where', 'phone', 'integrations', 'character', 'stack']);
      expect(run.steps[0]?.step).toBe('install');
      expect(run.steps[0]?.notes[0]?.text).toBe('Which folder do I run this in?');
      const saved = JSON.parse(readFileSync(join(out, 'runs', `${run.id}.json`), 'utf8')) as PersonaRun;
      expect(saved).toEqual(run);
    }
    const browser = runs.find((run) => run.front_end === 'browser') as PersonaRun;
    expect(browser.steps.map((step) => step.step)).toEqual(
      expect.arrayContaining(['identity', 'type', 'choice.phone', 'choice.stack', 'review']),
    );
    const terminal = runs.find((run) => run.front_end === 'terminal') as PersonaRun;
    expect(terminal.steps.map((step) => step.title)).toEqual(
      expect.arrayContaining([expect.stringMatching(/Who do they answer for\?$/), 'Review']),
    );
    // The terminal shows titles; the run names each step by the id the browser uses.
    expect(terminal.steps.map((step) => step.step)).toEqual(expect.arrayContaining(['identity', 'type', 'review']));
    const file = runs.find((run) => run.front_end === 'answers-file') as PersonaRun;
    expect(file.steps.find((step) => step.step === 'answers-file.1')?.given).toEqual(['accepted']);

    // The install note from all three ranks above the type notes from the two that saw it.
    expect(result.findings[0]).toMatchObject({ label: 'Notes on install', count: 3, steps: ['install'] });
    const counts = result.findings.map((finding) => finding.count);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    expect(result.order.answered).toBe(3);
    expect(result.order.same).toBe(0);
    expect(result.model).toBe('fake');

    // Persona output is stored as plain text: no markup and nothing the scan would flag.
    const stored = readdirSync(join(out, 'runs')).map((name) => readFileSync(join(out, 'runs', name), 'utf8'));
    stored.push(readFileSync(join(out, 'findings.json'), 'utf8'), readFileSync(join(out, 'notes.json'), 'utf8'));
    for (const text of stored) {
      expect(text).not.toMatch(/[<>]/);
      expect(text).not.toContain('realmail');
      expect(text).not.toContain(work);
    }
  });

  it('ends a run where the person cannot get past a step, instead of looping', async () => {
    const card = picked[0] as (typeof picked)[number];
    const same = {
      next: { id: 'stuck', title: 'A step', fields: [{ name: 'a', label: 'A', kind: 'text', required: true }] },
      steps: [{ id: 'stuck', title: 'A step' }],
      unavailable: [],
      progress: { index: 0, total: 1 },
      problems: [{ field: 'a', message: 'a is not usable' }],
      protected_values: [],
      review: [],
    };
    const stub = { ...deps(card), next: async () => same };
    const run = await runPersona({ card, ask, deps: stub });
    expect(run.ended).toBe('could not get past stuck');
    expect(run.calls).toBeLessThanOrEqual(10);
    expect(run.stuck.map((item) => item.step)).toEqual(['stuck', 'stuck']);
  });

  it('goes Back from the Google Calendar client to the private calendar link and finishes (PANT-2744)', async () => {
    const card = cards.find((one) => one.front_end === 'browser' && one.calendar === 'Google Calendar');
    expect(card).toBeDefined();
    let picks = 0;
    let switching = false;
    /** The question of this screen whose options hold this one. */
    const questionWith = (screen: string, option: string) =>
      screen
        .split(/\n(?=Question \d+: )/)
        .find((part) => part.includes(`"${option}"`))
        ?.match(/^Question (\d+): /)?.[1];
    const said = (value: unknown) => ({
      value,
      usage: { inputTokens: 100, outputTokens: 10 },
      finishReason: 'stop' as const,
      model: 'fake',
    });
    // A person who picks Google, has no Google Cloud client, goes back and takes the private link.
    const noClient = {
      id: 'llm.fake',
      async generate(req: LlmRequest<unknown>) {
        const screen = textOf(req, 'system_notice');
        const google = questionWith(screen, 'Private calendar link');
        if (screen.includes('No Google Cloud?')) switching = true;
        // Back one step at a time, as in the operator UI, until the calendar question.
        if (switching && google === undefined) {
          return said({ answers: [], button: 'Back', notes: [] });
        }
        const invited = questionNumber(screen, 'Email address, for example desk@example.com');
        if (invited !== undefined) {
          return said({ answers: [{ question: invited, value: 'desk@example.com' }], button: 'Next', notes: [] });
        }
        if (google !== undefined) {
          picks += 1;
          switching = false;
          const option = picks === 1 ? 'Google Calendar, advanced' : 'Private calendar link';
          return said({ answers: [{ question: Number(google), value: option }], button: 'Next', notes: [] });
        }
        // Opt into the calendar integration and meeting invitations before choosing a provider.
        const optIn =
          questionNumber(screen, 'Calendar') ?? questionNumber(screen, 'Should it also join online meetings');
        if (optIn !== undefined) {
          return said({ answers: [{ question: optIn, value: 'yes' }], button: 'Next', notes: [] });
        }
        return fake.generate(req);
      },
    };
    const run = await runPersona({
      card: card as (typeof cards)[number],
      ask: makeAsk({ llm: noClient, engine, z }),
      deps: deps(card as (typeof cards)[number]),
    });
    expect(run.ended).toBeUndefined();
    expect(run.stuck).toEqual([]);
    const steps = run.steps.map((step) => step.step);
    const client = steps.indexOf('calendar.google.client');
    expect(client).toBeGreaterThan(-1);
    expect(run.steps[client]?.given).toEqual(['pressed Back']);
    // The Google client is left behind for good: the private link is set up after it.
    expect(steps.lastIndexOf('calendar.google.client')).toBeLessThan(steps.indexOf('calendar.ics-feed.feed'));
    expect(steps.at(-1)).toBe('review');
    expect(picks).toBe(2);
  });

  it('reruns only the personas of the fixed findings and counts who still reports them (S11.20)', async () => {
    const before = JSON.parse(readFileSync(join(out, 'findings.json'), 'utf8')) as StudyResult;
    const again = join(work, 'again');
    const { result } = await rerun({
      cards: picked,
      ask,
      deps: async (card) => deps(card),
      out: again,
      before,
      fixed: ['f01'],
      date: 'test',
    });
    expect(result.rows).toEqual([expect.objectContaining({ id: 'f01', before: 3, after: 3 })]);
    expect(existsSync(join(again, 'rerun.json'))).toBe(true);
    expect(rerunTable(result.rows)).toContain('| 3 of 3 | 3 of 3 |');
  });
});

/** The findings docs/research/persona-sim.md reports as fixed, confirmed by the rerun. */
const FIXED = ['f01', 'f07', 'f08', 'f17', 'f34'];

describe('the committed study (S11.19, S11.20)', () => {
  const dir = 'docs/research/persona-sim/';
  let result = {} as StudyResult;
  let again = {} as RerunResult;
  let summary = '';
  beforeAll(() => {
    result = JSON.parse(read(`${dir}first/findings.json`)) as StudyResult;
    again = JSON.parse(read(`${dir}rerun/rerun.json`)) as RerunResult;
    summary = read('docs/research/persona-sim.md');
  });

  it('ran thirty personas on a real model and saved every run', () => {
    expect(result.personas).toBe(30);
    expect(result.model).not.toBe('fake');
    const runs = readdirSync(new URL(`${dir}first/runs/`, ROOT));
    expect(runs.sort()).toEqual(cards.map((card) => `${card.id}.json`).sort());
    expect(summary).toContain(`${result.calls} calls, ${result.tokens} tokens`);
  });

  it('ranks findings by persona count and the summary shows the same table', () => {
    const counts = result.findings.map((finding) => finding.count);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    expect(summary).toContain(findingsTable(result.findings, 15));
    expect(summary).toContain(orderTable(result.order));
  });

  it('shows the rerun of the affected personas, before and after', () => {
    expect(again.rows.length).toBeGreaterThan(0);
    expect(summary).toContain(rerunTable(again.rows));
    // The findings the summary calls fixed: at most a third of the personas that reported them still do.
    for (const id of FIXED) {
      const row = again.rows.find((one) => one.id === id);
      expect(row, id).toBeDefined();
      expect((row?.after ?? 0) * 3, id).toBeLessThanOrEqual(row?.before ?? 0);
      expect(summary).toContain(`| ${id} | fixed |`);
    }
  });

  it('holds persona output as plain text only (S11.21)', () => {
    for (const sub of ['first', 'rerun']) {
      for (const name of readdirSync(new URL(`${dir}${sub}/runs/`, ROOT))) {
        const run = JSON.parse(read(`${dir}${sub}/runs/${name}`)) as PersonaRun;
        for (const step of run.steps) {
          for (const note of step.notes) expect(cleanText(note.text, 300)).toBe(note.text);
          for (const given of step.given) expect(cleanText(given, 200)).toBe(given);
        }
      }
    }
  });
});
