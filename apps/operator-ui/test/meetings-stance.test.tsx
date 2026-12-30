// How it is in a meeting, chosen on its card, for a calendar and for the receptionist (PANT-4301): words, not codes,
// only listening goes straight through, and what lets it speak more waits for a yes on the page.
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { StanceView } from '../src/api/operations';
import { MeetingStance, type StanceOf } from '../src/meetings/MeetingStance';
import { createFakeClient, type Handlers } from './support/fake-client';
import { done } from './support/records';
import { fakeServices } from './support/render';
import { renderScreen } from './support/screens';

const USUAL: StanceView = {
  stance: 'auto',
  stance_from: 'receptionist',
  answer_to_name: true,
  answer_to_name_from: 'receptionist',
};
const PENDING = {
  kind: 'pending_approval',
  approval: { id: 'appr-1', operation: 'meetings.stance', summary: '', state: 'pending', expires_at: '' },
  untrusted: {},
};

function choice(of: StanceOf, start: StanceView = USUAL) {
  let now = start;
  const asked: [string, unknown][] = [];
  const { client } = createFakeClient({
    'meetings.stance.status': () => done({ meeting: now }),
    'meetings.stance': (input: { stance?: StanceView['stance']; answer_to_name?: string }) => {
      asked.push(['meetings.stance', input]);
      if (input.stance === 'host') return PENDING;
      if (input.stance !== undefined) now = { ...now, stance: input.stance, stance_from: 'meeting' };
      if (input.answer_to_name !== undefined) now = { ...now, answer_to_name: input.answer_to_name === 'on' };
      return done({ meeting: now, changed: true });
    },
    'settings.set': (input: unknown) => {
      asked.push(['settings.set', input]);
      return PENDING;
    },
  } as unknown as Handlers);
  renderScreen(<MeetingStance slug="studio" of={of} label="In this meeting" />, {
    services: fakeServices({ client }),
  });
  return asked;
}

describe('how it is in a meeting', () => {
  it('says what is usual, and listens only at once when that is chosen', async () => {
    const asked = choice({ id: 'm-1' });
    const user = userEvent.setup();
    const pick = await screen.findByRole('combobox', { name: 'In this meeting' });
    expect([...pick.querySelectorAll('option')].map((one) => one.textContent)).toEqual([
      'As usual: decide for me',
      'Listen only',
      'Take part',
      'Run the meeting',
      'Decide for me',
    ]);
    expect(screen.getByText(/Decide for me, as in all its meetings\./)).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();

    await user.selectOptions(pick, 'Listen only');
    const byName = await screen.findByRole('checkbox', { name: 'Answers when spoken to by name' });
    expect(screen.getByText(/It speaks only when somebody calls it by name\./)).toBeTruthy();
    await user.click(byName);
    expect(await screen.findByText(/After its first line it says nothing at all\./)).toBeTruthy();
    expect(asked).toEqual([
      ['meetings.stance', { slug: 'studio', id: 'm-1', stance: 'notes' }],
      ['meetings.stance', { slug: 'studio', id: 'm-1', answer_to_name: 'off' }],
    ]);
  });

  it('running the meeting waits for a yes, and nothing changed until then', async () => {
    choice({ calendar: 'work@example.com' });
    const pick = (await screen.findByRole('combobox', { name: 'In this meeting' })) as HTMLSelectElement;
    await userEvent.setup().selectOptions(pick, 'Run the meeting');
    expect(await screen.findByText(/waits for your yes/)).toBeTruthy();
    await waitFor(() => expect(pick.value).toBe('unset'));
  });

  it('the receptionist’s own choice is its setting', async () => {
    const asked = choice(null);
    const pick = await screen.findByRole('combobox', { name: 'In this meeting' });
    expect(pick.querySelectorAll('option')).toHaveLength(4);
    await userEvent.setup().selectOptions(pick, 'Take part');
    await waitFor(() =>
      expect(asked).toEqual([['settings.set', { slug: 'studio', key: 'meetings.stance', value: 'meeting' }]]),
    );
  });
});
