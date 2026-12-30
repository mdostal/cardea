// Is the operator there (PANT-4525)? The one module that answers it, from signs only: a button, a name on a tile,
// their own word when they sent it, the invitation, or that the meeting came from their calendar. Never from anything
// that is said in the meeting. Seen or expected, the assistant only listens, as they speak for themselves.
//
// The sit-in assistant, the research in calls and putting people through keep reading the older, narrower sign
// (`operatorAttends`: `meetings.operator_address` stands on the invitation).
import { BOOKING_GOOGLE_ID } from '../adapters/booking/google/settings.js';
import { CALENDAR_GOOGLE_ID } from '../adapters/calendar/google/settings.js';
import { googleAccountOf } from '../calendar/google-account.js';
import { normaliseCalendarAddress } from '../calendar/select.js';
import type { CalendarEvent } from '../contracts/calendar.js';
import { type MeetingSettings, meetingsOf, type SettingsDocument } from '../settings/schema.js';
import type { Store } from '../store/sqlite.js';
import { bookedRoom } from './admission.js';
import { plain } from './behaviour/text.js';
import { organisedByAccount } from './people.js';

/** `unknown`: there is no sign either way. */
export const OPERATOR_THERE = ['seen', 'expected', 'away', 'unknown'] as const;
export type OperatorThere = (typeof OPERATOR_THERE)[number];

/** What the invitation says about them; `declined`: they said that they do not come. */
export type InvitationSign = 'expected' | 'declined';

export interface OperatorSigns {
  /** They pressed "I am here", or their name stood on one tile. It stays so to the end of the meeting. */
  seen: boolean;
  /** Their answer to "Will you be there yourself?". */
  answer?: 'yes' | 'no';
  invitation?: InvitationSign;
  /** The meeting came from one of their own calendars. */
  fromCalendar: boolean;
}

/** What was seen comes first, then their own word, then what a calendar says. */
export function operatorThere({ seen, answer, invitation, fromCalendar }: OperatorSigns): OperatorThere {
  if (seen) return 'seen';
  if (answer !== undefined) return answer === 'yes' ? 'expected' : 'away';
  if (invitation === 'declined') return 'away';
  return invitation === 'expected' || fromCalendar ? 'expected' : 'unknown';
}

/** Whether it only listens because of them: a call of its own it runs until they are seen in it. */
export const listensForOperator = (there: OperatorThere, own: boolean): boolean =>
  there === 'seen' || (there === 'expected' && !own);

/**
 * The addresses an invitation may name the operator by: `meetings.operator_address` and those of the calendar accounts
 * they connected (`accounts`: the install's own connection). Never the receptionist's own invite address, nor the
 * account it books in.
 */
export function operatorAddresses(document: SettingsDocument, accounts: readonly (string | null)[] = []): string[] {
  const { operator_address, invite_address, notes_calendars } = meetingsOf(document);
  const { calendar, booking } = document.adapters;
  const chosen = calendar?.id === CALENDAR_GOOGLE_ID ? calendar.settings?.calendar : undefined;
  const books = booking?.id === BOOKING_GOOGLE_ID ? booking.settings?.account : undefined;
  const connected = [chosen, ...notes_calendars, ...accounts].map(googleAccountOf);
  const never = [invite_address, books].flatMap((one) =>
    typeof one === 'string' ? [normaliseCalendarAddress(one)] : [],
  );
  const given = [operator_address, ...connected.filter((one) => one === undefined || !never.includes(one))];
  return [...new Set(given.flatMap((one) => (one === undefined ? [] : [normaliseCalendarAddress(one)])))];
}

/** What an invitation says about the operator. `theirs`: it was read from one of their own calendars. */
export function invitationSign(
  event: Pick<CalendarEvent, 'attendees' | 'organiser' | 'answer'>,
  addresses: readonly string[],
  theirs = false,
): InvitationSign | undefined {
  const isThem = ({ address }: { address: string }) => addresses.includes(normaliseCalendarAddress(address));
  if (theirs && event.answer === 'declined') return 'declined';
  if (event.attendees.some((one) => one.declined === true && isThem(one))) return 'declined';
  const named = event.attendees.some(isThem) || (event.organiser !== undefined && isThem(event.organiser));
  return named ? 'expected' : undefined;
}

/** Exactly one tile has one of their names: two may be anybody. A name that is only close is no sign. */
export function operatorOnTile(tiles: readonly string[], names: readonly string[]): boolean {
  const theirs = new Set(names.map(plain).filter((name) => name !== ''));
  return tiles.filter((tile) => theirs.has(plain(tile))).length === 1;
}

/** Whether a tile could be them all the same: it shares a word with one of their names. */
export function maybeOperator(tiles: readonly string[], names: readonly string[]): boolean {
  const words = new Set(names.flatMap((name) => plain(name).split(' ')).filter((word) => word.length > 1));
  return tiles.some((tile) =>
    plain(tile)
      .split(' ')
      .some((word) => words.has(word)),
  );
}

interface Row {
  organiser: string | null;
  operator_attends: number;
  operator_sign: InvitationSign | null;
  operator_answer: 'yes' | 'no' | null;
  operator_seen_at: string | null;
  calendar: string | null;
  link: string | null;
}

/**
 * What is stored of one meeting: whether the operator is there, and whether it is a call of the receptionist's own.
 * `saidAway`: they said that they do not come, or declined, whatever name was seen there since.
 */
export async function readOperatorThere(
  db: Pick<Store, 'get'>,
  settings: Pick<MeetingSettings, 'invite_address' | 'operator_address'>,
  meetingId: string,
): Promise<{ there: OperatorThere; own: boolean; saidAway: boolean }> {
  const row = await db.get<Row>(
    `select m.organiser, m.operator_attends, m.operator_sign, m.operator_answer, m.operator_seen_at,
            coalesce(n.calendar, case when s.withdrawn = 0 then s.calendar end) as calendar, t.link
       from meetings m
       left join meeting_notes_for n on n.meeting_id = m.id
       left join meeting_sent_for s on s.meeting_id = m.id
       left join meeting_targets t on t.meeting_id = m.id
      where m.id = ?`,
    [meetingId],
  );
  if (row === undefined) return { there: 'unknown', own: false, saidAway: false };
  const own =
    organisedByAccount(row.organiser ?? undefined, settings) || (row.link !== null && (await bookedRoom(db, row.link)));
  // Stored before there was `operator_sign`: the older sign says the same of `meetings.operator_address`.
  const invitation = row.operator_sign ?? (Number(row.operator_attends) === 1 ? 'expected' : undefined);
  const signs = {
    ...(row.operator_answer === null ? {} : { answer: row.operator_answer }),
    ...(invitation === undefined ? {} : { invitation }),
    fromCalendar: row.calendar !== null,
  };
  return {
    there: operatorThere({ ...signs, seen: row.operator_seen_at !== null }),
    own,
    saidAway: operatorThere({ ...signs, seen: false }) === 'away',
  };
}

/** Their answer to "Will you be there yourself?". */
export async function noteOperatorAnswer(db: Pick<Store, 'run'>, meetingId: string, answer: 'yes' | 'no') {
  await db.run('update meetings set operator_answer = ? where id = ?', [answer, meetingId]);
}

/** They were seen there; it stays, also over a restart. */
export async function noteOperatorSeen(db: Pick<Store, 'run'>, meetingId: string, at: string): Promise<void> {
  await db.run('update meetings set operator_seen_at = coalesce(operator_seen_at, ?) where id = ?', [at, meetingId]);
}
