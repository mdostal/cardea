// The operator's own notes in the call screen's Notes panel (s24-own-notes, proposed D125): typed in the box under
// the list, Enter adds, each marked "You", and the operator pins, edits and deletes their own.
//
// - `screen.show` gives the notes kept before this window opened; the stream's operator-only `screen.note` events
//   bring every change since, from this screen or another, so a note added on one screen shows on every open one.
// - Changes are applied in the order they arrive, the stream's and this screen's own answers alike: both say what
//   a note is after a change, so the last one heard is the latest.
// - A note's text is the operator's, still shown through `UntrustedText` only.
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { OperationError } from '../api/client';
import type { StreamEvent } from '../api/events';
import { type ScreenShow, type UntrustedText as Text, type Untrusted, untrustedAt } from '../api/operations';
import { useServices } from '../app/services';
import { EmptyState } from '../components/EmptyState';
import { UntrustedText } from '../components/UntrustedText';

export interface OwnNote {
  id: string;
  text: Text;
  pinned: boolean;
}

type Shown = { data: ScreenShow; untrusted: Untrusted };

const blankText: Text = { text: '', source: 'operator', truncated: false };

/** The notes `screen.show` answered with, in its order. */
export function shownOwnNotes(shown: Shown | null): OwnNote[] {
  return (shown?.data.own_notes ?? []).map((note, index) => ({
    id: note.id,
    text: (shown && untrustedAt(shown.untrusted, `own_notes[${index}].text`)) ?? blankText,
    pinned: note.pinned,
  }));
}

/** One change applied: a note added, edited or pinned is upserted in place; a deleted one goes. */
export function applyOwnNote(notes: readonly OwnNote[], change: OwnNote | { id: string; deleted: true }): OwnNote[] {
  if ('deleted' in change) return notes.filter((note) => note.id !== change.id);
  const at = notes.findIndex((note) => note.id === change.id);
  if (at === -1) return [...notes, change];
  return notes.map((note, index) => (index === at ? change : note));
}

/** What a `screen.note` event says, or undefined for any other event or one of another meeting. */
export function ownNoteEvent(
  event: StreamEvent,
  meetingId: string,
): OwnNote | { id: string; deleted: true } | undefined {
  if (event.type !== 'screen.note' || event.meetingId !== meetingId) return undefined;
  const id = event.data.noteId;
  if (typeof id !== 'string') return undefined;
  if (event.data.change === 'deleted') return { id, deleted: true };
  return { id, text: untrustedAt(event.untrusted, 'text') ?? blankText, pinned: event.data.pinned === true };
}

/** Pinned notes first, each group in the order the notes were added. */
export const ordered = (notes: readonly OwnNote[]) => [
  ...notes.filter((note) => note.pinned),
  ...notes.filter((note) => !note.pinned),
];

/** The meeting's own notes: `screen.show`'s, then every change in the order it arrived. */
export function useOwnNotes(shown: Shown | null, events: readonly StreamEvent[], meetingId: string) {
  const [notes, setNotes] = useState<OwnNote[]>([]);
  const heard = useRef(0);
  useEffect(() => {
    // A new answer starts over; the events it already counts are applied again, which changes nothing.
    heard.current = 0;
    setNotes(shownOwnNotes(shown));
  }, [shown]);
  useEffect(() => {
    const fresh = events.filter((event) => event.seq > heard.current);
    if (fresh.length === 0) return;
    heard.current = Math.max(...fresh.map((event) => event.seq));
    setNotes((was) =>
      fresh.reduce((list, event) => {
        const change = ownNoteEvent(event, meetingId);
        return change === undefined ? list : applyOwnNote(list, change);
      }, was),
    );
  }, [events, meetingId]);
  return [notes, (change: Parameters<typeof applyOwnNote>[1]) => setNotes((was) => applyOwnNote(was, change))] as const;
}

type Answer = { kind: string; data?: unknown; untrusted?: Untrusted };

function noteOf(answer: Answer): OwnNote | undefined {
  if (answer.kind !== 'done' || answer.untrusted === undefined) return undefined;
  const data = answer.data as { note?: { id: string; pinned: boolean } } | undefined;
  if (!data?.note) return undefined;
  return {
    id: data.note.id,
    text: untrustedAt(answer.untrusted, 'note.text') ?? blankText,
    pinned: data.note.pinned,
  };
}

export function OwnNotes({
  slug,
  meetingId,
  notes,
  apply,
  stopped = null,
  limit = null,
  children = null,
}: {
  slug: string;
  meetingId: string;
  notes: readonly OwnNote[];
  apply: (change: Parameters<typeof applyOwnNote>[1]) => void;
  /** Why Cardea's quick points are stopped (s24-listening-gate); own notes work whatever it says. */
  stopped?: string | null;
  /** Why Cardea's notes and answers stopped at the screen's spend limit (s24-points); own notes still work. */
  limit?: string | null;
  /** Cardea's quick points (s24-points), shown under the operator's own notes; null when there are none. */
  children?: ReactNode;
}) {
  const { client } = useServices();
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function run(call: () => Promise<Answer>, after?: (answer: Answer) => void) {
    setBusy(true);
    setProblem(null);
    try {
      const answer = await call();
      if (answer.kind !== 'done') return false;
      after?.(answer);
      return true;
    } catch (error) {
      setProblem(error instanceof OperationError && error.message ? error.message : 'The note could not be saved.');
      return false;
    } finally {
      setBusy(false);
    }
  }
  const upsert = (answer: Answer) => {
    const note = noteOf(answer);
    if (note) apply(note);
  };

  async function add() {
    const text = draft.trim();
    if (text === '' || busy) return;
    if (await run(() => client.call('screen.note.add', { slug, id: meetingId, text }), upsert)) setDraft('');
  }
  async function save() {
    if (!editing || busy) return;
    const { id, text } = editing;
    if (text.trim() === '') return;
    if (await run(() => client.call('screen.note.edit', { slug, id: meetingId, note: id, text }), upsert))
      setEditing(null);
  }
  const pin = (note: OwnNote) =>
    run(() => client.call('screen.note.pin', { slug, id: meetingId, note: note.id, pinned: !note.pinned }), upsert);
  const remove = (note: OwnNote) =>
    run(
      () => client.call('screen.note.delete', { slug, id: meetingId, note: note.id }),
      () => apply({ id: note.id, deleted: true }),
    );

  const onAddKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void add();
  };
  const onEditKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      // Escape leaves the edit and does not blank the screen.
      event.preventDefault();
      setEditing(null);
    } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void save();
    }
  };

  return (
    <div className="own-notes">
      {notes.length === 0 && children === null ? (
        <EmptyState title="No quick notes yet">
          {stopped ? (
            <span data-stopped>{stopped}</span>
          ) : limit ? (
            <span data-spend-stopped>{limit}</span>
          ) : (
            'Points from Cardea and your own notes will show here.'
          )}
        </EmptyState>
      ) : (
        <>
          {stopped ? (
            <p className="small muted" data-stopped>
              {stopped}
            </p>
          ) : null}
          {limit ? (
            <p className="small muted" data-spend-stopped>
              {limit}
            </p>
          ) : null}
        </>
      )}
      {notes.length > 0 ? (
        <ul className="own-notes-list" aria-label="Your notes">
          {ordered(notes).map((note) => (
            <li key={note.id} data-own-note={note.id} data-pinned={note.pinned ? 'true' : 'false'}>
              {editing?.id === note.id ? (
                <input
                  className="input"
                  aria-label="Edit the note"
                  value={editing.text}
                  maxLength={2000}
                  onChange={(event) => setEditing({ id: note.id, text: event.target.value })}
                  onKeyDown={onEditKey}
                  // biome-ignore lint/a11y/noAutofocus: the operator just asked to edit this note.
                  autoFocus
                />
              ) : (
                <UntrustedText {...note.text} label="You" />
              )}{' '}
              <span className="own-notes-actions">
                <button type="button" className="btn btn-link" onClick={() => void pin(note)} disabled={busy}>
                  {note.pinned ? 'Unpin' : 'Pin'}
                </button>
                {editing?.id === note.id ? (
                  <button type="button" className="btn btn-link" onClick={() => void save()} disabled={busy}>
                    Save
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-link"
                    onClick={() => setEditing({ id: note.id, text: note.text.text })}
                    disabled={busy}
                  >
                    Edit
                  </button>
                )}
                <button type="button" className="btn btn-link" onClick={() => void remove(note)} disabled={busy}>
                  Delete
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {children}
      <input
        className="input own-notes-input"
        aria-label="Add a note"
        placeholder="Type a note, Enter adds it"
        value={draft}
        maxLength={2000}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onAddKey}
      />
      {problem ? (
        <p className="small" role="alert">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
