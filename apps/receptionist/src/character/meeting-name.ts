// Which name the other people in a meeting see and hear (PANT-2801, grill finding V1).
//
// - Spoken name (the opening line's `{name}`, the leaving and takeover lines, the name people say to
//   address the receptionist, and the name the model introduces itself by): the installed character's
//   `name` when the receptionist has a character, otherwise the receptionist's own name. A receptionist
//   named like its company goes by `meetings.display_name` instead, when there is one (PANT-3285).
// - Shown name (the meeting's participant name and the camera's label): `meetings.display_name` when the
//   operator set one, shown as written; otherwise the spoken name followed by "(AI assistant)".
//
// The receptionist's own name keeps naming the receptionist everywhere else (settings, lists, the
// phone). The character is who appears in a meeting, so its name is the one heard and seen there.
import { NAMELESS_ASSISTANT, SOMEBODY } from '../store/answers-for.js';
import type { InstalledCharacter } from './store.js';

/** Said by the wizard's review and by doctor of a receptionist that joins meetings with no character (PANT-4774). */
export const NO_PICTURE_NOTE =
  'No face is chosen, so meetings show Cardea’s plain default picture with the name of the assistant.';

const tidy = (name: string): string => name.replace(/\s+/g, ' ').trim();

/** True when two names are said the same: the receptionist has no name of its own beside the company's. */
export const sameName = (a: string, b: string): boolean => tidy(a).toLowerCase() === tidy(b).toLowerCase();

/**
 * The name the receptionist speaks by in a meeting: its character's, or its own without one. When its own name is
 * only the company's (`answersFor`), the name it is shown under is its name (`meetings.display_name`, without
 * "(AI assistant)"), so the company is not said as its name (PANT-3285).
 */
export function meetingSpeakingName(
  receptionistName: string,
  character: Pick<InstalledCharacter, 'manifest'> | null | undefined,
  shown: { answersFor?: string; displayName?: string | undefined } = {},
): string {
  const named = character ? tidy(character.manifest.name) : '';
  if (named) return named;
  const { answersFor, displayName } = shown;
  if (answersFor === undefined || displayName === undefined || !sameName(receptionistName, answersFor)) {
    return receptionistName === SOMEBODY ? NAMELESS_ASSISTANT : receptionistName;
  }
  const own = receptionistName === SOMEBODY ? NAMELESS_ASSISTANT : receptionistName;
  return tidy(displayName.replace(/\(\s*AI assistant\s*\)/i, '')) || own;
}
