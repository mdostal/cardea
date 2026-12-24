// The wizard's character step (s9-character-format, D65, D66):
// Asks whether the receptionist has a character: none, the default, a folder, or an adapter.
// Says in one line that characters are made elsewhere.
import type { AdapterDescriptor, Answers } from '@cardea/conversation';
import { CHARACTER_LOCAL_ID } from '../../adapters/character/local.js';
import { NO_PICTURE_NOTE } from '../../character/meeting-name.js';
import { CHARACTER_CAPABILITY } from '../../contracts/character.js';
import type { CoreWizardStep } from '../plan.js';

export const CHARACTER_STEP_ID = CHARACTER_CAPABILITY;
export const CHARACTER_FOLDER_STEP_ID = 'character_folder';
export const CHARACTER_MODE_KEY = 'character.mode';
export const CHARACTER_FOLDER_KEY = 'character.folder';

export { NO_PICTURE_NOTE };

export const CHARACTER_ONE_LINE_HELP =
  'Characters are made elsewhere (in a tool such as Flayr or your own folder) and imported into Cardea.';

/** The character a receptionist that joins meetings gets unless the operator chooses otherwise (PANT-2801). */
export const CHARACTER_DEFAULT_MODE = 'default';
export const CHARACTER_NONE_MODE = 'none';

/** Said at review of a receptionist that joins meetings with the bundled default character. */
export const DEFAULT_PICTURE_NOTE =
  'Joins meetings with the default Doorway Voice character on camera; choose none to keep the camera off.';

/**
 * The character the answers come to: the one chosen, otherwise the default for a receptionist that joins
 * meetings (it reads invitations from a calendar) and none for one that does not. Skipping the question
 * is not choosing none.
 */
export function characterModeOf(answers: Answers, joinsMeetings: boolean): string {
  const chosen = answers[CHARACTER_MODE_KEY];
  if (typeof chosen === 'string' && chosen !== '' && chosen !== 'auto') return chosen;
  return joinsMeetings ? CHARACTER_DEFAULT_MODE : CHARACTER_NONE_MODE;
}

/** What the review says of the character of a receptionist that joins meetings; nothing otherwise. */
export function characterReviewNote(answers: Answers, joinsMeetings: boolean): string | undefined {
  if (!joinsMeetings) return undefined;
  const mode = characterModeOf(answers, joinsMeetings);
  if (mode === CHARACTER_NONE_MODE) return NO_PICTURE_NOTE;
  if (mode === CHARACTER_DEFAULT_MODE) return DEFAULT_PICTURE_NOTE;
  return undefined;
}

export function characterStep(adapters: readonly AdapterDescriptor<string>[], joinsMeetings = false): CoreWizardStep {
  const externalAdapters = adapters
    .filter((a) => a.capability === CHARACTER_CAPABILITY && a.id !== CHARACTER_LOCAL_ID)
    .map((a) => a.id);

  return {
    id: CHARACTER_STEP_ID,
    title: 'Choose a look and voice',
    help: CHARACTER_ONE_LINE_HELP,
    fields: [
      {
        name: CHARACTER_MODE_KEY,
        label: 'Does this receptionist have a character?',
        kind: 'choice',
        required: false,
        // A receptionist that joins meetings shows a picture unless the operator says none (PANT-2801).
        // The meeting decision follows this screen. Preserve its default unless the operator picks a picture or turns it off.
        default: joinsMeetings ? CHARACTER_DEFAULT_MODE : 'auto',
        choices: ['auto', CHARACTER_NONE_MODE, CHARACTER_DEFAULT_MODE, 'folder', ...externalAdapters],
      },
    ],
  };
}

export const CHARACTER_FOLDER_STEP: CoreWizardStep = {
  id: CHARACTER_FOLDER_STEP_ID,
  title: 'Character folder',
  fields: [
    {
      name: CHARACTER_FOLDER_KEY,
      label: 'Path to the character folder',
      kind: 'text',
      required: true,
    },
  ],
};

/** Returns true when the operator chose to import a character from a local folder. */
export function wantsCharacterFolder(answers: Answers): boolean {
  return answers[CHARACTER_MODE_KEY] === 'folder';
}
