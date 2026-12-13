// The contact of a meeting (j3-meeting-join-contract, D10, D30): one meeting is one contact per
// receptionist, keyed on the invitation's event uid, or for a join by hand on the normalised link or
// number. The id is derived with the receptionist's salt, so two receptionists never share it, and it
// is never a joiner's session id. Its assurance is `claimed`: an invitation proves nothing about who
// is in the room.
import type { ContactRef } from '@cardea/conversation';
import { deriveContactId } from '../contracts/contact.js';

/** What a meeting run was started from. */
export type MeetingSource =
  | { eventUid: string }
  /** A join by hand: the meeting link, or the dial-in number and digits. */
  | { manual: { link: string } | { e164: string; digits: string } };

/** The text the contact id is derived from. Never logged. */
export function meetingKey(source: MeetingSource): string {
  if ('eventUid' in source) return `uid:${source.eventUid.trim()}`;
  const manual = source.manual;
  if ('link' in manual) return `link:${normaliseLink(manual.link)}`;
  return `dial:${manual.e164.replace(/[^+0-9]/g, '')};${manual.digits.replace(/[^0-9*#]/g, '')}`;
}

/** Lower-cases scheme and host, drops the fragment and a trailing slash; the path and query stay. */
function normaliseLink(link: string): string {
  try {
    const url = new URL(link.trim());
    url.hash = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    return link.trim();
  }
}

/** The meeting's contact for one receptionist (`salt`), assurance `claimed`. */
export function meetingContact(salt: string, source: MeetingSource): ContactRef {
  return { contactId: deriveContactId(salt, 'meeting', meetingKey(source)), assurance: 'claimed' };
}
