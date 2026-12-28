// PANT-3698 (s31): the personas of finding f04 go from the website to the setup page. The screens are made
// from the files that ship, the journey and its count are tested with a stubbed persona, and the committed
// run is checked against its own runs and against the register (docs/research/persona-sim/blockers.yaml).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  CHECK_VERSION,
  type Computer,
  type JourneyRun,
  type JourneySummary,
  journeySummary,
  loadTexts,
  macSteps,
  markFinding,
  SETUP_ADDRESS,
  screensFor,
  siteJourney,
  terminalLines,
} from '../../../../scripts/research/persona-sim/newcomer.mjs';
import { type PersonaCard, runPersona } from '../../../../scripts/research/persona-sim/run.mjs';
import { INSTALL_LINE } from '../../../../scripts/site-build.mjs';

const ROOT = new URL('../../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), 'utf8');
const texts = loadTexts(new URL('.', ROOT).pathname);
const CHECK = 'docs/research/persona-sim/newcomer-check';

/** A persona that names its computer and stops at `stopAt`, recording every screen it was shown. */
function stub(computer: string, stopAt?: string) {
  const shown: { shape: string; screen: string }[] = [];
  const persona = async (shape: string, screen: string) => {
    shown.push({ shape, screen });
    if (shape === 'computer') return { computer, notes: [] };
    const here = screensFor(computer as Computer, texts).find((one) => one.text === screen)?.id;
    const stop = here === stopAt;
    return {
      would_go_on: !stop,
      notes: stop ? [{ kind: 'missing', severity: 'blocker', text: 'I would not go on here.' }] : [],
    };
  };
  return { persona, shown };
}

const emptyRun = (): JourneyRun & { trail: string[] } => ({
  id: 'p01',
  front_end: 'browser',
  model: '',
  calls: 0,
  tokens: 0,
  steps: [],
  refused: [],
  stuck: [],
  trail: [],
});

describe('newcomer check: the screens are the shipped text', () => {
  it('shows the visitor their own way first, with the real install line and Mac file', () => {
    const [mac] = screensFor('mac', texts);
    const [windows] = screensFor('windows', texts);
    if (!mac || !windows) throw new Error('no website screen');
    expect(mac.text.indexOf('On a Mac')).toBeLessThan(mac.text.indexOf('On Linux or Windows'));
    expect(windows.text.indexOf('On Linux or Windows')).toBeLessThan(windows.text.indexOf('On a Mac'));
    for (const screen of [mac, windows]) {
      expect(screen.text).toContain(INSTALL_LINE);
      expect(screen.text).toContain(`Install-Cardea-${CHECK_VERSION}.zip`);
      expect(screen.text).not.toMatch(/<[a-z]|\{\{/);
    }
    // Every sentence of the install card comes from the site's own source.
    expect(texts.site).toContain('Privacy &amp; Security');
    expect(mac.text).toContain('Privacy & Security');
  });

  it('the Mac window and its steps are those of packaging/mac', () => {
    const steps = macSteps(texts.runInstall);
    expect(steps).toHaveLength(6);
    expect(steps.some((step) => step.startsWith('Updating'))).toBe(false);
    expect(steps).toContain(`Downloading Cardea ${CHECK_VERSION}`);
    const screens = screensFor('mac', texts);
    expect(screens.map((screen) => screen.id)).toEqual([
      'install.site',
      'install.mac-blocked',
      'install.mac-open-anyway',
      'install.mac-app',
      'install.mac-progress',
    ]);
    const app = screens.find((screen) => screen.id === 'install.mac-app');
    expect(app?.text).toContain(texts.intro.replaceAll('@VERSION@', CHECK_VERSION).trim());
    const progress = screens.find((screen) => screen.id === 'install.mac-progress');
    for (const step of steps) expect(progress?.text).toContain(step);
  });

  it('every line the terminal shows is a line scripts/install or the setup prints', () => {
    const templates = [...texts.install.matchAll(/say (["'])(.*)\1/g)].map(
      (match) =>
        new RegExp(
          `^cardea install: ${(match[2] ?? '')
            .split(/\$\([^)]*\)\)?|\$\{[^}]*\}|\$[A-Za-z_]+/)
            .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            .join('.+')}$`,
        ),
    );
    const lines = terminalLines();
    const installLines = lines.filter((line) => line.startsWith('cardea install: '));
    expect(installLines.length).toBeGreaterThan(8);
    for (const line of installLines)
      expect(
        templates.some((template) => template.test(line)),
        line,
      ).toBe(true);
    const setup = read('apps/receptionist/src/operations/interactive/setup-browser.ts');
    expect(setup).toContain('Opening Cardea in your browser. If nothing opens, go to:');
    expect(setup).toContain(
      'Cardea runs in the background and starts again when you log in. You can close this window.',
    );
    expect(setup).toContain('To stop it for good: cardea where service remove');
    expect(lines).toContain(`    ${SETUP_ADDRESS}`);
    expect(read('apps/receptionist/src/core/listen-config.ts')).toMatch(/8752/);
  });

  it('Windows goes through Ubuntu and gets no browser by itself; Linux does; a tablet sees the website only', () => {
    expect(screensFor('windows', texts).map((screen) => screen.id)).toEqual([
      'install.site',
      'install.windows-ubuntu',
      'install.terminal',
    ]);
    expect(screensFor('windows', texts)[2]?.text).toContain('No browser window opens by itself');
    expect(screensFor('linux', texts).map((screen) => screen.id)).toEqual(['install.site', 'install.terminal']);
    expect(screensFor('linux', texts)[1]?.text).toContain('Your browser opens a new tab');
    expect(screensFor('tablet', texts).map((screen) => screen.id)).toEqual(['install.site']);
  });
});

describe('newcomer check: the journey', () => {
  it('a persona who goes on reaches the setup page', async () => {
    const { persona, shown } = stub('mac');
    const run = emptyRun();
    await siteJourney(texts)({ persona, run });
    expect(run.journey).toEqual({
      computer: 'mac',
      reached_setup: true,
      stopped_at: null,
      screens: [
        'install.site',
        'install.mac-blocked',
        'install.mac-open-anyway',
        'install.mac-app',
        'install.mac-progress',
      ],
    });
    expect(shown.map((one) => one.shape)).toEqual(['computer', 'install', 'install', 'install', 'install', 'install']);
    expect(run.steps.map((step) => step.step)[0]).toBe('install.computer');
  });

  it('a persona who stops is kept where they stopped, with their note', async () => {
    const { persona } = stub('mac', 'install.mac-open-anyway');
    const run = emptyRun();
    await expect(siteJourney(texts)({ persona, run })).rejects.toThrow('stopped at install.mac-open-anyway');
    expect(run.journey?.reached_setup).toBe(false);
    expect(run.journey?.stopped_at).toBe('install.mac-open-anyway');
    expect(run.steps.at(-1)).toMatchObject({ step: 'install.mac-open-anyway', given: ['would stop'] });
    expect(run.steps.at(-1)?.notes[0]).toMatchObject({ severity: 'blocker' });
  });

  it('a persona with only a tablet is stopped at the website', async () => {
    const { persona } = stub('tablet');
    const run = emptyRun();
    await expect(siteJourney(texts)({ persona, run })).rejects.toThrow('stopped at install.site');
    expect(run.journey?.stopped_at).toBe('install.site');
  });

  it('runPersona takes the journey instead of the README block and goes on in the browser', async () => {
    const card = JSON.parse(read('scripts/research/persona-sim/personas.json'))[0] as PersonaCard;
    const shapes: string[] = [];
    const ask = {
      persona: async (_card: PersonaCard, shape: string) => {
        shapes.push(shape);
        const value =
          shape === 'computer'
            ? { computer: 'linux', notes: [] }
            : shape === 'final'
              ? { create: true, expected_order: [], missing: '', confident: 7, notes: [] }
              : { would_go_on: true, notes: [] };
        return { value, model: 'fake', tokens: 10 };
      },
    };
    let wizard = 0;
    const deps = {
      journey: siteJourney(texts),
      next: async () => {
        wizard += 1;
        return { next: null, review_sections: [] };
      },
    };
    const run = (await runPersona({ card: { ...card, front_end: 'terminal' }, ask: ask as never, deps })) as JourneyRun;
    expect(shapes).toEqual(['computer', 'install', 'install', 'final']);
    expect(wizard).toBe(1);
    expect(run.journey?.reached_setup).toBe(true);
    expect(run.final?.create).toBe(true);
    expect(run.steps.some((step) => step.step === 'install')).toBe(false);
  });

  it('the verdict is counted: at most `allowed` of all personas stopped and the finding is fixed', () => {
    const runs = (stopped: number): JourneyRun[] =>
      Array.from({ length: 15 }, (_, at) => ({
        ...emptyRun(),
        id: `p${String(at + 1).padStart(2, '0')}`,
        calls: 3,
        tokens: 100,
        model: 'fake',
        journey: {
          computer: 'windows',
          reached_setup: at >= stopped,
          stopped_at: at < stopped ? 'install.windows-ubuntu' : null,
          screens: [],
        },
        ...(at < stopped ? { ended: 'stopped at install.windows-ubuntu' } : {}),
      }));
    const one = journeySummary(runs(1), { finding: 'f04', allowed: 1, date: '2026-12-28' });
    expect(one).toMatchObject({ personas: 15, stopped: 1, reached_setup: 14, verdict: 'fixed', simulated: true });
    expect(one.stopped_at).toEqual({ 'install.windows-ubuntu': 1 });
    expect(one.by_computer.windows).toEqual({ personas: 15, stopped: 1 });
    expect(one.calls).toBe(45);
    const two = journeySummary(runs(2), { finding: 'f04', allowed: 1, date: '2026-12-28' });
    expect(two).toMatchObject({ stopped: 2, verdict: 'open' });
  });
});

describe('newcomer check: the register', () => {
  const register = read('docs/research/persona-sim/blockers.yaml');
  const entries = (text: string) => parse(text).findings as Array<Record<string, unknown>>;

  it('marking a finding changes its status, fix and run and never the operator field accepted', () => {
    const accepted = { by: 'operator', date: '2026-12-16', where: 'PANT-0000 test' };
    const withAccepted = register.replace(
      /(\n {2}- id: f04\n[\s\S]*?\n {4}accepted:) null/,
      `$1\n      by: ${accepted.by}\n      date: '${accepted.date}'\n      where: ${accepted.where}`,
    );
    for (const text of [register, withAccepted]) {
      const before = entries(text);
      const after = entries(
        markFinding(text, 'f04', {
          status: 'fixed',
          fixed_by: { ticket: 'PANT-3698', test: 'apps/receptionist/test/research/newcomer-check.test.ts' },
          run: `${CHECK}/journey.json`,
        }),
      );
      const f04 = after.find((entry) => entry.id === 'f04');
      expect(f04).toMatchObject({ status: 'fixed', run: `${CHECK}/journey.json`, fixed_by: { ticket: 'PANT-3698' } });
      expect(f04?.accepted).toEqual(before.find((entry) => entry.id === 'f04')?.accepted);
      expect(after.filter((entry) => entry.id !== 'f04')).toEqual(before.filter((entry) => entry.id !== 'f04'));
    }
    // Back to open: the fix goes, accepted stays.
    const fixed = markFinding(register, 'f04', {
      status: 'fixed',
      fixed_by: { ticket: 'PANT-3698', test: 'x.test.ts' },
      run: 'a.json',
    });
    const reopened = entries(markFinding(fixed, 'f04', { status: 'open', run: 'a.json' })).find((e) => e.id === 'f04');
    expect(reopened?.fixed_by).toBeUndefined();
    expect(reopened?.status).toBe('open');
    expect(() => markFinding(register, 'f04', { status: 'fixed' })).toThrow('fixed needs fixed_by');
  });

  it('the committed run agrees with its own runs and with the register', () => {
    const dir = new URL(`${CHECK}/`, ROOT);
    expect(existsSync(new URL('journey.json', dir))).toBe(true);
    const summary = JSON.parse(readFileSync(new URL('journey.json', dir), 'utf8')) as JourneySummary;
    const runs = readdirSync(new URL('runs/', dir))
      .sort()
      .map((file) => JSON.parse(readFileSync(new URL(`runs/${file}`, dir), 'utf8')) as JourneyRun);
    const again = journeySummary(runs, { finding: summary.finding, allowed: summary.allowed, date: summary.date });
    expect(again).toEqual(summary);
    expect(summary.simulated).toBe(true);
    expect(summary.allowed).toBe(1);

    // The personas are those f04 stopped in the first study.
    const first = JSON.parse(read('docs/research/persona-sim/first/findings.json')) as {
      findings: Array<{ id: string; personas: string[] }>;
    };
    const f04Personas = first.findings.find((finding) => finding.id === 'f04')?.personas ?? [];
    expect(summary.rows.map((row) => row.persona).sort()).toEqual([...f04Personas].sort());

    const entry = entries(register).find((one) => one.id === 'f04');
    expect(entry?.run).toBe(`${CHECK}/journey.json`);
    expect(entry?.status).toBe(summary.verdict);
  });
});
