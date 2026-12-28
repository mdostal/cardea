// PANT-3715: the personas of findings f14 (cost of a number) and f114 (the voice test) read the setup pages a
// browser run saved. The screens are made from the committed pages, the run and its count are tested with a
// stubbed persona, and the committed runs are checked against their own rows and against the register
// (docs/research/persona-sim/blockers.yaml). The people are simulated.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { PersonaCard } from '../../../../scripts/research/persona-sim/run.mjs';
import {
  CHECK_DIR,
  DEMO_NOTE,
  FINDINGS,
  type FindingSummary,
  findingSummary,
  findsVoice,
  loadPages,
  PAGES,
  type PagesSummary,
  pagesRun,
  personasOf,
  QUESTION,
  rowOf,
  runSummary,
  saysMonthly,
  saysPerMinute,
  screensOf,
  VOICE_ANSWERS,
  VOICE_PAGES,
} from '../../../../scripts/research/persona-sim/setup-pages.mjs';

const ROOT = new URL('../../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), 'utf8');
const json = <T>(path: string) => JSON.parse(read(path)) as T;
const at = (path: string) => new URL(path, ROOT).pathname;
const card = json<PersonaCard[]>('scripts/research/persona-sim/personas.json')[0] as PersonaCard;

/** A persona that stops on page `stopAt`, or goes on and answers the closing question with `said`. */
function stub(stopAt?: string, said?: Record<string, string>) {
  const shapes: string[] = [];
  const screens = screensOf(loadPages(at(`${CHECK_DIR}/pages-1`)));
  const ask = {
    persona: async (_card: PersonaCard, shape: string, screen: string) => {
      shapes.push(shape);
      if (shape === 'pages') return { value: { ...said, notes: [] }, model: 'fake', tokens: 5 };
      const here = screens.find((one) => one.text === screen)?.id;
      const stop = here === stopAt;
      const notes = stop ? [{ kind: 'missing', severity: 'blocker', text: 'I would not go on here.' }] : [];
      return { value: { would_go_on: !stop, notes }, model: 'fake', tokens: 10 };
    },
  };
  return { ask: ask as never, screens, shapes };
}

describe('setup pages check: the screens are the committed browser pages', () => {
  it('every page the person is shown was saved by both browser runs, with the same text', () => {
    for (const dir of ['pages-1', 'pages-2']) {
      for (const page of PAGES) {
        expect(existsSync(at(`${CHECK_DIR}/${dir}/${page.file}.png`)), `${dir}/${page.file}.png`).toBe(true);
      }
    }
    expect(loadPages(at(`${CHECK_DIR}/pages-2`))).toEqual(loadPages(at(`${CHECK_DIR}/pages-1`)));
  });

  it('the pages show the price and say nothing is bought before Buy, and Connect leads back to the voice talk', () => {
    const texts = loadPages(at(`${CHECK_DIR}/pages-1`));
    expect(texts['phone.numbers']).toContain('Nothing is bought until you press Buy.');
    expect(saysMonthly(texts['phone.numbers'])).toBe(true);
    expect(saysPerMinute(texts['phone.numbers'])).toBe(true);
    expect(texts.connect).toContain('Nothing is bought until you press Buy.');
    expect(texts.connect).toContain('Talk to it again by voice');
    expect(texts['phone.company']).toContain('buys nothing');
    expect(texts['phone.company']).toContain('talk to it by voice');
  });

  it('says on every page after the company that the demo company was used, and asks Buy only on the last', () => {
    const screens = screensOf(loadPages(at(`${CHECK_DIR}/pages-1`)));
    expect(screens.map((one) => one.id)).toEqual(PAGES.map((page) => page.id));
    for (const screen of screens) {
      expect(screen.text.includes(DEMO_NOTE), screen.id).toBe(!['start', 'company'].includes(screen.id));
      expect(screen.text.includes('press Buy here'), screen.id).toBe(screen.id === 'phone.confirm');
    }
  });

  it('offers every page as a voice answer, and only the Talk pages and Connect count as finding it', () => {
    expect([...VOICE_ANSWERS]).toEqual([...PAGES.map((page) => page.id), 'not_found']);
    for (const page of VOICE_PAGES) expect(VOICE_ANSWERS).toContain(page);
    expect(QUESTION).toContain(VOICE_ANSWERS.join(', '));
  });
});

describe('setup pages check: reading an answer', () => {
  it('knows the monthly and per-minute prices however they are written', () => {
    for (const said of ['$0.50', '0.50 USD a month', 'about 50 cents', '.50'])
      expect(saysMonthly(said), said).toBe(true);
    for (const said of ['do not know', '$4.51', '$5.00', '0.505']) expect(saysMonthly(said), said).toBe(false);
    for (const said of ['$0.0055 plus $0.0156', 'about 2 cents', 'roughly $0.021']) {
      expect(saysPerMinute(said), said).toBe(true);
    }
    for (const said of ['do not know', '$0.10', '20 cents']) expect(saysPerMinute(said), said).toBe(false);
  });

  it('finds the voice talk only on a Talk page or Connect, with a Call or Talk button', () => {
    expect(findsVoice('talk.made', 'Call Ada')).toBe(true);
    expect(findsVoice('connect', 'Talk to it again by voice')).toBe(true);
    expect(findsVoice('phone.numbers', 'Call Ada')).toBe(false);
    expect(findsVoice('not_found', '')).toBe(false);
    expect(findsVoice('talk', 'Next: connect it')).toBe(false);
  });
});

describe('setup pages check: one person through the pages', () => {
  it('a person who stops is not asked the closing question and counts as stopped, price and voice unknown', async () => {
    const { ask, shapes } = stub('phone.company');
    const run = await pagesRun({ card, ask, screens: stub().screens });
    expect(run.pages.stopped_at).toBe('phone.company');
    expect(run.pages.answer).toBeNull();
    expect(shapes.includes('pages')).toBe(false);
    expect(run.pages.seen.at(-1)).toBe('phone.company');
    const row = rowOf(run);
    expect(row).toMatchObject({ stopped_at: 'phone.company', says_cost: false, finds_voice: false });
  });

  it('a person who goes on to the last page answers the price and where the voice talk is', async () => {
    const said = {
      monthly: 'about $0.50',
      per_minute: '$0.0055 plus Deepgram $0.0156',
      voice_page: 'talk.made',
      voice_button: 'Call Ada',
    };
    const { ask, screens, shapes } = stub(undefined, said);
    const run = await pagesRun({ card, ask, screens });
    expect(shapes).toEqual([...PAGES.map(() => 'install'), 'pages']);
    expect(run.pages.stopped_at).toBeNull();
    expect(rowOf(run)).toMatchObject({ stopped_at: null, says_cost: true, finds_voice: true });
    const summary = runSummary([run], { date: '2026-12-28', pages: `${CHECK_DIR}/pages-1` });
    expect(summary).toMatchObject({ personas: 1, stopped: 0, cost_unclear: 0, voice_not_found: 0, simulated: true });
  });

  it('a voice page the shape does not know becomes not_found', async () => {
    const { ask, screens } = stub(undefined, {
      monthly: '',
      per_minute: '',
      voice_page: 'settings',
      voice_button: 'x',
    });
    const run = await pagesRun({ card, ask, screens });
    expect(run.pages.answer?.voice_page).toBe('not_found');
  });
});

describe('setup pages check: the verdict', () => {
  const row = (persona: string, stopped_at: string | null, says_cost: boolean, finds_voice: boolean) => ({
    persona,
    stopped_at,
    monthly: null,
    per_minute: null,
    says_cost,
    voice_page: null,
    voice_button: null,
    finds_voice,
  });
  const runOf = (rows: ReturnType<typeof row>[]) =>
    ({ date: '2026-12-28', model: 'fake', calls: 1, tokens: 1, rows }) as unknown as PagesSummary;

  it('is fixed only when, in at least two runs, none of the finding’s own personas stopped or missed', () => {
    const good = runOf([row('p02', null, true, false), row('p06', null, true, true)]);
    expect(findingSummary('f14', [good, good], ['p02']).verdict).toBe('fixed');
    expect(findingSummary('f14', [good], ['p02']).verdict).toBe('open');
    expect(findingSummary('f114', [good, good], ['p06']).verdict).toBe('fixed');
    const lost = runOf([row('p02', null, true, true), row('p06', null, true, false)]);
    expect(findingSummary('f114', [good, lost], ['p06'])).toMatchObject({ verdict: 'open', voice_not_found: 1 });
    // Someone outside the finding who stopped does not count for it.
    const other = runOf([row('p02', null, true, true), row('p99', 'connect', false, false)]);
    expect(findingSummary('f14', [other, other], ['p02'])).toMatchObject({ verdict: 'fixed', personas: 2, stopped: 0 });
    expect(findingSummary('f14', [other, other], ['p50']).verdict).toBe('open');
    expect(() => findingSummary('f01', [good, good])).toThrow(/not judged here/);
  });

  it('counts f14 over its ten personas and f114 over p06, from the first run', () => {
    expect(personasOf('f14')).toHaveLength(10);
    expect(personasOf('f114')).toEqual(['p06']);
  });
});

describe('setup pages check: the committed runs', () => {
  const register = parse(read('docs/research/persona-sim/blockers.yaml')) as {
    findings: { id: string; status: string; run?: string; accepted: unknown; fixed_by?: { test: string } }[];
  };

  it('each run file agrees with its own rows, and the runs were simulated people', () => {
    for (const dir of ['run-1', 'run-2', 'before-fixes/run-1']) {
      const run = json<PagesSummary>(`${CHECK_DIR}/${dir}/check.json`);
      expect(run.simulated).toBe(true);
      expect(existsSync(at(run.pages)), run.pages).toBe(true);
      expect(run.personas).toBe(run.rows.length);
      expect(run.stopped).toBe(run.rows.filter((one) => one.stopped_at !== null).length);
      expect(run.cost_unclear).toBe(run.rows.filter((one) => !one.says_cost).length);
      expect(run.voice_not_found).toBe(run.rows.filter((one) => !one.finds_voice).length);
      expect(run.rows.map((one) => one.persona).sort()).toEqual(
        [...new Set([...personasOf('f14'), ...personasOf('f114')])].sort(),
      );
    }
  });

  it('each finding file is the verdict of runs 1 and 2, and the register says the same', () => {
    const runs = ['run-1', 'run-2'].map((dir) => json<PagesSummary>(`${CHECK_DIR}/${dir}/check.json`));
    for (const finding of FINDINGS) {
      const file = `${CHECK_DIR}/${finding}.json`;
      const committed = json<FindingSummary>(file);
      expect(committed).toEqual(findingSummary(finding, runs));
      const entry = register.findings.find((one) => one.id === finding);
      expect(entry?.run).toBe(file);
      expect(entry?.status).toBe(committed.verdict);
      if (entry?.status === 'fixed') expect(existsSync(at(entry.fixed_by?.test ?? ''))).toBe(true);
    }
  });
});
