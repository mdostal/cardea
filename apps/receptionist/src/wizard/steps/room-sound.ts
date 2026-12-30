// The wizard's room sound step (D79): a quiet room sound under the receptionist's voice on calls and
// in meetings. "none" is offered and is the default, so a scripted run that leaves the answer out
// gets no room sound. Which kinds `random` picks from and the level are not asked at the prompt:
// they take their defaults unless an answers document sets them, and are settings afterwards.
import type { Answers } from '@cardea/conversation';
import {
  OLD_ROOM_SOUND_NAMES,
  parseRoomSoundChoice,
  parseRoomSoundKinds,
  ROOM_SOUND_CHOICES,
  ROOM_SOUND_DEFAULTS,
  ROOM_SOUND_KINDS,
  ROOM_SOUND_LEVEL,
  type RoomSoundKind,
  type RoomSoundSettings,
} from '../../room-sound/kinds.js';
import type { CoreWizardStep } from '../plan.js';

export const ROOM_SOUND_CHOICE_KEY = 'room_sound.choice';
/** The step is named after the settings block it fills. */
export const ROOM_SOUND_STEP_ID = ROOM_SOUND_CHOICE_KEY.slice(0, ROOM_SOUND_CHOICE_KEY.indexOf('.'));
export const ROOM_SOUND_KINDS_KEY = 'room_sound.kinds';
export const ROOM_SOUND_LEVEL_KEY = 'room_sound.level_dbfs';

const KINDS_RULE = `${ROOM_SOUND_KINDS_KEY} must be one or more of ${ROOM_SOUND_KINDS.join(', ')}, comma-separated.`;
const LEVEL_RULE = `${ROOM_SOUND_LEVEL_KEY} must be a whole number from ${ROOM_SOUND_LEVEL.min} to ${ROOM_SOUND_LEVEL.max}.`;

export const ROOM_SOUND_HELP = [
  'You can play a quiet sound behind the voice, such as a fan or a quiet office.',
  'It stops when a person takes over.',
  'The assistant still says it is not a person when someone sincerely asks.',
].join(' ');

function levelOf(value: unknown): number | undefined {
  const text = String(value);
  if (!/^-\d+$/.test(text)) return undefined;
  const level = Number(text);
  // Answers kept from an earlier version may hold a level that was allowed then; it comes down to today's loudest.
  return level >= ROOM_SOUND_LEVEL.min && level <= ROOM_SOUND_LEVEL.oldMax
    ? Math.min(level, ROOM_SOUND_LEVEL.max)
    : undefined;
}

export const ROOM_SOUND_STEP: CoreWizardStep = {
  id: ROOM_SOUND_STEP_ID,
  title: 'Sound in the background',
  help: ROOM_SOUND_HELP,
  fields: [
    {
      name: ROOM_SOUND_CHOICE_KEY,
      label: 'Background sound',
      kind: 'choice',
      required: false,
      // Beds of one's own are added on the Customize page, once there is a receptionist.
      choices: ROOM_SOUND_CHOICES.filter((choice) => choice !== 'own'),
      accepts: ['own', ...OLD_ROOM_SOUND_NAMES],
      default: ROOM_SOUND_DEFAULTS.choice,
    },
    {
      name: ROOM_SOUND_KINDS_KEY,
      label: 'The kinds "random" picks from',
      kind: 'text',
      required: false,
      default: ROOM_SOUND_DEFAULTS.kinds.join(','),
      silent: true,
    },
    {
      name: ROOM_SOUND_LEVEL_KEY,
      label: 'Level in dBFS',
      kind: 'text',
      required: false,
      default: String(ROOM_SOUND_DEFAULTS.level_dbfs),
      silent: true,
    },
  ],
  check(answers) {
    const kinds = answers[ROOM_SOUND_KINDS_KEY];
    if (kinds !== undefined && kinds !== '' && parseRoomSoundKinds(String(kinds)) === undefined) return KINDS_RULE;
    const level = answers[ROOM_SOUND_LEVEL_KEY];
    if (level !== undefined && level !== '' && levelOf(level) === undefined) return LEVEL_RULE;
    return undefined;
  },
};

export type RoomSoundAnswers = { ok: true; choice: RoomSoundSettings } | { ok: false; reason: string };

/** The room sound the answers hold; what is left out takes its default. */
export function roomSoundFromAnswers(answers: Answers): RoomSoundAnswers {
  const given = (key: string) => {
    const value = answers[key];
    return value === undefined || value === '' ? undefined : value;
  };
  const choice = given(ROOM_SOUND_CHOICE_KEY) ?? ROOM_SOUND_DEFAULTS.choice;
  const known = parseRoomSoundChoice(String(choice));
  if (known === undefined) {
    return { ok: false, reason: `${ROOM_SOUND_CHOICE_KEY} must be one of: ${ROOM_SOUND_CHOICES.join(', ')}.` };
  }
  const kindsText = given(ROOM_SOUND_KINDS_KEY);
  const kinds = kindsText === undefined ? ROOM_SOUND_DEFAULTS.kinds.join(',') : parseRoomSoundKinds(String(kindsText));
  if (kinds === undefined) return { ok: false, reason: KINDS_RULE };
  const levelText = given(ROOM_SOUND_LEVEL_KEY);
  const level = levelText === undefined ? ROOM_SOUND_DEFAULTS.level_dbfs : levelOf(levelText);
  if (level === undefined) return { ok: false, reason: LEVEL_RULE };
  return { ok: true, choice: { choice: known, kinds: kinds.split(',') as RoomSoundKind[], level_dbfs: level } };
}
