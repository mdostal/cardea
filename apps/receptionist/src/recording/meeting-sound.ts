// The recorder of a meeting Cardea joined (PANT-4250, s42-sound), for a way in that hands over the sound itself. It
// does not depend on how the receptionist hears: with captions it records all the same, and no speech service is used.
//
// - One meeting, one file: after a dropped connection or a restart the same file is gone on with, silent in between.
// - "Stop recording" deletes the sound so far, whoever says it (D170): `discard`. The end of the meeting keeps it.
import { newOpaqueId } from '../log/audit.js';
import type { CallRecorder } from './host.js';
import type { LocalRecordings } from './local-recordings.js';
import { openSoundTrack, type SoundClock, type SoundTrack } from './sound-file.js';

/** The page's mixer never pauses, so this long without a sample means it is gone. */
const GONE_MS = 15_000;

/** What a way in is asked for: the sound of the whole room, Cardea's own voice too, until it is closed. */
export type OpenMeetingSound = (heard: (samples: Int16Array, atMs: number) => void) => Promise<() => void>;

/** Where a meeting's one recording is remembered while it runs. */
export interface SoundNote {
  read(): Promise<{ id: string; beganAtMs: number } | undefined>;
  began(sound: { id: string; beganAtMs: number }): Promise<void>;
  /** It was deleted: no call may name it any more. */
  gone(id: string): Promise<void>;
}

export function createMeetingRecorder(deps: {
  files: LocalRecordings;
  open: OpenMeetingSound;
  note: SoundNote;
  clock: SoundClock;
  warn?(error: unknown, message: string): void;
}): CallRecorder {
  const { files } = deps;
  let running: { id: string; track: SoundTrack; close: () => void } | undefined;

  const end = (one = running) => {
    if (one === undefined || running !== one) return;
    running = undefined;
    try {
      one.close();
    } finally {
      one.track.stop();
    }
  };

  return {
    async start() {
      // The conversation before a dropped connection may still be ending: one file has one writer.
      end();
      const earlier = await deps.note.read();
      const sound = earlier ?? { id: newOpaqueId(), beganAtMs: deps.clock.now() };
      const track = await openSoundTrack({
        path: files.pathOf(sound.id),
        beganAtMs: sound.beganAtMs,
        clock: deps.clock,
        silentMs: GONE_MS,
        ...(deps.warn === undefined ? {} : { warn: deps.warn }),
      });
      try {
        if (earlier === undefined) await deps.note.began(sound);
        const close = await deps.open((samples, atMs) => track.push('room', samples, atMs));
        const mine = { id: sound.id, track, close };
        running = mine;
        return {
          recordingId: sound.id,
          beganAtMs: sound.beganAtMs,
          lostAtMs: () => track.lostAtMs(),
          stop: async () => end(mine),
        };
      } catch (error) {
        track.stop();
        // What was recorded before a dropped connection stays; an empty file does not.
        if (earlier === undefined) {
          files.delete(sound.id);
          await deps.note.gone(sound.id).catch(() => undefined);
        }
        throw error;
      }
    },
    async stop(_ref, id) {
      if (running?.id === id) end();
    },
    async discard(_ref, id) {
      if (running?.id === id) end();
      files.delete(id);
      await deps.note.gone(id);
    },
    async delete(id) {
      files.delete(id);
    },
  };
}
