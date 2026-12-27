// The assistant one meeting's invitation names (PANT-3337, D108), in the receptionist's own file. The operator
// sets it; nothing in the invitation's text (title, organiser, description) is read for it, since that text is
// written by whoever sent the invitation. It is checked against the role's allowed list when stored
// (`checkAllowed`) and again when the meeting is joined.
//
// A role with several assistants (PANT-3387) picks one when the meeting is booked, by the same rules as a call:
// an assistant the operator named wins, the person who booked meets the assistant they met before, anyone else
// gets one by weight. The pick is stored here, so the invitation, the name in the room and the call record all
// read the same one.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { HomePath } from '../home/resolve.js';
import type { Store } from '../store/sqlite.js';
import { INSTANCE_DB } from '../store/system-store.js';
import { assistantForCall } from './store.js';

/** How a meeting's assistant was set: named by the operator, or picked from the role's mix at booking. */
export type MeetingAssistantFrom = 'requested' | 'mix' | 'returning';

export interface MeetingAssistant {
  assistant: string;
  from: MeetingAssistantFrom;
}

/** The assistant this meeting names and how it was set, or undefined when the role's default answers. */
export async function readMeetingPick(store: Store, meetingId: string): Promise<MeetingAssistant | undefined> {
  const row = await store.get<{ assistant: string; assistant_from: MeetingAssistantFrom }>(
    'select assistant, assistant_from from meeting_assistants where meeting_id = ?',
    [meetingId],
  );
  return row === undefined ? undefined : { assistant: row.assistant, from: row.assistant_from };
}

/** The assistant this meeting names, or undefined when the role's default answers. */
export async function readMeetingAssistant(store: Store, meetingId: string): Promise<string | undefined> {
  return (await readMeetingPick(store, meetingId))?.assistant;
}

/** Names `assistant` for one stored meeting, or the role's default again when null. False: no such meeting. */
export async function writeMeetingAssistant(
  store: Store,
  meetingId: string,
  assistant: string | null,
  now = new Date().toISOString(),
): Promise<boolean> {
  const meeting = await store.get<{ id: string }>('select id from meetings where id = ?', [meetingId]);
  if (meeting === undefined) return false;
  if (assistant === null) {
    await store.run('delete from meeting_assistants where meeting_id = ?', [meetingId]);
    return true;
  }
  await store.run(
    `insert into meeting_assistants (meeting_id, assistant, set_at, assistant_from) values (?, ?, ?, 'requested')
     on conflict (meeting_id) do update set assistant = excluded.assistant, set_at = excluded.set_at,
       assistant_from = 'requested'`,
    [meetingId, assistant, now],
  );
  return true;
}

export interface MeetingPickOptions {
  /** The salted contact id of the person who booked it, when Cardea booked it for them. */
  contactId?: string;
  random?: () => number;
  now?: number;
}

/**
 * Picks the assistant of one meeting of a mixed role and stores it (PANT-3387). A meeting that already names
 * one keeps it, whoever set it. A role without a mix stores nothing: its default answers, as before. Returns
 * the meeting's assistant afterwards, if any.
 */
export async function pickMeetingAssistant(
  home: HomePath,
  role: string,
  store: Store,
  meetingId: string,
  opts: MeetingPickOptions = {},
): Promise<MeetingAssistant | undefined> {
  const stored = await readMeetingPick(store, meetingId);
  if (stored !== undefined) return stored;
  // An install with no registry yet has no pairings; do not create one just to ask.
  if (!existsSync(join(home, INSTANCE_DB))) return undefined;
  const now = opts.now ?? Date.now();
  const paired = await assistantForCall(home, role, undefined, {
    picks: store,
    open: false,
    now,
    ...(opts.contactId === undefined ? {} : { contactId: opts.contactId }),
    ...(opts.random === undefined ? {} : { random: opts.random }),
  });
  if (paired === undefined || (paired.from !== 'mix' && paired.from !== 'returning')) return undefined;
  const picked = { assistant: paired.assistant.slug, from: paired.from };
  // Written only where no row is yet: an operator who named one in the meantime wins.
  await store.run(
    `insert into meeting_assistants (meeting_id, assistant, set_at, assistant_from)
     select ?, ?, ?, ? where exists (select 1 from meetings where id = ?)
     on conflict (meeting_id) do nothing`,
    [meetingId, picked.assistant, new Date(now).toISOString(), picked.from, meetingId],
  );
  return readMeetingPick(store, meetingId);
}
