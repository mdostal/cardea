// The operator's own notes on the call screen (s24-own-notes, proposed D125): typed during a meeting, kept with
// the meeting in `screen_notes`, so the call record shows them after the call next to the notes by topic.
//
// - A note is the operator's own words. It is never handed to a model, a guest channel or the meeting chat; the
//   only way out of this file is the operator's own screen and the operator's API, under `read_sensitive`.
// - Notes work whatever the listening gate says: after "stop recording", at the spend limit, with Cardea not in
//   the call. Nothing here reads the gate.
// - Limits are code: a note is 1 to `SCREEN_NOTE_MAX_CHARS` characters after trimming, and a meeting holds at
//   most `SCREEN_NOTES_PER_MEETING`.
// - Retention and erasing a person remove them (data-handling/retention.ts, data-handling/person.ts); deleting
//   the meeting deletes them.
import { randomBytes } from 'node:crypto';
import { untrustedText } from '../events/types.js';
import type { Store } from '../store/sqlite.js';

/** The longest note, in characters; the stream's cap for one piece of text is the same. */
export const SCREEN_NOTE_MAX_CHARS = 2000;
/** The most notes one meeting holds; the operator deletes one to add another. */
export const SCREEN_NOTES_PER_MEETING = 200;

export interface StoredScreenNote {
  id: string;
  meetingId: string;
  text: string;
  pinned: boolean;
  createdAt: string;
  /** When the text was last changed; null when it never was. */
  editedAt: string | null;
}

/** A refusal the operator reads: fixed text, never the note's. */
export class ScreenNoteRefusal extends Error {
  override name = 'ScreenNoteRefusal';
}

interface Row {
  id: string;
  meeting_id: string;
  text: string;
  pinned: number;
  created_at: string;
  edited_at: string | null;
}

const toNote = (row: Row): StoredScreenNote => ({
  id: row.id,
  meetingId: row.meeting_id,
  text: row.text,
  pinned: row.pinned === 1,
  createdAt: row.created_at,
  editedAt: row.edited_at,
});

/**
 * The note as it is kept: control and bidirectional characters gone as on the stream, trimmed, within the limit,
 * so what is stored is what every screen is sent.
 */
export function noteText(text: string): string {
  const marked = untrustedText(text.replace(/\t/g, ' ').trim(), 'operator');
  const clean = marked.text.trim();
  if (clean === '') throw new ScreenNoteRefusal('A note needs some text.');
  if (marked.truncated) throw new ScreenNoteRefusal(`A note is at most ${SCREEN_NOTE_MAX_CHARS} characters.`);
  return clean;
}

const COLUMNS = 'id, meeting_id, text, pinned, created_at, edited_at';

export interface ScreenNoteStore {
  /** The meeting's notes, the oldest first. */
  list(meetingId: string): Promise<StoredScreenNote[]>;
  add(meetingId: string, text: string): Promise<StoredScreenNote>;
  edit(meetingId: string, noteId: string, text: string): Promise<StoredScreenNote>;
  pin(meetingId: string, noteId: string, pinned: boolean): Promise<StoredScreenNote>;
  remove(meetingId: string, noteId: string): Promise<void>;
}

export function createScreenNoteStore(store: Store, now: () => Date = () => new Date()): ScreenNoteStore {
  const one = async (meetingId: string, noteId: string): Promise<StoredScreenNote> => {
    const row = await store.get<Row>(`select ${COLUMNS} from screen_notes where id = ? and meeting_id = ?`, [
      noteId,
      meetingId,
    ]);
    if (row === undefined) throw new ScreenNoteRefusal('There is no such note in this meeting.');
    return toNote(row);
  };
  return {
    async list(meetingId) {
      const rows = await store.all<Row>(
        `select ${COLUMNS} from screen_notes where meeting_id = ? order by created_at, rowid`,
        [meetingId],
      );
      return rows.map(toNote);
    },
    async add(meetingId, text) {
      const kept = noteText(text);
      return store.transaction(async (tx) => {
        const meeting = await tx.get('select 1 from meetings where id = ?', [meetingId]);
        if (meeting === undefined) throw new ScreenNoteRefusal('There is no such meeting.');
        const count = await tx.get<{ n: number }>('select count(*) as n from screen_notes where meeting_id = ?', [
          meetingId,
        ]);
        if (Number(count?.n ?? 0) >= SCREEN_NOTES_PER_MEETING)
          throw new ScreenNoteRefusal(
            `A meeting holds at most ${SCREEN_NOTES_PER_MEETING} notes; delete one to add another.`,
          );
        const note: StoredScreenNote = {
          id: `note_${randomBytes(9).toString('base64url')}`,
          meetingId,
          text: kept,
          pinned: false,
          createdAt: now().toISOString(),
          editedAt: null,
        };
        await tx.run('insert into screen_notes (id, meeting_id, text, pinned, created_at) values (?, ?, ?, 0, ?)', [
          note.id,
          meetingId,
          kept,
          note.createdAt,
        ]);
        return note;
      });
    },
    async edit(meetingId, noteId, text) {
      const kept = noteText(text);
      const found = await one(meetingId, noteId);
      const editedAt = now().toISOString();
      await store.run('update screen_notes set text = ?, edited_at = ? where id = ?', [kept, editedAt, noteId]);
      return { ...found, text: kept, editedAt };
    },
    async pin(meetingId, noteId, pinned) {
      const found = await one(meetingId, noteId);
      await store.run('update screen_notes set pinned = ? where id = ?', [pinned ? 1 : 0, noteId]);
      return { ...found, pinned };
    },
    async remove(meetingId, noteId) {
      await one(meetingId, noteId);
      await store.run('delete from screen_notes where id = ?', [noteId]);
    },
  };
}
