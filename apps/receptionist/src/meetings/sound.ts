// Where the sound of a running meeting is remembered (PANT-4250, s42-sound): one recording for one meeting, named in the
// meeting's own row (migration 0085) while it runs and in its call afterwards.
import type { SoundNote } from '../recording/meeting-sound.js';
import type { Store } from '../store/sqlite.js';

export function meetingSoundNote(store: Pick<Store, 'get' | 'run' | 'transaction'>, meetingId: string): SoundNote {
  return {
    async read() {
      const row = await store.get<{ sound_id: string | null; sound_began_at: string | null }>(
        'select sound_id, sound_began_at from meeting_runs where meeting_id = ?',
        [meetingId],
      );
      if (row === undefined || row.sound_id === null || row.sound_began_at === null) return undefined;
      return { id: row.sound_id, beganAtMs: Date.parse(row.sound_began_at) };
    },
    async began({ id, beganAtMs }) {
      await store.run('update meeting_runs set sound_id = ?, sound_began_at = ? where meeting_id = ?', [
        id,
        new Date(beganAtMs).toISOString(),
        meetingId,
      ]);
    },
    gone: (id) =>
      store.transaction(async (tx) => {
        await tx.run('update meeting_runs set sound_id = null, sound_began_at = null where sound_id = ?', [id]);
        // The part before a dropped connection is a call already.
        await tx.run(
          `update calls set audio_recording_id = null, audio_lead_ms = null, audio_end_ms = null
             where meeting_id = ? and audio_recording_id = ?`,
          [meetingId, id],
        );
      }),
  };
}

const WORDS_MAX = 160;

/** What the operator is told when somebody in a meeting asked for nothing more to be kept. */
export function stoppedMessage(words: string, sound: boolean): string {
  const plain = words
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ')
    .replaceAll('"', "'")
    .trim();
  const said = plain.length > WORDS_MAX ? `${plain.slice(0, WORDS_MAX)}…` : plain;
  const asked =
    said === '' ? 'Somebody in a meeting asked to stop recording.' : `Somebody in a meeting said: "${said}"`;
  return `${asked} Nothing more is written down in it. ${
    sound ? 'The sound so far is deleted; the' : 'The'
  } transcript up to there stays.`;
}
