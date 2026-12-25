// The internal assistant's private notes on the live panel (s18-private-notes): each note of the latest
// meeting with notes, its kind, the sources it names, and where it went. The live view always has the note;
// the Slack DM gets it only when one is verified (`meetings.companion.slack.*`), and when Slack fails or there
// is none the note waits here, marked so. Numbers and enums from `companion.note` and `companion.state`
// events only; the note and the quoted source lines are outside text, shown through `UntrustedText`.
import type { StreamEvent } from '../api/events';
import { UntrustedText } from '../components/UntrustedText';

const KINDS: Record<string, string> = {
  question: 'Question to ask',
  forgot: 'Not covered yet',
  fact: 'Fact check',
};

const SOURCES: Record<string, string> = {
  brief: 'brief',
  agenda: 'agenda',
  knowledge: 'knowledge',
  transcript: 'transcript',
};

const DELIVERY: Record<string, string> = {
  delivered: 'Sent to your Slack direct message.',
  not_delivered: 'Not delivered: it is here only.',
  waiting: 'Here only: no verified Slack direct message.',
};

const REASONS: Record<string, string> = {
  slack_failed: 'Slack did not take it.',
  not_dm: 'The Slack destination is no longer a direct message with you.',
  no_destination: 'Set one at the terminal: cardea meetings companion slack set.',
};

interface Note {
  id: string;
  kind: string;
  sources: { kind: string; ref: string }[];
  event: StreamEvent;
  delivery?: { state: string; reason?: string };
}

const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** The notes of the latest meeting that has any, in the order they came, with where each went. */
export function companionNotes(events: readonly StreamEvent[]): Note[] {
  const latest = events.findLast((e) => e.type === 'companion.note')?.meetingId;
  if (latest === undefined) return [];
  const notes = new Map<string, Note>();
  for (const event of events) {
    if (event.meetingId !== latest) continue;
    const id = text(event.data.noteId);
    if (id === undefined) continue;
    if (event.type === 'companion.note') {
      const sources = Array.isArray(event.data.sources) ? event.data.sources : [];
      notes.set(id, {
        id,
        kind: text(event.data.kind) ?? '',
        sources: sources.flatMap((s) => {
          const kind = text((s as Record<string, unknown>)?.kind);
          const ref = text((s as Record<string, unknown>)?.ref);
          return kind === undefined || ref === undefined ? [] : [{ kind, ref }];
        }),
        event,
        ...(notes.get(id)?.delivery === undefined ? {} : { delivery: notes.get(id)?.delivery }),
      });
    } else if (event.type === 'companion.state' && event.data.step === 'delivery') {
      const state = text(event.data.state);
      if (state === undefined) continue;
      const reason = text(event.data.reason);
      const delivery = reason === undefined ? { state } : { state, reason };
      const note = notes.get(id);
      if (note !== undefined) notes.set(id, { ...note, delivery });
    }
  }
  return [...notes.values()];
}

export function CompanionNotes({ events }: { events: readonly StreamEvent[] }) {
  const notes = companionNotes(events);
  if (notes.length === 0) return null;
  return (
    <section className="companion-notes" aria-labelledby="companion-notes-title">
      <h2 id="companion-notes-title">Private notes</h2>
      <ul>
        {notes.map((note) => {
          const said = note.event.untrusted.note;
          const quote = note.event.untrusted.quote;
          return (
            <li key={note.id} data-note={note.id} data-delivery={note.delivery?.state ?? 'pending'}>
              <p className="small">{KINDS[note.kind] ?? 'Note'}</p>
              {said ? (
                <UntrustedText text={said.text} source="companion_note" truncated={said.truncated} label="Note" />
              ) : null}
              {quote ? (
                <UntrustedText text={quote.text} source="companion_note" truncated={quote.truncated} label="Source" />
              ) : null}
              <p className="small muted">
                From {note.sources.map((s) => `${SOURCES[s.kind] ?? 'source'} ${s.ref}`).join(', ')}
              </p>
              <p className="small" role="status">
                {note.delivery === undefined ? 'Sending…' : (DELIVERY[note.delivery.state] ?? '')}
                {note.delivery?.reason === undefined ? null : ` ${REASONS[note.delivery.reason] ?? ''}`}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
