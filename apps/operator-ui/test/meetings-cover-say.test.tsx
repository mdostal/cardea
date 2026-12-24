// Telling a meeting ahead of time how its cover goes, on its card (s19-ask-first).
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { CoverMode } from '../src/api/operations';
import { MeetingCover } from '../src/meetings/MeetingCover';
import { createFakeClient, type Handlers } from './support/fake-client';
import { done } from './support/records';
import { fakeServices } from './support/render';
import { renderScreen } from './support/screens';

function card(mode: CoverMode) {
  const said: unknown[] = [];
  const { client } = createFakeClient({
    'meetings.cover.status': () =>
      done({ cover: { id: 'm-1', mode, mode_from: 'role', after_minutes: 5, after_minutes_from: 'role' } }),
    'meetings.cover.say': (input: { say: 'late' | 'wait' }) => {
      said.push(input);
      return done({ id: 'm-1', say: input.say, running: false });
    },
  } as Handlers);
  renderScreen(<MeetingCover slug="studio" id="m-1" />, { services: fakeServices({ client }) });
  return said;
}

describe('cover for me, said ahead of time', () => {
  it('tells the meeting to start without the operator, or to wait', async () => {
    const said = card('cover');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /running late/ }));
    expect(await screen.findByText('It starts without asking you once somebody is there.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Wait for me' }));
    expect(await screen.findByText('It waits for you and takes notes only.')).toBeTruthy();
    expect(said).toEqual([
      { slug: 'studio', id: 'm-1', say: 'late' },
      { slug: 'studio', id: 'm-1', say: 'wait' },
    ]);
  });

  it('offers neither where the meeting only takes notes', async () => {
    card('notes');
    await screen.findByLabelText('When you are late');
    expect(screen.queryByRole('button')).toBeNull();
  });
});
