// Plays a call's recording from its row in the list (PANT-3736). The sound is fetched with the session, on Play only,
// into a blob address that goes with it. One at a time: another Play, or leaving the list, stops it.
import { useCallback, useEffect, useRef, useState } from 'react';
import { OperationError } from '../api/client';
import { useServices } from '../app/services';
import { dropSound, takeSound } from './one-sound';

export interface RowSound {
  /** The row that is being fetched, heard or could not be; `slug id`. */
  at: string | null;
  state: 'idle' | 'making' | 'playing';
  problem: string | null;
  /** Plays this one, or stops it when it is the one playing. */
  toggle(slug: string, id: string): void;
}

export const rowKeyOf = (slug: string, id: string) => `${slug} ${id}`;

const IDLE = { at: null, state: 'idle', problem: null } as const;

export function useRowSound(): RowSound {
  const { client } = useServices();
  const [now, setNow] = useState<Pick<RowSound, 'at' | 'state' | 'problem'>>(IDLE);
  /** Ends what is being fetched or heard. */
  const end = useRef<(() => void) | null>(null);

  useEffect(() => () => end.current?.(), []);

  const toggle = useCallback(
    (slug: string, id: string) => {
      const key = rowKeyOf(slug, id);
      const same = now.at === key && now.state !== 'idle';
      end.current?.();
      if (same) return;
      const controller = new AbortController();
      let audio: HTMLAudioElement | null = null;
      let src: string | null = null;
      const over = (problem: string | null) => {
        if (controller.signal.aborted) return;
        controller.abort();
        audio?.pause();
        if (src !== null) URL.revokeObjectURL(src);
        dropSound(stop);
        if (end.current === stop) end.current = null;
        setNow(problem === null ? IDLE : { at: key, state: 'idle', problem });
      };
      const stop = () => over(null);
      end.current = stop;
      setNow({ at: key, state: 'making', problem: null });
      client.recording(slug, id, controller.signal).then(
        (blob) => {
          if (controller.signal.aborted) return;
          src = URL.createObjectURL(blob);
          audio = new Audio(src);
          audio.onended = stop;
          audio.onerror = () => over('This browser could not play the recording.');
          takeSound(stop);
          setNow({ at: key, state: 'playing', problem: null });
          audio.play()?.catch(() => over('The browser did not start the sound. Press Play again.'));
        },
        (error: unknown) =>
          over(error instanceof OperationError ? error.message : 'The recording could not be fetched.'),
      );
    },
    [client, now],
  );

  return { ...now, toggle };
}
