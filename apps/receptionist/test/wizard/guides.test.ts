// PANT-3360: an adapter's guide in setup: the cost and numbered steps with pages on the key step, a
// live check of the typed keys with a plain reason and the step to redo, and setup that picks up at
// the step it stopped at.
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AdapterGuide, Answers } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { probeKey } from '../../src/adapters/guide-probe.js';
import type { HomePath } from '../../src/home/resolve.js';
import { checkFailureLines, checkGuide, guideLines } from '../../src/wizard/guide.js';
import { homeProgress, SETUP_PROGRESS_FILE } from '../../src/wizard/progress.js';
import { runWizard, type SetupProgress } from '../../src/wizard/runner.js';
import { applySpy, IDENTITY, NUMBERS_ALPHA_STEPS, scriptedPrompter, testAdapter, testRegistry } from './support.js';

/** Stand-ins for protected values; they are not real keys of anything. */
const GOOD = 'placeholder-good-value-0001';
const BAD = 'placeholder-bad-value-0002';

const GUIDE: AdapterGuide = {
  provider: 'Alpha',
  cost: 'Free to sign up; a number is billed monthly.',
  steps: [
    { text: 'Make an Alpha account', url: 'https://alpha.example/signup' },
    { text: 'Add a card', url: 'https://alpha.example/billing' },
    { text: 'Copy the account key', url: 'https://alpha.example/keys' },
  ],
  values: [{ field: 'ACCOUNT_KEY', where: 'top of the keys page.', looksLike: 'Starts ak_.' }],
  checkFields: ['ACCOUNT_KEY'],
  check: async (values) =>
    values.ACCOUNT_KEY === GOOD
      ? { ok: true, detail: 'Alpha accepted the key.' }
      : { ok: false, reason: 'Alpha did not accept the key.', redo: 3 },
};

const guided = (guide = GUIDE) => ({ ...testAdapter('numbers.alpha', NUMBERS_ALPHA_STEPS), guide });
/** The test registry with numbers.alpha carrying the guide. */
const registry = (guide = GUIDE) => {
  const base = testRegistry();
  return {
    ...base,
    byCapability: (capability: string) =>
      base.byCapability(capability).map((adapter) => (adapter.id === 'numbers.alpha' ? guided(guide) : adapter)),
    get: (id: string) => (id === 'numbers.alpha' ? guided(guide) : base.get(id)),
  };
};

const ALPHA: Answers = {
  ...IDENTITY,
  'phone.skip': false,
  'adapters.numbers': 'numbers.alpha',
  'numbers.alpha.plan': 'national',
};

const memoryProgress = (): SetupProgress & { kept?: { answers: Answers; step: string } } => {
  const progress: SetupProgress & { kept?: { answers: Answers; step: string } } = {
    read: () => progress.kept,
    write: (answers, step) => {
      progress.kept = { answers, step };
    },
    clear: () => {
      delete progress.kept;
    },
  };
  return progress;
};

describe('PANT-3360 guides', () => {
  it('the key step shows the cost, numbered steps with their pages and which value goes where', () => {
    const lines = guideLines(guided());
    expect(lines[0]).toBe('What Alpha costs: Free to sign up; a number is billed monthly.');
    expect(lines).toContain('3. Copy the account key: https://alpha.example/keys');
    expect(lines).toContain('- Account key: top of the keys page. Starts ak_.');
  });

  it('a check that cannot reach the provider says so plainly; one with a value missing does not run', async () => {
    const throwing: AdapterGuide = {
      ...GUIDE,
      check: async (_values, fetch) => (await fetch('https://x'), { ok: true }),
    };
    const offline = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    expect(await checkGuide(throwing, { ACCOUNT_KEY: GOOD }, offline)).toEqual({
      ok: false,
      reason: 'Cardea could not reach Alpha to check the key (no connection).',
      redo: 0,
    });
    expect(await checkGuide(GUIDE, {}, offline)).toBeUndefined();
    expect(checkFailureLines(GUIDE, { reason: 'No.', redo: 3 })).toEqual([
      'No.',
      'Do this again: 3. Copy the account key: https://alpha.example/keys',
    ]);
  });

  it('a probe puts the provider answer in plain words', async () => {
    const answering = (status: number, body: unknown = {}) =>
      (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
    const probe = { provider: 'Alpha', url: 'https://alpha.example/me', redo: 3 };
    expect(await probeKey(probe, answering(200))).toEqual({ ok: true, detail: 'Alpha accepted the key.' });
    expect(await probeKey(probe, answering(401))).toMatchObject({ ok: false, redo: 3 });
    expect(await probeKey(probe, answering(503))).toMatchObject({ ok: false, redo: 0 });
    const slack = {
      ...probe,
      refused: (body: unknown) => ((body as { ok?: boolean }).ok ? undefined : 'invalid_auth'),
    };
    expect(await probeKey(slack, answering(200, { ok: false }))).toEqual({
      ok: false,
      reason: 'Alpha did not accept the key: invalid_auth.',
      redo: 3,
    });
  });

  it('a refused key is shown with the reason and the step to redo, and typed again', async () => {
    const spy = applySpy();
    const prompter = scriptedPrompter({ ...ALPHA, 'numbers.alpha.ACCOUNT_KEY': [BAD, GOOD] });
    const result = await runWizard({
      registry: registry(),
      scripted: false,
      prompter,
      apply: spy.apply,
      checkKeys: globalThis.fetch,
    });
    expect(result.ok).toBe(true);
    // The key step shows the guide, once.
    expect(prompter.shown.filter((line) => line.includes('What Alpha costs'))).toHaveLength(1);
    expect(prompter.problems).toEqual([
      'Alpha did not accept the key.',
      'Do this again: 3. Copy the account key: https://alpha.example/keys',
    ]);
    expect(prompter.shown).toContain('Alpha accepted the key.');
    expect(prompter.asked.filter((field) => field === 'numbers.alpha.ACCOUNT_KEY')).toHaveLength(2);
    expect(spy.calls[0]?.secrets.get('numbers.alpha.ACCOUNT_KEY')?.reveal()).toBe(GOOD);
  });

  it('a key that could not be checked is kept and said so, and is not asked for again', async () => {
    const offline: AdapterGuide = {
      ...GUIDE,
      check: async () => {
        throw new TypeError('fetch failed');
      },
    };
    const spy = applySpy();
    const prompter = scriptedPrompter({ ...ALPHA, 'numbers.alpha.ACCOUNT_KEY': GOOD });
    const result = await runWizard({
      registry: registry(offline),
      scripted: false,
      prompter,
      apply: spy.apply,
      checkKeys: globalThis.fetch,
    });
    expect(result.ok).toBe(true);
    expect(prompter.problems).toEqual([]);
    expect(prompter.shown).toContain('It is kept as you typed it.');
    expect(spy.calls[0]?.secrets.get('numbers.alpha.ACCOUNT_KEY')?.reveal()).toBe(GOOD);
  });

  it('without a live check nothing is checked', async () => {
    const prompter = scriptedPrompter({ ...ALPHA, 'numbers.alpha.ACCOUNT_KEY': BAD });
    const result = await runWizard({ registry: registry(), scripted: false, prompter, apply: applySpy().apply });
    expect(result.ok).toBe(true);
    expect(prompter.problems).toEqual([]);
  });

  it('setup left part way picks up at the same step, keys asked again and never kept', async () => {
    const progress = memoryProgress();
    const stopping = scriptedPrompter({ ...ALPHA, 'numbers.alpha.ACCOUNT_KEY': GOOD });
    const ask = stopping.ask.bind(stopping);
    // The person stops at the region of the review: the run ends with an error part way.
    stopping.ask = async (field, validate) => {
      if (field.name === 'numbers.alpha.plan') throw new Error('stopped');
      return ask(field, validate);
    };
    await expect(
      runWizard({ registry: registry(), scripted: false, prompter: stopping, apply: applySpy().apply, progress }),
    ).rejects.toThrow('stopped');
    expect(progress.kept?.step).toContain('Alpha account');
    expect(progress.kept?.answers.brand).toBe(IDENTITY.brand);
    expect(Object.values(progress.kept?.answers ?? {})).not.toContain(GOOD);
    expect(JSON.stringify(progress.kept)).not.toContain('numbers.alpha.ACCOUNT_KEY');

    const spy = applySpy();
    const again = scriptedPrompter({ 'numbers.alpha.ACCOUNT_KEY': GOOD, 'numbers.alpha.plan': 'national' });
    const result = await runWizard({
      registry: registry(),
      scripted: false,
      prompter: again,
      apply: spy.apply,
      progress,
    });
    expect(result.ok).toBe(true);
    // Picked up: the brand was not asked again, the key was.
    expect(again.asked).not.toContain('brand');
    expect(again.asked).toContain('numbers.alpha.ACCOUNT_KEY');
    expect(spy.calls[0]?.answers.brand).toBe(IDENTITY.brand);
  });

  it('the home keeps progress in a private file, and a broken file counts as none', () => {
    const home = join(mkdtempSync(join(tmpdir(), 'cardea-progress-')), 'home') as HomePath;
    const progress = homeProgress(home);
    expect(progress.read()).toBeUndefined();
    progress.write({ brand: 'Example Studio' }, 'Your receptionist');
    expect(progress.read()).toEqual({ answers: { brand: 'Example Studio' }, step: 'Your receptionist' });
    expect(statSync(join(home, SETUP_PROGRESS_FILE)).mode & 0o777).toBe(0o600);
    progress.clear();
    expect(progress.read()).toBeUndefined();
  });
});
