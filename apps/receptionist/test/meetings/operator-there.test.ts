// PANT-4525: is the operator there? Signs only: a button, a name on one tile, their own word, the invitation, or that
// the meeting came from their calendar. Invented names and example domains.
import { describe, expect, it } from 'vitest';
import {
  invitationSign,
  listensForOperator,
  maybeOperator,
  operatorAddresses,
  operatorOnTile,
  operatorThere,
} from '../../src/meetings/operator-there.js';
import { defaultSettings } from '../../src/settings/presets.js';

const OPERATOR = 'avery@example.com';
/** The id of a calendar that is nobody's address. */
const SHARED = 'shared-1';
const none = { seen: false, fromCalendar: false };

describe('which sign counts', () => {
  it.each([
    ['no sign', none, 'unknown'],
    ['from their calendar', { ...none, fromCalendar: true }, 'expected'],
    ['named on the invitation', { ...none, invitation: 'expected' }, 'expected'],
    ['declined, and on their calendar', { ...none, fromCalendar: true, invitation: 'declined' }, 'away'],
    ['they said no, and are on the invitation', { ...none, invitation: 'expected', answer: 'no' }, 'away'],
    ['they said yes, and declined', { ...none, invitation: 'declined', answer: 'yes' }, 'expected'],
    ['they said no, and are there all the same', { ...none, answer: 'no', seen: true }, 'seen'],
  ] as const)('%s', (_name, signs, there) => {
    expect(operatorThere(signs)).toBe(there);
  });

  it('a call of its own it runs until they are seen in it', () => {
    expect(listensForOperator('expected', true)).toBe(false);
    expect(listensForOperator('seen', true)).toBe(true);
    expect(listensForOperator('expected', false)).toBe(true);
    for (const there of ['away', 'unknown'] as const) expect(listensForOperator(there, false)).toBe(false);
  });
});

describe('what an invitation says of them', () => {
  const event = (...attendees: { address: string; declined?: true }[]) => ({ attendees });
  it('names them, in any case of letters, as a guest or as the organiser', () => {
    expect(invitationSign(event({ address: 'Avery@Example.com' }), [OPERATOR])).toBe('expected');
    expect(invitationSign({ attendees: [], organiser: { address: OPERATOR } }, [OPERATOR])).toBe('expected');
    expect(invitationSign(event({ address: 'riley@example.com' }), [OPERATOR])).toBeUndefined();
  });
  it('declined is no sign that they come', () => {
    expect(invitationSign(event({ address: OPERATOR, declined: true }), [OPERATOR])).toBe('declined');
    expect(invitationSign(event({ address: 'riley@example.com', declined: true }), [OPERATOR])).toBeUndefined();
    // What a calendar says of its owner is the operator's answer only on a calendar of the operator's.
    expect(invitationSign({ ...event(), answer: 'declined' }, [OPERATOR], true)).toBe('declined');
    expect(invitationSign({ ...event(), answer: 'declined' }, [OPERATOR])).toBeUndefined();
  });
});

describe('which addresses are theirs', () => {
  const settings = (meetings: Record<string, unknown>, adapters: Record<string, unknown> = {}) =>
    ({ ...defaultSettings('full'), meetings, adapters }) as Parameters<typeof operatorAddresses>[0];
  it('their own one, and those of the accounts they connected', () => {
    const document = settings(
      { operator_address: OPERATOR, notes_calendars: ['notes@example.com', `${SHARED}@group.calendar.google.com`] },
      { calendar: { id: 'calendar.google', settings: { calendar: 'work@example.com' } } },
    );
    expect(operatorAddresses(document, ['account@example.com', null])).toEqual([
      OPERATOR,
      'work@example.com',
      'notes@example.com',
      'account@example.com',
    ]);
  });
  it('never the address the receptionist is invited by, nor the account it books in', () => {
    const document = settings(
      { invite_address: 'desk@example.com', notes_calendars: ['desk@example.com'] },
      { booking: { id: 'booking.google', settings: { account: 'books@example.com' } } },
    );
    expect(operatorAddresses(document, ['books@example.com'])).toEqual([]);
  });
});

describe('a name on a tile', () => {
  it('exactly one tile has it; two may be anybody', () => {
    expect(operatorOnTile(['Riley Example', 'avery example'], ['Avery Example'])).toBe(true);
    expect(operatorOnTile(['Avery Example', 'Avery Example'], ['Avery Example'])).toBe(false);
    expect(operatorOnTile(['Avery E.'], ['Avery Example'])).toBe(false);
    expect(operatorOnTile([''], [''])).toBe(false);
  });
  it('one that could be them is not nobody', () => {
    expect(maybeOperator(['Avery E.'], ['Avery Example'])).toBe(true);
    expect(maybeOperator(['Riley Sample'], ['Avery Example'])).toBe(false);
  });
});
