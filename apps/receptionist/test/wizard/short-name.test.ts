// PANT-2741: the short name for commands (the slug) is suggested from the name callers hear, at the
// terminal and in the browser, and a clash with an existing receptionist suggests the next free one.
// Nineteen simulated personas (24 in the rerun) stopped to work it out themselves (persona-sim f03).
// An answers file still has to give the short name: the suggestion is never a scripted answer.
import { describe, expect, it } from 'vitest';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { runWizard } from '../../src/wizard/runner.js';
import { freeShortName, shortNameFrom, suggestShortName } from '../../src/wizard/short-name.js';
import { identityStep, presetOf, SHORT_NAME_HELP } from '../../src/wizard/steps/core.js';
import { applySpy, forbiddenPrompter, scriptedPrompter, testRegistry } from './support.js';

const RECORD = { 'recording.audio_default': true };

const slugField = (answers: Record<string, string | boolean>, takenSlugs?: string[]) =>
  buildWizardPlan(
    testRegistry(),
    presetOf(answers),
    answers,
    undefined,
    takenSlugs === undefined ? undefined : { takenSlugs },
  )
    .steps.find((step) => step.id === 'identity')
    ?.fields.find((field) => field.name === 'slug');

describe('the short name from the name callers hear (PANT-2741)', () => {
  it('reads the name in lowercase with dashes', () => {
    expect(shortNameFrom('Example Tax Desk')).toBe('example-tax-desk');
    expect(shortNameFrom('  Café Müller & Söhne ')).toBe('cafe-muller-and-sohne');
    expect(shortNameFrom('--Front   Desk!!  (Main)--')).toBe('front-desk-main');
    expect(shortNameFrom('Studio 42')).toBe('studio-42');
    // At most 32 characters, never ending in "-".
    const long = shortNameFrom('The Very Long Example Accounting And Bookkeeping Office');
    expect(long).toBe('the-very-long-example-accounting');
    expect(shortNameFrom('Abcdefghij Abcdefghij Abcdefghij Abc')).toBe('abcdefghij-abcdefghij-abcdefghij');
    expect(shortNameFrom('Abcdefghij Abcdefghij Abcdefghi Abc')).toBe('abcdefghij-abcdefghij-abcdefghi');
    // Nothing usable: no suggestion, and the person types one.
    expect(shortNameFrom('東京')).toBeUndefined();
    expect(shortNameFrom('!!!')).toBeUndefined();
    expect(shortNameFrom('')).toBeUndefined();
  });

  it('a clash with an existing receptionist gives the next free one', () => {
    expect(freeShortName('example-tax-desk', [])).toBe('example-tax-desk');
    expect(freeShortName('example-tax-desk', ['example-tax-desk'])).toBe('example-tax-desk-2');
    expect(freeShortName('example-tax-desk', ['example-tax-desk', 'example-tax-desk-2'])).toBe('example-tax-desk-3');
    // A reserved name counts as taken.
    expect(freeShortName('admin', [])).toBe('admin-2');
    // The number still fits in 32 characters.
    const base = 'the-very-long-example-accounting';
    expect(freeShortName(base, [base])).toBe('the-very-long-example-accounti-2');
    expect(suggestShortName('Example Tax Desk', ['example-tax-desk'])).toBe('example-tax-desk-2');
    expect(suggestShortName(undefined)).toBeUndefined();
    expect(suggestShortName(true)).toBeUndefined();
  });

  it('the plan suggests it once the name is answered, says where it is used, and avoids taken names', () => {
    const before = slugField({});
    expect(before?.suggested).toBeUndefined();
    expect(before?.suggestedFrom).toBe('brand');
    expect(before?.help).toBe(SHORT_NAME_HELP);
    expect(SHORT_NAME_HELP).toContain('to tell things apart in its settings and files');
    expect(SHORT_NAME_HELP).toContain('most people keep it');
    // Plain words: no terminal command in the browser (the first wording slowed 13 of 19 personas).
    expect(SHORT_NAME_HELP).not.toMatch(/cardea |slug/);

    expect(slugField({ brand: 'Example Tax Desk' })?.suggested).toBe('example-tax-desk');
    expect(slugField({ brand: 'Example Tax Desk' }, ['example-tax-desk'])?.suggested).toBe('example-tax-desk-2');
    expect(slugField({ brand: '   ' })?.suggested).toBeUndefined();
    // The step's rules are the same with or without a suggestion.
    const given = { brand: 'Example Tax Desk', slug: 'Not A Slug' };
    expect(identityStep(given).check?.(given)).toBe(identityStep({}).check?.(given));
    expect(identityStep(given).check?.(given)).toMatch(/^slug: /);
  });

  it('at the terminal the short name is preselected from the name, and Enter takes it', async () => {
    const spy = applySpy();
    const prompter = scriptedPrompter({ brand: 'Example Tax Desk', ...RECORD });
    const result = await runWizard({ registry: testRegistry(), scripted: false, prompter, apply: spy.apply });
    expect(result.ok).toBe(true);
    expect(prompter.asked.slice(4, 6)).toEqual(['brand', 'slug']);
    expect(spy.calls[0]?.answers).toMatchObject({ brand: 'Example Tax Desk', slug: 'example-tax-desk' });
  });

  it('at the terminal a clash suggests the next free one, and the person may type another', async () => {
    const taken = applySpy();
    const clash = await runWizard({
      registry: testRegistry(),
      scripted: false,
      takenSlugs: ['example-tax-desk'],
      prompter: scriptedPrompter({ brand: 'Example Tax Desk', ...RECORD }),
      apply: taken.apply,
    });
    expect(clash.ok).toBe(true);
    expect(taken.calls[0]?.answers.slug).toBe('example-tax-desk-2');

    const own = applySpy();
    const typed = await runWizard({
      registry: testRegistry(),
      scripted: false,
      takenSlugs: ['example-tax-desk'],
      prompter: scriptedPrompter({ brand: 'Example Tax Desk', slug: 'tax-front', ...RECORD }),
      apply: own.apply,
    });
    expect(typed.ok).toBe(true);
    expect(own.calls[0]?.answers.slug).toBe('tax-front');
  });

  it('an answers file reads as before: the short name is never filled in for a script', async () => {
    const spy = applySpy();
    const missing = await runWizard({
      registry: testRegistry(),
      scripted: true,
      answers: { brand: 'Example Tax Desk', ...RECORD },
      prompter: forbiddenPrompter(),
      apply: spy.apply,
    });
    expect(missing).toEqual({
      ok: false,
      reason: 'Setup stopped at identity: slug has no answer (Short name). Nothing was created.',
    });
    expect(spy.calls).toEqual([]);

    const given = await runWizard({
      registry: testRegistry(),
      scripted: true,
      takenSlugs: ['studio'],
      answers: { brand: 'Example Tax Desk', slug: 'studio', ...RECORD },
      apply: spy.apply,
    });
    expect(given.ok).toBe(true);
    expect(spy.calls[0]?.answers.slug).toBe('studio');
  });
});
