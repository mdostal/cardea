// Hearing a room sound as a caller would (PANT-4293). The server makes the whole of it, through the mixer and the
// phone codec of a call; the page only plays it. It plays on a press, stops on a second one and on leaving the page.
import { useCallback, useEffect, useRef, useState } from 'react';
import { OperationError } from '../api/client';
import type { OperationInput } from '../api/operations';
import { useServices } from '../app/services';
import { SILENCE } from './sampler';

export type RoomSoundAsked = Omit<OperationInput<'room_sound.preview'>, 'audio' | 'level' | 'alone' | 'make_voice'>;
export type Way = 'cached' | 'make' | 'alone';

export interface RoomPreview {
  /** The key of what is being made, asked about or played. */
  at: string | null;
  /** `needed`: no sample of the voice is here; the person chooses whether to make one. */
  state: 'idle' | 'making' | 'needed' | 'playing';
  /** Whether the voice is over the sound that plays. */
  spoken: boolean;
  problem: string | null;
  /** Plays it, or stops it when `key` is the one playing. */
  press(key: string, asked: RoomSoundAsked, level: number): void;
  /** The answer to `needed`. */
  go(way: 'make' | 'alone'): void;
  /** Plays what is playing again at another level. */
  relevel(level: number): void;
  stop(): void;
}

const AUDIO = /^data:audio\/wav;base64,[A-Za-z0-9+/=]+$/;
const IDLE = { at: null, state: 'idle', spoken: false } as const;

export function useRoomPreview(): RoomPreview {
  const { client } = useServices();
  const [now, setNow] = useState<Pick<RoomPreview, 'at' | 'state' | 'spoken'>>(IDLE);
  const [problem, setProblem] = useState<string | null>(null);
  const element = useRef<HTMLAudioElement | null>(null);
  /** Only the newest press may play. */
  const press = useRef(0);
  const last = useRef<{ key: string; asked: RoomSoundAsked; level: number; way: Way } | null>(null);

  const halt = useCallback(() => {
    press.current++;
    element.current?.pause();
  }, []);
  const stop = useCallback(() => {
    halt();
    setNow(IDLE);
  }, [halt]);
  useEffect(() => halt, [halt]);

  const start = useCallback(
    async (key: string, asked: RoomSoundAsked, level: number, way: Way) => {
      const mine = ++press.current;
      last.current = { key, asked, level, way };
      const audio = element.current ?? new Audio();
      element.current = audio;
      audio.pause();
      audio.onended = null;
      // Inside the press: browsers let only such an element play once the sound is there.
      audio.src = SILENCE;
      void audio.play()?.catch(() => {});
      setProblem(null);
      setNow({ at: key, state: 'making', spoken: false });
      const fail = (words: string) => {
        if (mine !== press.current) return;
        setNow(IDLE);
        setProblem(words);
      };
      try {
        const result = await client.call('room_sound.preview', {
          ...asked,
          level,
          audio: true,
          ...(way === 'alone' ? { alone: true } : {}),
          ...(way === 'make' ? { make_voice: true } : {}),
        });
        if (mine !== press.current) return;
        if (result.kind !== 'done') return fail('That could not be played. Try again.');
        if (result.data.voice === 'needed') return setNow({ at: key, state: 'needed', spoken: false });
        if (!result.data.audio || !AUDIO.test(result.data.audio)) return fail('That could not be played. Try again.');
        // The sample of the voice is here now: the same sound at another level costs nothing.
        if (way === 'make') last.current = { key, asked, level, way: 'cached' };
        audio.onended = () => mine === press.current && setNow(IDLE);
        audio.src = result.data.audio;
        await audio.play();
        if (mine === press.current) setNow({ at: key, state: 'playing', spoken: result.data.voice === 'spoken' });
      } catch (error) {
        fail(error instanceof OperationError ? error.message : 'The browser did not play it. Press Play again.');
      }
    },
    [client],
  );

  return {
    ...now,
    problem,
    stop,
    press: (key, asked, level) => (now.at === key ? stop() : void start(key, asked, level, 'cached')),
    go: (way) => last.current && void start(last.current.key, last.current.asked, last.current.level, way),
    relevel: (level) => {
      // A sample that is being made is paid for once: that one is let through as it was asked.
      const paying = now.state === 'making' && last.current?.way === 'make';
      if (now.state === 'idle' || now.state === 'needed' || paying || !last.current) {
        if (last.current) last.current.level = level;
        return;
      }
      void start(last.current.key, last.current.asked, level, last.current.way === 'alone' ? 'alone' : 'cached');
    },
  };
}
