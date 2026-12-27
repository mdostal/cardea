// One word for each thing (PANT-3613, s27-words): the first time the Assistants page opens, one sentence says what a
// receptionist, an assistant and a role are. "Got it" is remembered in this browser only (a flag, nothing about a call).
import { useState } from 'react';
import { Button } from '../components/Button';

export const THREE_WORDS_KEY = 'cardea.ui.three-words';

export const THREE_WORDS =
  'A receptionist is the desk, with its numbers, rules and knowledge; an assistant is who answers there, with a name, a voice, a manner and a face; a role is what the assistant does there.';

function seenBefore(): boolean {
  try {
    return window.localStorage.getItem(THREE_WORDS_KEY) === 'seen';
  } catch {
    return false;
  }
}

function remember() {
  try {
    window.localStorage.setItem(THREE_WORDS_KEY, 'seen');
  } catch {
    // Storage refused (private mode): the sentence goes for this page only.
  }
}

export function ThreeWords() {
  const [seen, setSeen] = useState(seenBefore);
  if (seen) return null;
  return (
    <aside className="card row spread" aria-label="What the words mean">
      <p>{THREE_WORDS}</p>
      <Button
        variant="quiet"
        onClick={() => {
          remember();
          setSeen(true);
        }}
      >
        Got it
      </Button>
    </aside>
  );
}
