// The "New meeting" form on the Meetings screen (PANT-2718). It calls `booking.create`, which holds
// the meeting for approval unless the receptionist's `booking.create_mode` is `book`.
import { type FormEvent, useState } from 'react';
import type { NewMeetingAttendee } from '../api/operations';
import { Button } from '../components/Button';

export interface NewMeetingInput {
  title: string;
  start: string;
  end?: string;
  attendees: NewMeetingAttendee[];
  note?: string;
  meeting_link?: boolean;
}

/** Reads one "Name <address>" line; a bare address uses the address as the name. */
export function parseAttendeeLine(line: string): NewMeetingAttendee | null {
  const text = line.trim();
  if (!text) return null;
  const angled = /^(.*)<([^<>\s]+@[^<>\s]+)>$/.exec(text);
  if (angled) {
    const email = (angled[2] ?? '').trim();
    return { name: (angled[1] ?? '').trim() || email, email };
  }
  if (/^[^\s@]+@[^\s@]+$/.test(text)) return { name: text, email: text };
  return null;
}

/** A `datetime-local` value (local time, no offset) as an ISO time with an offset. */
function isoOf(local: string): string | null {
  if (!local) return null;
  const at = new Date(local);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

export function NewMeetingForm({
  busy,
  onCreate,
  onClose,
}: {
  busy: boolean;
  onCreate: (meeting: NewMeetingInput) => void;
  onClose: () => void;
}) {
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name) ?? '').trim();
    const start = isoOf(field('start'));
    if (!start) return setError('Give a start time.');
    const end = isoOf(field('end'));
    if (end && end <= start) return setError('The end must be after the start.');
    const lines = field('attendees')
      .split('\n')
      .filter((line) => line.trim());
    const attendees: NewMeetingAttendee[] = [];
    for (const line of lines) {
      const attendee = parseAttendeeLine(line);
      if (!attendee) return setError(`Could not read the attendee "${line.trim()}". Write Name <address>.`);
      attendees.push(attendee);
    }
    if (attendees.length === 0) return setError('Add at least one attendee.');
    const link = field('meeting_link');
    setError(null);
    onCreate({
      title: field('title'),
      start,
      ...(end ? { end } : {}),
      attendees,
      ...(field('note') ? { note: field('note') } : {}),
      ...(link === 'yes' ? { meeting_link: true } : link === 'no' ? { meeting_link: false } : {}),
    });
  };

  return (
    <form className="stack new-meeting-form" aria-label="New meeting" onSubmit={submit}>
      <label>
        Title
        <input className="field" name="title" required maxLength={200} disabled={busy} />
      </label>
      <label>
        Starts
        <input className="field" name="start" type="datetime-local" required disabled={busy} />
      </label>
      <label>
        Ends (optional; the event type sets the length otherwise)
        <input className="field" name="end" type="datetime-local" disabled={busy} />
      </label>
      <label>
        Attendees, one per line as Name &lt;address&gt;; the first is the main attendee
        <textarea
          className="field"
          name="attendees"
          required
          rows={3}
          placeholder="Alex Example <alex@example.com>"
          disabled={busy}
        />
      </label>
      <label>
        Note for the invitation (optional)
        <textarea className="field" name="note" maxLength={500} rows={2} disabled={busy} />
      </label>
      <label>
        Video meeting link
        <select className="field" name="meeting_link" defaultValue="default" disabled={busy}>
          <option value="default">Receptionist default</option>
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </select>
      </label>
      <p className="small muted">
        The meeting is held here for approval unless this receptionist books straight away. Invitations go to every
        attendee once it is booked.
      </p>
      {error ? (
        <p role="alert" className="small">
          {error}
        </p>
      ) : null}
      <div className="meeting-actions">
        <Button type="submit" variant="primary" aria-disabled={busy}>
          Create meeting
        </Button>
        <Button type="button" variant="secondary" onClick={onClose}>
          Close
        </Button>
      </div>
    </form>
  );
}
