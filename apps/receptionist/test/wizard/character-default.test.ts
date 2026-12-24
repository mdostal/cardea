// PANT-2801 (grill H1): a receptionist that joins meetings gets the default character unless the
// operator chooses none, and the review and doctor say plainly when it would join with no picture.
import { describe, expect, it } from 'vitest';
import { NO_PICTURE_NOTE } from '../../src/character/meeting-name.js';
import { readInstalledCharacter } from '../../src/character/store.js';
import { pictureFinding } from '../../src/core/meetings.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { runWizard } from '../../src/wizard/runner.js';
import { CHARACTER_MODE_KEY, characterModeOf, DEFAULT_PICTURE_NOTE } from '../../src/wizard/steps/character.js';
import { presetOf } from '../../src/wizard/steps/core.js';
import { plainAnswers, setupHome } from './setup-support.js';
import { applySpy, IDENTITY, scriptedPrompter, testAdapter, testRegistry } from './support.js';

const calendarRegistry = () =>
  testRegistry([testAdapter('calendar.test', [{ id: 'setup', title: 'Calendar', fields: [] }])]);
// The calendar ticked on the integrations checklist (PANT-3161), so an interactive run opens its picker.
const MEETINGS = {
  'integrations.calendar': true,
  'adapters.calendar': 'calendar.test',
  'meetings.select': 'every_event',
  'reach.phone': false,
};

const characterField = (answers: Record<string, string | boolean>) =>
  buildWizardPlan(calendarRegistry(), presetOf(answers), answers)
    .steps.find((step) => step.id === 'character')
    ?.fields.find((field) => field.name === CHARACTER_MODE_KEY);

describe('PANT-2801 the default character for a receptionist that joins meetings', { timeout: 120_000 }, () => {
  it('the character question defaults to the default character once the receptionist reads invitations', () => {
    expect(characterField({ ...IDENTITY, 'reach.phone': false })?.default).toBe('auto');
    expect(characterModeOf({ [CHARACTER_MODE_KEY]: 'auto' }, false)).toBe('none');
    expect(characterModeOf({ [CHARACTER_MODE_KEY]: 'auto' }, true)).toBe('default');
    expect(characterField({ ...IDENTITY, ...MEETINGS })?.default).toBe('default');
    // Skipping the question is not choosing none.
    expect(characterModeOf({}, true)).toBe('default');
    expect(characterModeOf({ [CHARACTER_MODE_KEY]: 'none' }, true)).toBe('none');
    expect(characterModeOf({}, false)).toBe('none');
  });

  it('the review says the receptionist joins meetings with the default character, or with no picture', async () => {
    const taken = scriptedPrompter({ ...IDENTITY, ...MEETINGS });
    expect(
      (await runWizard({ registry: calendarRegistry(), scripted: false, prompter: taken, apply: applySpy().apply })).ok,
    ).toBe(true);
    expect(taken.shown).toContain(DEFAULT_PICTURE_NOTE);
    expect(taken.shown).not.toContain(NO_PICTURE_NOTE);

    const none = scriptedPrompter({ ...IDENTITY, ...MEETINGS, [CHARACTER_MODE_KEY]: 'none' });
    expect(
      (await runWizard({ registry: calendarRegistry(), scripted: false, prompter: none, apply: applySpy().apply })).ok,
    ).toBe(true);
    expect(none.shown).toContain(NO_PICTURE_NOTE);

    // Nothing is said of a receptionist that does not join meetings.
    const phone = scriptedPrompter({ ...IDENTITY, 'reach.phone': false });
    expect(
      (await runWizard({ registry: calendarRegistry(), scripted: false, prompter: phone, apply: applySpy().apply })).ok,
    ).toBe(true);
    expect(phone.shown).not.toContain(NO_PICTURE_NOTE);
    expect(phone.shown).not.toContain(DEFAULT_PICTURE_NOTE);
  });

  it('applying imports the chosen default character at the terminal, and doctor says which picture it shows', async () => {
    const h = setupHome();
    const init = await h.run([
      'init',
      '--yes',
      '--receptionist',
      'studio',
      ...['--brand', 'Example Studio'],
      ...['--blurb', 'Design consulting.'],
      '--no-record-audio',
    ]);
    expect(init.err).toBe('');
    // No character chosen and no meetings: nothing is imported, and doctor would say there is no picture.
    expect(readInstalledCharacter(h.home, 'studio')).toBeNull();
    expect(pictureFinding(h.home, 'studio')).toMatchObject({ level: 'warn', message: `studio: ${NO_PICTURE_NOTE}` });
    expect(pictureFinding(h.home, 'studio').fix).toContain('cardea character import studio --default');

    const terminal = createOperationContext({ home: h.home, via: 'cli', services: h.services });
    const answers = { ...plainAnswers('team'), [CHARACTER_MODE_KEY]: 'default' };
    expect(await operations.invoke(terminal, 'receptionist.add', answers)).toMatchObject({
      slug: 'team',
      problems: [],
    });
    expect(readInstalledCharacter(h.home, 'team')?.manifest.name).toBe('Doorway');
    expect(pictureFinding(h.home, 'team')).toEqual({
      level: 'ok',
      message: 'team: joins meetings as Doorway on camera.',
    });

    // A character is imported at the terminal only (D41).
    const remote = createOperationContext({ home: h.home, via: 'api', services: h.services });
    const refused = await operations
      .invoke(remote, 'receptionist.add', { ...plainAnswers('desk'), [CHARACTER_MODE_KEY]: 'default' })
      .catch((error: unknown) => error);
    expect(JSON.stringify(refused, Object.getOwnPropertyNames(refused ?? {}))).toContain('imported at the terminal');
    expect(readInstalledCharacter(h.home, 'desk')).toBeNull();
  });
});
