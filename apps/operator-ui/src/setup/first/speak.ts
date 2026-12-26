// The spoken lines of the start page (PANT-3527): what Cardea says while it reads, and how the receptionist would
// answer. They are said by a voice of the speech provider that is set up; the browser's own speech, which sounds
// like a machine and is silent in many browsers, only stands in where that voice cannot be had (PANT-3555). Only ever
// used from a press: nothing plays before one, and every line is on the page as text as well.
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useSelection, useServices } from '../../app/services';

type Voice = { provider: 'google' | 'openai'; voice: string };

/** Cardea's own voice, by the provider that has a key, best first. */
export const CARDEA_VOICES: readonly Voice[] = [
  { provider: 'google', voice: 'Sulafat' },
  { provider: 'openai', voice: 'coral' },
];
/** The voice a receptionist drafted as "Warm and brief" is given when it is made (`voice-suggest.ts`). */
export const FIRST_VOICES: readonly Voice[] = [
  { provider: 'google', voice: 'Achird' },
  { provider: 'openai', voice: 'sage' },
];

const AUDIO = /^data:audio\/(?:mpeg|wav);base64,[A-Za-z0-9+/=]+$/;
/** Played inside the press: a browser lets only such an element play once the voice is there. */
const SILENCE = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQIAAAAAAA==';

const browserSpeaks = () =>
  typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;

export interface Spoken {
  /** Called in the press itself, before the first line: stops what plays and lets sound start. */
  begin(): void;
  /** Says `text` after the lines before it. */
  say(text: string, voices?: readonly Voice[]): void;
  hush(): void;
}

export function useSpoken(): Spoken {
  const { client } = useServices();
  const { slug } = useSelection();
  const audio = useRef<HTMLAudioElement | null>(null);
  /** Only lines of the newest press are said. */
  const press = useRef(0);
  const last = useRef<Promise<void>>(Promise.resolve());
  const ended = useRef<(() => void) | null>(null);
  const speaker = useRef<Promise<string | null> | null>(null);

  const hush = useCallback(() => {
    press.current++;
    last.current = Promise.resolve();
    audio.current?.pause();
    ended.current?.();
    if (browserSpeaks()) window.speechSynthesis.cancel();
  }, []);

  useEffect(() => hush, [hush]);

  return useMemo(() => {
    // A first install has no receptionist yet: the setup helper speaks with the key that is there.
    const who = () => {
      speaker.current ??= slug
        ? Promise.resolve(slug)
        : client.call('setup.talk.start', {}).then(
            (made) => (made.kind === 'done' && !made.data.needs_model ? made.data.slug : null),
            () => null,
          );
      return speaker.current;
    };
    const make = async (text: string, voices: readonly Voice[]): Promise<string | null> => {
      const by = await who();
      if (by === null) return null;
      for (const { provider, voice } of voices) {
        try {
          const made = await client.call('character.sample', { slug: by, provider, voice, text, audio: true });
          if (made.kind === 'done' && made.data.audio && AUDIO.test(made.data.audio)) return made.data.audio;
        } catch {
          // No key for this provider, or it did not answer: the next one is asked.
        }
      }
      return null;
    };
    const play = (source: string) =>
      new Promise<boolean>((resolve) => {
        const element = audio.current;
        if (element === null) return resolve(false);
        const done = (said: boolean) => {
          ended.current = null;
          element.onended = null;
          resolve(said);
        };
        ended.current = () => done(true);
        element.onended = () => done(true);
        element.src = source;
        Promise.resolve(element.play()).catch(() => done(false));
      });
    return {
      hush,
      begin() {
        hush();
        try {
          audio.current ??= new Audio();
          audio.current.src = SILENCE;
          void audio.current.play()?.catch(() => {});
        } catch {
          audio.current = null;
        }
      },
      say(text, voices = CARDEA_VOICES) {
        if (text.trim() === '') return;
        const mine = press.current;
        const made = make(text, voices);
        last.current = last.current.then(async () => {
          const source = await made;
          if (mine !== press.current) return;
          if (source !== null && (await play(source))) return;
          if (mine === press.current && browserSpeaks())
            window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
        });
      },
    };
  }, [client, slug, hush]);
}
