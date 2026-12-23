// Who an invitation expects in the meeting besides the receptionist (j3-meeting-screening, meetings plan
// 4.9): how many, and whether the operator is one of them. Addresses go in, a count and a flag come out;
// no guest's address is stored, logged or shown to a model.
import { normaliseCalendarAddress } from '../calendar/select.js';
import type { CalendarEvent } from '../contracts/calendar.js';
import type { MeetingSettings } from '../settings/schema.js';

export interface ExpectedPeople {
  /** The people the invitation names, the organiser among them, without the receptionist. */
  otherAttendees: number;
  /** One of them is `meetings.operator_address`. */
  operatorAttends: boolean;
}

/** The address without its plus tag: the account it belongs to. */
const accountOf = (address: string): string => normaliseCalendarAddress(address).replace(/\+[^@]*(?=@)/, '');

/**
 * Whether the receptionist's own account organises the meeting (PANT-3281): the organiser is its invite address, or
 * the account that address is a plus tag of. Never when the organiser is the operator, who may share that account.
 */
export function organisedByAccount(
  organiser: string | undefined,
  settings: Pick<MeetingSettings, 'invite_address' | 'operator_address'>,
): boolean {
  if (organiser === undefined || settings.invite_address === undefined) return false;
  const by = normaliseCalendarAddress(organiser);
  return by !== settings.operator_address && accountOf(by) === accountOf(settings.invite_address);
}

export function expectedPeople(
  event: Pick<CalendarEvent, 'attendees' | 'organiser'>,
  settings: Pick<MeetingSettings, 'invite_address' | 'operator_address'>,
): ExpectedPeople {
  const people = new Set(event.attendees.map(({ address }) => normaliseCalendarAddress(address)));
  if (event.organiser !== undefined) people.add(normaliseCalendarAddress(event.organiser.address));
  if (settings.invite_address !== undefined) people.delete(settings.invite_address);
  return {
    otherAttendees: people.size,
    operatorAttends: settings.operator_address !== undefined && people.has(settings.operator_address),
  };
}
