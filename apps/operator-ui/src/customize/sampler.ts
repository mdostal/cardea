// Hearing a voice with one press (PANT-3532). One sound plays at a time: a new press stops the one before, a press
// on what is playing stops it. What was heard once in this visit plays again at once, with no request; the server
// keeps its own copy as well, so nothing is made twice. Nothing plays before a press.
import { useCallback, useEffect, useRef, useState } from 'react';
import { OperationError } from '../api/client';
import type { OperationInput } from '../api/operations';
import { useServices } from '../app/services';

export type Sample = Omit<OperationInput<'character.sample'>, 'audio'>;

const AUDIO = /^data:audio\/(?:mpeg|wav);base64,[A-Za-z0-9+/=]+$/;
/** A moment of silence, played inside the press: browsers let only such an element play once the voice is there. */
export const SILENCE = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQIAAAAAAA==';

export interface Sampler {
  /** The key of what is being made or played. */
  at: string | null;
  state: 'idle' | 'making' | 'playing';
  problem: string | null;
  /** Plays `sample`, or stops it when `key` is the one playing. */
  play(key: string, sample: Sample): void;
  stop(): void;
}

export function useSampler(): Sampler {
  const { client } = useServices();
  const [now, setNow] = useState<Pick<Sampler, 'at' | 'state'>>({ at: null, state: 'idle' });
  const [problem, setProblem] = useState<string | null>(null);
  const element = useRef<HTMLAudioElement | null>(null);
  const kept = useRef(new Map<string, Promise<string>>());
  /** Only the newest press may play. */
  const press = useRef(0);

  const stop = useCallback(() => {
    press.current++;
    element.current?.pause();
    setNow({ at: null, state: 'idle' });
  }, []);
  useEffect(
    () => () => {
      press.current++;
      element.current?.pause();
    },
    [],
  );

  const play = useCallback(
    (key: string, sample: Sample) => {
      if (now.at === key) return stop();
      const mine = ++press.current;
      const audio = element.current ?? new Audio();
      element.current = audio;
      audio.pause();
      audio.onended = null;
      audio.src = SILENCE;
      void audio.play()?.catch(() => {});
      setProblem(null);
      setNow({ at: key, state: 'making' });
      const id = JSON.stringify([
        sample.slug,
        sample.provider,
        sample.model,
        sample.voice,
        sample.instructions,
        sample.text,
      ]);
      let made = kept.current.get(id);
      if (!made) {
        made = client.call('character.sample', { ...sample, audio: true }).then((result) => {
          if (result.kind !== 'done' || !result.data.audio || !AUDIO.test(result.data.audio))
            throw new Error('no audio');
          return result.data.audio;
        });
        kept.current.set(id, made);
        // A failure is asked again on the next press.
        made.catch(() => kept.current.delete(id));
      }
      made.then(
        async (source) => {
          if (mine !== press.current) return;
          audio.onended = () => mine === press.current && setNow({ at: null, state: 'idle' });
          audio.src = source;
          try {
            await audio.play();
            if (mine === press.current) setNow({ at: key, state: 'playing' });
          } catch {
            if (mine !== press.current) return;
            setNow({ at: null, state: 'idle' });
            setProblem('The browser did not play it. Press Play again.');
          }
        },
        (error: unknown) => {
          if (mine !== press.current) return;
          setNow({ at: null, state: 'idle' });
          setProblem(error instanceof OperationError ? error.message : 'That voice could not be played. Try again.');
        },
      );
    },
    [client, now.at, stop],
  );
  return { ...now, problem, play, stop };
}
