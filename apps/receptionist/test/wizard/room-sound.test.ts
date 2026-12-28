import { describe, expect, it } from 'vitest';
import { ROOM_SOUND_CHOICES } from '../../src/room-sound/kinds.js';
import { answerFor, choiceOptions } from '../../src/wizard/options.js';
import { fieldProblem } from '../../src/wizard/plan.js';
import {
  ROOM_SOUND_CHOICE_KEY,
  ROOM_SOUND_KINDS_KEY,
  ROOM_SOUND_LEVEL_KEY,
  ROOM_SOUND_STEP,
  roomSoundFromAnswers,
} from '../../src/wizard/steps/room-sound.js';

describe('the wizard room sound step (D79)', () => {
  const [choice, kinds, level] = ROOM_SOUND_STEP.fields;

  it('asks one question that offers none, every kind and random, with none taken on Enter', () => {
    expect(choice).toMatchObject({ name: ROOM_SOUND_CHOICE_KEY, kind: 'choice', default: 'none' });
    expect(choice?.choices).toEqual([...ROOM_SOUND_CHOICES]);
    expect(choice?.choices).toEqual([
      'none',
      'home',
      'coffee_shop',
      'traffic',
      'music',
      'office',
      'call_centre',
      'random',
    ]);
    expect(choice?.silent).toBeUndefined();
  });

  it('describes every sound in plain words and accepts its label as the saved choice', () => {
    if (choice === undefined) throw new Error('no choice field');
    const options = choiceOptions(choice);
    expect(options.map((option) => option.value)).toEqual(ROOM_SOUND_CHOICES);
    for (const option of options) {
      expect(option.label).not.toBe(option.value);
      expect(option.about).toMatch(/\S/);
      expect(answerFor(options, option.label)).toBe(option.value);
    }
    expect(ROOM_SOUND_STEP.help).not.toMatch(/room_sound|coffee_shop|call_centre/);
  });

  it('does not ask the ticked kinds or the level at the prompt; they take the defaults', () => {
    expect(kinds).toMatchObject({ name: ROOM_SOUND_KINDS_KEY, silent: true });
    expect(kinds?.default).toBe('home,coffee_shop,traffic,music,office,call_centre');
    expect(level).toMatchObject({ name: ROOM_SOUND_LEVEL_KEY, silent: true, default: '-30' });
  });

  it('refuses a choice that is not offered', () => {
    if (choice === undefined) throw new Error('no choice field');
    expect(fieldProblem(choice, 'airport')).toMatch(/room_sound\.choice must be one of: none, home/);
    expect(fieldProblem(choice, 'office')).toBeUndefined();
  });

  it('checks the kinds and the level an answers file gives', () => {
    const check = (answers: Record<string, string>) => ROOM_SOUND_STEP.check?.(answers);
    expect(check({ [ROOM_SOUND_KINDS_KEY]: 'home,airport' })).toMatch(/room_sound\.kinds must be one or more of/);
    expect(check({ [ROOM_SOUND_KINDS_KEY]: 'home,home' })).toMatch(/room_sound\.kinds/);
    expect(check({ [ROOM_SOUND_LEVEL_KEY]: '-5' })).toMatch(
      /room_sound\.level_dbfs must be a whole number from -60 to -20/,
    );
    expect(check({ [ROOM_SOUND_LEVEL_KEY]: 'loud' })).toMatch(/room_sound\.level_dbfs/);
    expect(check({ [ROOM_SOUND_KINDS_KEY]: 'music, home', [ROOM_SOUND_LEVEL_KEY]: '-40' })).toBeUndefined();
  });

  it('turns the answers into the setting, with the defaults for what was left out', () => {
    expect(roomSoundFromAnswers({})).toEqual({
      ok: true,
      choice: {
        choice: 'none',
        kinds: ['home', 'coffee_shop', 'traffic', 'music', 'office', 'call_centre'],
        level_dbfs: -30,
      },
    });
    expect(
      roomSoundFromAnswers({
        [ROOM_SOUND_CHOICE_KEY]: 'random',
        [ROOM_SOUND_KINDS_KEY]: 'office, home',
        [ROOM_SOUND_LEVEL_KEY]: '-36',
      }),
    ).toEqual({ ok: true, choice: { choice: 'random', kinds: ['home', 'office'], level_dbfs: -36 } });
    expect(roomSoundFromAnswers({ [ROOM_SOUND_CHOICE_KEY]: 'airport' })).toMatchObject({ ok: false });
    expect(roomSoundFromAnswers({ [ROOM_SOUND_LEVEL_KEY]: '0' })).toMatchObject({ ok: false });
  });
});
