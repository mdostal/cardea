// M5.46 (m5-response-rules): the answering step is asked only of a type that may respond, lists what a
// caller could hear, is off unless a person at the terminal turns it on, and can be run again later.
import { describe, expect, it } from 'vitest';
import { createSqliteGraphStorage } from '../../src/adapters/memory/builtin/index.js';
import { DEFAULT_ANSWER_RULES } from '../../src/answers/rules.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { presetOf } from '../../src/wizard/steps/core.js';
import { plainAnswers, type SetupHome, setupHome } from './setup-support.js';
import { scriptedPrompter, testRegistry } from './support.js';

const HOURS = { kind: 'faq', title: 'Opening hours', body: 'Weekdays from nine to five.' };

const answersOf = async (h: SetupHome) =>
  ((await h.settings('studio')).response_rules as { answers?: unknown }).answers;

/** Runs a command with a person at the terminal who gives `replies`. */
async function atTerminal(h: SetupHome, argv: string[], replies: Record<string, string | boolean>, confirm = true) {
  const prompter = scriptedPrompter(replies, { confirm });
  const run = await h.run(argv, (answers, scope) =>
    collectAnswers({ registry: h.mechanism.registry, prompter, answers, ...(scope ? { scope } : {}) }),
  );
  return { ...run, prompter };
}

const INIT = [
  'init',
  '--receptionist',
  'studio',
  '--brand',
  'Example Studio',
  '--blurb',
  'Design.',
  '--no-record-audio',
];

describe('M5.46 wizard: answering', { timeout: 120_000 }, () => {
  it('offers a second model with a selected provider and requires terminal review', async () => {
    const h = setupHome();
    const given = {
      ...plainAnswers('studio'),
      type: 'full',
      'where.skip': false,
      'where.models': 'local',
      'adapters.llm': 'llm.openai-compatible',
      'llm.openai-compatible.baseUrl': 'http://127.0.0.1:9/v1',
      'llm.openai-compatible.model': 'llama3.2',
      'brain.model': 'strong',
    };
    const denied = await h.services.initInstance(h.home, { answers: given, by: { actor: 'operator', via: 'cli' } });
    expect(denied).toMatchObject({ ok: false, reason: expect.stringContaining('brain.model') });
    const accepted = await h.services.initInstance(h.home, {
      answers: given,
      by: { actor: 'operator', via: 'cli', confirmedVia: 'prompt' },
    });
    expect(accepted).toMatchObject({ ok: true });
    expect((await h.settings('studio')).brain).toEqual({ model: 'strong' });
  });
  it('answers step only when responding', () => {
    const registry = testRegistry();
    const full = presetOf({ type: 'full' });
    const ids = (preset: typeof full, answers = {}) =>
      buildWizardPlan(registry, preset, answers).steps.map((step) => step.id);

    expect(ids(full)).toContain('answers');
    expect(ids(full)).not.toContain('answers_rules');
    expect(ids(full, { 'answers.enabled': true })).toContain('answers_rules');
    expect(ids(presetOf({ type: 'incoming-calls' }), { 'answers.enabled': true })).not.toContain('answers');

    // It lists what a caller could hear, and points to where the entries come from.
    const step = buildWizardPlan(registry, { ...full, answers: { sayable: [HOURS] } }, {}).steps.find(
      (candidate) => candidate.id === 'answers',
    );
    expect(step?.help).toContain('- [faq] Opening hours: Weekdays from nine to five.');
    expect(step?.help).toContain('cardea knowledge import');
    expect(step?.fields).toMatchObject([{ name: 'answers.enabled', kind: 'boolean', default: false }]);
  });

  it('only a person at the terminal turns it on, and it still waits for may_respond', async () => {
    const h = setupHome();
    // A script and a remote client are refused before anything is created.
    const ctx = createOperationContext({ home: h.home, via: 'api', services: h.services });
    const given = { ...plainAnswers('studio'), type: 'full', 'answers.enabled': true };
    await expect(operations.invoke(ctx, 'receptionist.add', given)).rejects.toThrow(/init|terminal/);
    const request = { answers: given, by: { actor: 'operator', via: 'cli', confirmedVia: 'yes-flag' } } as const;
    const script = await h.services.initInstance(h.home, request);
    expect(script).toMatchObject({ ok: false, reason: expect.stringMatching(/a person confirms it at the terminal/) });
    expect(await h.rows().catch(() => [])).toEqual([]);

    const made = await atTerminal(h, [...INIT, '--type', 'full'], {
      'answers.enabled': true,
      'answers.sources': 'faq',
      'answers.never_say': 'home address; discount code',
    });
    expect(made.err).toBe('');
    expect(made.prompter.asked).toEqual(
      expect.arrayContaining(['answers.enabled', 'answers.sources', 'answers.never_say']),
    );
    expect(await answersOf(h)).toEqual({
      ...DEFAULT_ANSWER_RULES,
      sources: ['faq'],
      never_say: ['home address', 'discount code'],
    });
    expect(await h.settings('studio')).toMatchObject({ response_rules: { may_respond: false } });
    const row = (await h.audit('studio')).find((r) => r.setting_key === 'response_rules.answers');
    expect(row).toMatchObject({ from_value: null, to_value: null, surface: 'cli', confirmed_via: 'prompt' });
  });

  it('left at its default nothing is stored, and the section can be run again later', async () => {
    const h = setupHome();
    const made = await atTerminal(h, [...INIT, '--type', 'full'], {});
    expect(made.err).toBe('');
    expect(await answersOf(h)).toBeUndefined();

    const registry = await openSystemStore(h.home);
    const stores = new ReceptionistStores(h.home, registry);
    await createSqliteGraphStorage(await stores.get('studio' as Slug)).putNode({
      id: 'faq-hours',
      ...HOURS,
      props: {},
      visibility: 'public',
      provenance: 'operator',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    });
    await stores.closeAll();
    await registry.close();

    const wizard = ['settings', 'wizard', 'studio', 'answers'];
    // Cancelled at the review: nothing. Confirmed: stored, having listed what a caller could hear.
    const left = await atTerminal(h, wizard, { 'answers.enabled': true }, false);
    expect(left.code).toBe(1);
    expect(await answersOf(h)).toBeUndefined();
    const on = await atTerminal(h, wizard, { 'answers.enabled': true, 'answers.never_say': 'home address' });
    expect(on.err).toBe('');
    expect(on.out).toContain('cardea settings rules show studio');
    expect(on.prompter.shown.join('\n')).toContain('- [faq] Opening hours: Weekdays from nine to five.');
    const stored = { ...DEFAULT_ANSWER_RULES, never_say: ['home address'] };
    expect(await answersOf(h)).toEqual(stored);

    // Enter through it keeps every answer; a script cannot widen; declining turns it off and keeps the list.
    await atTerminal(h, wizard, {});
    expect(await answersOf(h)).toEqual(stored);
    const widen = await h.run([...wizard, '--yes']);
    expect(widen.code).toBe(0);
    expect(await answersOf(h)).toEqual(stored);
    await atTerminal(h, wizard, { 'answers.enabled': false });
    expect(await answersOf(h)).toEqual({ ...stored, sources: [] });

    // A bad phrase is named at the question.
    await expect(
      h.services.settingsWizard(h.home, {
        slug: 'studio' as Slug,
        capability: 'answers',
        answers: { 'answers.enabled': true, 'answers.never_say': 'ok; fine' },
        by: { actor: 'operator', via: 'cli', confirmedVia: 'prompt' },
      }),
    ).resolves.toMatchObject({ ok: false, reason: expect.stringMatching(/answers\.never_say: .*at least 3/) });

    // A receptionist that cannot respond has no such section.
    await h.run(['settings', 'set', 'studio', 'level', 'basic']);
    const basic = await atTerminal(h, wizard, {});
    expect(basic.err).toMatch(/answers cannot be reconfigured by the wizard/);
  });
});
