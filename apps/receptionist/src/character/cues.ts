// What the camera and the operator's live panel show beside the character's own frame, for each state
// (PANT-2801). A character may ship one picture only (the bundled default has `idle` alone), so the
// state is also shown by a labelled badge and a ring in the character's palette: whoever watches the
// meeting and the operator see the same state, even where the character has no frame for it.
import { CHARACTER_STATES, type CharacterPalette, type CharacterState } from './format.js';

export interface CharacterStateCue {
  /** Plain words for the state, drawn on the camera and shown in the operator panel. */
  label: string;
  /** A `#RRGGBB` colour for the badge and ring. */
  colour: string;
}

/** The words for each state. `idle` has none: a character at rest shows no badge. */
export const CHARACTER_STATE_LABELS: Readonly<Record<CharacterState, string>> = Object.freeze({
  idle: '',
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Speaking',
  pleased: 'Pleased',
  sorry: 'Sorry',
  confused: 'Not sure',
  goodbye: 'Goodbye',
});

const LISTENING = '#2b9a9e';
const SPEAKING = '#e0a030';
const QUIET = '#94a3b8';

/** The badge and ring of every state but `idle`, in the character's palette where it has one. */
export function characterStateCues(palette?: CharacterPalette): Partial<Record<CharacterState, CharacterStateCue>> {
  const colours: Record<CharacterState, string> = {
    idle: QUIET,
    listening: palette?.primary ?? LISTENING,
    speaking: palette?.accent ?? SPEAKING,
    thinking: QUIET,
    pleased: palette?.accent ?? SPEAKING,
    sorry: QUIET,
    confused: QUIET,
    goodbye: palette?.primary ?? LISTENING,
  };
  const cues: Partial<Record<CharacterState, CharacterStateCue>> = {};
  for (const state of CHARACTER_STATES) {
    const label = CHARACTER_STATE_LABELS[state];
    if (label) cues[state] = { label, colour: colours[state] };
  }
  return cues;
}
