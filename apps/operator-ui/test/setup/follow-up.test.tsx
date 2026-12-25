import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { SetupFollowUp } from '../../src/setup/SetupFollowUp';
import { fakeServices, renderWithServices } from '../support/render';

it('shows three times and books only the clicked time with the invitation address', async () => {
  const times = [10, 11, 12].map((hour) => new Date(Date.UTC(2030, 0, 2, hour)).toISOString());
  const link = 'https://meet.google.com/abc-defg-hij';
  const setupFollowUp = vi
    .fn()
    .mockResolvedValueOnce({ available: true, times })
    .mockResolvedValueOnce({ available: true, booked: true, link });
  const user = userEvent.setup();
  renderWithServices(<SetupFollowUp slug="desk" />, fakeServices({ person: { setupFollowUp } }));
  const buttons = await screen.findAllByRole('button', { name: /Book / });
  expect(buttons).toHaveLength(3);
  await user.type(screen.getByRole('textbox'), 'owner@example.com');
  expect(setupFollowUp).toHaveBeenCalledTimes(1);
  if (!buttons[1]) throw new Error('Missing second time');
  await user.click(buttons[1]);
  expect(setupFollowUp).toHaveBeenLastCalledWith('desk', { start: times[1], email: 'owner@example.com' });
  expect((await screen.findByRole('link')).getAttribute('href')).toBe(link);
});
