// PANT-4251 (s42-notes-to-me): "Where your meeting notes go" on the Settings screen. The page offers the connections
// that exist, a choice is approved by the signed-in person, and turning it off goes straight through.
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { NotesToDestination } from '../../src/api/operations';
import { NotesTo } from '../../src/meetings/NotesTo';
import { fakeServices, renderWithServices } from '../support/render';
import { clientOver, ok, pending } from '../support/wizard';

const MAIL: NotesToDestination = { kind: 'email', receptionist: 'studio', connection: 'channel.gmail' };
const SLACK: NotesToDestination = { kind: 'channel', receptionist: 'studio', connection: 'channel.slack:ops' };

function stand(choices: NotesToDestination[], notSent = 0) {
  let destination: NotesToDestination | null = null;
  let asked: NotesToDestination | null = null;
  const { client, seen } = clientOver({
    'meetings.notes_to.show': () =>
      ok({ on: destination !== null, destination, since: null, choices, not_sent: notSent }),
    'meetings.notes_to.set': (body) => {
      const input = (body.input ?? body) as { to: string; receptionist: string; connection: string };
      if (input.to === 'off') {
        destination = null;
        return ok({ on: false, destination: null });
      }
      asked = { kind: input.to as 'email', receptionist: input.receptionist, connection: input.connection };
      return pending('approval-notes-0001');
    },
  });
  const services = fakeServices({
    client,
    person: {
      look: async () => ({ summary: 'Send the full notes of every meeting.', details: [], terminal_only: false }),
      approve: async () => {
        destination = asked;
        return { data: {}, untrusted: {} };
      },
    },
  });
  const { container } = renderWithServices(<NotesTo />, services);
  return { seen, value: () => container.querySelector('[data-value]')?.textContent };
}

describe('PANT-4251 where meeting notes go', () => {
  it('offers the connections there are, asks for approval, and can be turned off', async () => {
    const user = userEvent.setup();
    const { value } = stand([MAIL, SLACK]);
    const select = await screen.findByLabelText('Send the full notes to');
    expect(value()).toBe('Only a notice with a link.');
    await user.selectOptions(select, 'studio channel.slack:ops');
    await user.click(screen.getByRole('button', { name: 'Send them there' }));
    await user.click(await screen.findByRole('button', { name: /^Approve/ }));
    await waitFor(() => expect(value()).toContain('Slack'));
    expect(screen.getByText('Saved. The notes of the next meeting go there.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Stop sending them' }));
    await waitFor(() => expect(value()).toBe('Only a notice with a link.'));
  });

  it('says what to connect when there is nothing to choose, and tells of notes that were not sent', async () => {
    stand([], 2);
    expect(await screen.findByText(/^Connect Gmail/)).toBeTruthy();
    expect(screen.getByText(/The notes of 2 meetings could not be sent/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
