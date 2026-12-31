// A microphone button for any text box (PANT-3517): Speak starts listening, Stop stops it, and the
// words are handed to the box to be changed before it is sent. Nothing is sent by itself.
//
// It uses the speech-to-text the install already has for this receptionist, the same as Talk by voice,
// and says who hears the voice before the browser asks for the microphone. With no speech-to-text set
// up it says what is missing instead. Leaving the page lets go of the microphone; no sound is kept.

import { useEffect, useRef, useState } from 'react';
import type { VoiceMissing } from '../api/operations';
import { spokenInto } from '../app/holding';
import { useServices } from '../app/services';
import { type DictationHandle, type DictationNotice, startDictation } from '../talk/dictation';
import { microphoneAllowedHere } from '../talk/voice';
import { PLAIN_HTTP_NOTE, useVoiceState, VOICE_HEARD_BY } from '../talk/voice-state';
import { Button } from './Button';

export const SPEAK = 'Speak';
export const STOP_SPEAKING = 'Stop';
export const DICTATION_LISTENING = 'Listening. Your words go in the box; choose Stop when you are done.';
export const DICTATION_NO_RECEPTIONIST =
  'Speaking instead of typing needs a receptionist with voice set up. Type for now.';

/** Why speaking is off, in one line: the same speech-to-text setting as Talk by voice. */
export const DICTATION_MISSING_LINE: Record<VoiceMissing, string> = {
  voice_runtime: 'Speaking instead of typing needs voice set up for this receptionist. Choose its voice in Settings.',
  receptionist: 'Speaking instead of typing needs this receptionist set up first. Finish its setup in Settings.',
  speech_key: 'Speaking instead of typing needs the speech key. Add it in Settings, or on the Talk page.',
  speech_server:
    'Your speech server cannot be reached, so speaking is off. Start it, or choose another speech provider in Settings. Cardea does not send the audio anywhere else.',
  this_voice: 'Speaking instead of typing needs a Google key, or a running speech server. Add one in Settings.',
  not_running: 'Speaking is off until voice runs. Restart Cardea on the Talk page to turn it on.',
};

/** What a stop for a reason says. */
export const DICTATION_STOPPED: Partial<Record<DictationNotice['t'] | 'microphone' | 'connection', string>> = {
  refused: 'This sign-in cannot speak into the box: it needs to be a signed-in browser with the write scope.',
  busy: 'This sign-in is already speaking into a box in another tab. Stop that one first.',
  unavailable: 'Speech-to-text is not running right now, so speaking is off. Type for now.',
  microphone: 'The browser did not give this page the microphone. Allow it for this page and try again.',
  connection: 'The connection for speaking broke. Try again.',
};

/** The box's text with the heard words added after it. */
export function withWords(current: string, words: string): string {
  const added = words.trim();
  if (!added) return current;
  return current && !/\s$/.test(current) ? `${current} ${added}` : `${current}${added}`;
}

export interface DictationButtonProps {
  /** The receptionist whose speech-to-text is used; null when there is none yet. */
  slug: string | null;
  /** Called with each piece of heard text, to be put in the box. */
  onWords(words: string): void;
  disabled?: boolean;
}

export function DictationButton({ slug, onWords, disabled = false }: DictationButtonProps) {
  const { session } = useServices();
  const [voice] = useVoiceState(slug);
  const [listening, setListening] = useState<'off' | 'asking' | 'on' | 'finishing'>('off');
  const [stopped, setStopped] = useState<string | null>(null);
  const handle = useRef<DictationHandle | null>(null);
  const note = useRef<HTMLSpanElement>(null);
  const words = useRef(onWords);
  words.current = onWords;

  // Leaving the page, or another receptionist, lets go of the microphone.
  useEffect(() => {
    if (!slug) return;
    return () => {
      handle.current?.close();
      handle.current = null;
      setListening('off');
    };
  }, [slug]);

  if (!slug) return <span className="small muted dictation-note">{DICTATION_NO_RECEPTIONIST}</span>;
  if (voice.kind === 'unknown' || voice.kind === 'unchecked') return null;
  if (voice.kind === 'missing') {
    return voice.missing ? (
      <span className="small muted dictation-note" data-missing={voice.missing}>
        {DICTATION_MISSING_LINE[voice.missing]}
      </span>
    ) : null;
  }

  const allowed = microphoneAllowedHere();
  const toggle = () => {
    if (handle.current) {
      handle.current.stop();
      setListening('finishing');
      return;
    }
    const token = session.token();
    if (!token) {
      setStopped(DICTATION_STOPPED.refused ?? null);
      return;
    }
    setStopped(null);
    setListening('asking');
    const own = startDictation({
      slug,
      token,
      onNotice: (notice) => {
        if (handle.current !== own) return;
        if (notice.t === 'listening') setListening((now) => (now === 'finishing' ? now : 'on'));
        else if (notice.t === 'words') {
          words.current(notice.text);
          spokenInto(note.current);
        } else {
          handle.current = null;
          setListening('off');
          setStopped(DICTATION_STOPPED[notice.t === 'failed' ? notice.why : notice.t] ?? null);
        }
      },
    });
    handle.current = own;
  };

  const on = listening === 'asking' || listening === 'on';
  return (
    <>
      <Button
        variant={on ? 'danger' : 'secondary'}
        className="dictation-button"
        aria-pressed={on}
        disabled={(disabled && !on) || !allowed || listening === 'finishing'}
        onClick={toggle}
      >
        {on ? STOP_SPEAKING : SPEAK}
      </Button>
      <span ref={note} className="small muted dictation-note" aria-live="polite">
        {!allowed
          ? PLAIN_HTTP_NOTE
          : listening === 'on'
            ? DICTATION_LISTENING
            : listening === 'asking'
              ? 'Starting...'
              : listening === 'finishing'
                ? 'Writing down the last words...'
                : (stopped ?? (voice.heardBy ? VOICE_HEARD_BY[voice.heardBy] : null))}
      </span>
    </>
  );
}
