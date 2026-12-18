// Which name the other people in a meeting see and hear (PANT-2801, grill finding V1).
//
// - Spoken name (the opening line's `{name}`, the leaving and takeover lines, the name people say to
//   address the receptionist, and the name the model introduces itself by): the installed character's
//   `name` when the receptionist has a character, otherwise the receptionist's own name.
// - Shown name (the meeting's participant name and the camera's label): `meetings.display_name` when the
//   operator set one, shown as written; otherwise the spoken name followed by "(AI assistant)".
//
// The receptionist's own name keeps naming the receptionist everywhere else (settings, lists, the
// phone). The character is who appears in a meeting, so its name is the one heard and seen there.
import type { InstalledCharacter } from './store.js';

/** Said by the wizard's review and by doctor of a receptionist that joins meetings with no character. */
export const NO_PICTURE_NOTE =
  'Joins meetings with no picture: the camera stays off because this receptionist has no character.';

/** The name the receptionist speaks by in a meeting: its character's, or its own without one. */
export function meetingSpeakingName(
  receptionistName: string,
  character: Pick<InstalledCharacter, 'manifest'> | null | undefined,
): string {
  const named = character?.manifest.name.replace(/\s+/g, ' ').trim();
  return named ? named : receptionistName;
}
