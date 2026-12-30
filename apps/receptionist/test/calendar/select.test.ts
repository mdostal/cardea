// J3.19: invitation selection rule (`attendee` vs `every_event`) and zero leak of private events.
import { describe, expect, it } from 'vitest';
import { selectInvitations } from '../../src/calendar/select.js';
import type { CalendarEvent } from '../../src/contracts/calendar.js';

function makeEvent(uid: string, summary: string, attendees: string[]): CalendarEvent {
  return {
    uid,
    originalStart: '2026-12-15T10:00:00.000Z',
    start: '2026-12-15T10:00:00.000Z',
    end: '2026-12-15T10:30:00.000Z',
    status: 'confirmed',
    sequence: 0,
    organiser: { address: 'organiser@example.com' },
    attendees: attendees.map((address) => ({ address })),
    text: { summary, description: '', location: '' },
  };
}

describe('calendar invitation selection (J3.19)', () => {
  it('only invitations are kept', () => {
    const markers = [
      'PRIVATE-MARKER-ALPHA-101',
      'PRIVATE-MARKER-BETA-202',
      'PRIVATE-MARKER-GAMMA-303',
      'PRIVATE-MARKER-DELTA-404',
      'PRIVATE-MARKER-EPSILON-505',
    ];
    const events: CalendarEvent[] = [
      makeEvent('invite-1@example.com', 'Client discovery call', ['desk@example.com', 'guest@example.com']),
      ...markers.map((marker, i) =>
        makeEvent(`private-${i}@example.com`, `Private appointment ${marker}`, ['other@example.com']),
      ),
    ];

    const kept = selectInvitations(events, {
      select: 'attendee',
      inviteAddress: 'DESK@example.com',
    });
    expect(kept).toHaveLength(1);
    expect(kept[0]?.uid).toBe('invite-1@example.com');
    const serialized = JSON.stringify(kept);
    for (const marker of markers) {
      expect(serialized).not.toContain(marker);
    }
  });

  it('every_event takes what its account made or accepted or a trusted organiser made, never what a stranger put there', () => {
    const event = (uid: string, more: Partial<CalendarEvent> = {}): CalendarEvent => ({
      ...makeEvent(uid, uid, ['me@example.com']),
      ...more,
    });
    const { organiser: _nobody, ...own } = makeEvent('own entry of a feed', '', []);
    const events = [
      event('made', { answer: 'organised' }),
      event('accepted', { answer: 'accepted' }),
      event('unanswered', { answer: 'unanswered' }),
      event('maybe', { answer: 'tentative' }),
      event('declined', { answer: 'declined', organiser: { address: 'friend@example.com' } }),
      event('not known'),
      event('trusted', { answer: 'unanswered', organiser: { address: 'Friend@example.com' } }),
      { ...makeEvent('named', '', ['desk@example.com']), answer: 'unanswered' as const },
      own,
    ];
    const kept = selectInvitations(events, {
      select: 'every_event',
      inviteAddress: 'desk@example.com',
      trusted: ['friend@example.com'],
    });
    expect(kept.map(({ uid }) => uid)).toEqual(['made', 'accepted', 'trusted', 'named', 'own entry of a feed']);
  });
});
