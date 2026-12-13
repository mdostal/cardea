// J3.06: a meeting is one claimed contact per receptionist.
import { describe, expect, it } from 'vitest';
import { meetingContact, meetingKey } from '../../src/meetings/contact.js';
import { EXAMPLE_DIAL_DIGITS, EXAMPLE_DIAL_E164, EXAMPLE_TARGET_LINK } from '../support/scripted-joiner.js';

describe('meeting contact (J3.06)', () => {
  it('a meeting is one claimed contact per receptionist', () => {
    const one = meetingContact('salt-front-desk', { eventUid: 'evt-0001@example.com' });
    expect(one.assurance).toBe('claimed');
    // The same uid gives the same id; another uid another id.
    expect(meetingContact('salt-front-desk', { eventUid: 'evt-0001@example.com' })).toEqual(one);
    expect(meetingContact('salt-front-desk', { eventUid: 'evt-0002@example.com' }).contactId).not.toBe(one.contactId);
    // Two receptionists never share an id for the same meeting.
    expect(meetingContact('salt-back-office', { eventUid: 'evt-0001@example.com' }).contactId).not.toBe(one.contactId);
    // A manual link or dial-in is keyed on itself; the id never contains the link or the digits.
    const link = meetingContact('salt-front-desk', { manual: { link: EXAMPLE_TARGET_LINK } });
    expect(meetingContact('salt-front-desk', { manual: { link: `${EXAMPLE_TARGET_LINK}#top` } })).toEqual(link);
    const dial = meetingContact('salt-front-desk', {
      manual: { e164: EXAMPLE_DIAL_E164, digits: EXAMPLE_DIAL_DIGITS },
    });
    for (const c of [one, link, dial]) {
      expect(c.contactId).not.toContain('MARKER');
      expect(c.contactId).not.toContain('4815162342');
    }
    expect(new Set([one.contactId, link.contactId, dial.contactId]).size).toBe(3);
    expect(meetingKey({ eventUid: 'a' })).not.toBe(meetingKey({ manual: { link: 'a' } }));
  });
});
