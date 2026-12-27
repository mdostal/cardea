// The character's 3D face on its own page, to see every state before a conversation does (PANT-3421).
import { useState } from 'react';
import { Button } from '../components/Button';
import { CharacterPanel } from '../live/CharacterPanel';

/** Every state a moving face can show, in the order a conversation meets them, and the words on its button. */
const FACE_STATES = [
  ['idle', 'At rest'],
  ['listening', 'Listening'],
  ['thinking', 'Thinking'],
  ['speaking', 'Speaking'],
  ['pleased', 'Pleased'],
  ['sorry', 'Sorry'],
  ['confused', 'Not sure'],
  ['goodbye', 'Goodbye'],
] as const;

/** The character's 3D face, moving, with a button for each state to see it change (PANT-3421). */
export function MovingFace({ slug }: { slug: string }) {
  const [state, show] = useState<string>('idle');
  return (
    <section className="stack moving-face" aria-label="Moving face">
      <h2>Moving face</h2>
      <p className="muted">This is how it moves in a conversation. Choose what it is doing.</p>
      {/* The model itself, whichever face the assistants wearing it chose (PANT-3429). */}
      <CharacterPanel slug={slug} state={state} face="3d" />
      <fieldset className="row">
        <legend className="visually-hidden">What the face is doing</legend>
        {FACE_STATES.map(([id, label]) => (
          <Button key={id} variant="quiet" aria-pressed={state === id} onClick={() => show(id)}>
            {label}
          </Button>
        ))}
      </fieldset>
    </section>
  );
}
