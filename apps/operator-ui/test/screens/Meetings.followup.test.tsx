// PANT-2767: a meeting's follow-up packet under its details. People come best fit first, each with what
// they offer or need and where they said it, and one suggested line. Names, quotes and lines are outside
// text, shown marked and inert; the lines are drafts for the outreach product (D55), so the packet has no
// way to send one, and approving a person stays with the contact review (D99).

import { within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { FOLLOW_UP_DRAFT_LABEL } from '../../src/meetings/MeetingFollowUp';
import { actions, HOSTILE, meeting, meetingsServer } from '../support/meetings';
import { card, pressed, renderMeetings } from '../support/meetings-screen';

function expectInert(root: HTMLElement) {
  expect(root.querySelector('img, script, a')).toBeNull();
  for (const shown of root.querySelectorAll('.untrusted')) expect(shown.querySelector('.tag')).not.toBeNull();
}

describe('the follow-up packet of a meeting (PANT-2767)', () => {
  it('lists people best fit first, as marked text, with nothing to send', async () => {
    const server = meetingsServer([meeting('m-1', -60, { state: 'ended', reason: 'outcome' })]);
    server.followups['m-1'] = [
      {
        name: 'Avery Example',
        fit: 2,
        segments: ['Design leads looking for help'],
        offer: { text: 'she leads design', source: 'transcript' },
        draft: 'Thanks for the introduction.',
      },
      {
        name: HOSTILE.organiser,
        state: 'approved',
        fit: 0,
        offer: { text: HOSTILE.title, source: 'chat' },
      },
    ];
    await renderMeetings(server);
    await userEvent.click(pressed('m-1', 'Details'));
    const packet = await within(card('m-1')).findByRole('region', { name: 'Follow-up packet' });

    const people = [...packet.querySelectorAll('.meeting-followup-list > li')];
    expect(people.map((li) => li.getAttribute('data-rank'))).toEqual(['1', '2']);
    expect(people[0]?.textContent).toContain('Avery Example');
    expect(people[0]?.textContent).toContain('Segment 1: ');
    expect(people[0]?.textContent).toContain('Design leads looking for help');
    expect(people[0]?.textContent).toContain('Offers (on the call): ');
    expect(people[0]?.textContent).toContain('Thanks for the introduction.');
    expect(people[0]?.querySelector('.untrusted[data-source="summary"] .tag')?.textContent).toBe(FOLLOW_UP_DRAFT_LABEL);
    expect(people[1]?.textContent).toContain('Offers (in the chat): ');
    expect(people[1]?.textContent).toContain('Fits none of your segments.');
    expect(people[1]?.textContent).toContain('No suggested line.');
    expect(people[1]?.textContent).toContain('approved');

    // The hostile name and quote are text, never markup or a link.
    expect(packet.textContent).toContain(HOSTILE.title);
    expectInert(packet);
    // Nothing in the packet sends, approves or changes anything.
    expect(within(packet).queryAllByRole('button')).toEqual([]);
    expect(actions(server)).toEqual([]);
  });

  it('shows nothing when the meeting has no packet', async () => {
    const server = meetingsServer([meeting('m-1', -60, { state: 'ended', reason: 'outcome' })]);
    await renderMeetings(server);
    await userEvent.click(pressed('m-1', 'Details'));
    await within(card('m-1')).findByText('No chat is stored for this meeting.');
    expect(server.ran.some(({ name }) => name === 'meetings.followup.show')).toBe(true);
    expect(within(card('m-1')).queryByRole('region', { name: 'Follow-up packet' })).toBeNull();
  });
});
