// PANT-3505 (s18-private-notes, D110): "Where your private notes go" on the Settings screen. The live view always;
// the Slack direct message is none, waiting for its code, or verified. A signed-in person names the DM, approves
// sending the code, types it with Approve, and can clear it. A wrong code changes nothing and says so; a channel or a
// group is refused in plain words before anything is asked.
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { OperationError } from '../../src/api/client';
import type { NoteDestination } from '../../src/api/operations';
import { NotesDestination } from '../../src/meetings/NotesDestination';
import { fakeServices, renderWithServices } from '../support/render';
import { clientOver, needsConfirm, ok, pending } from '../support/wizard';

const SLUG = 'studio';
const CODE = 'CODE';
const CLEAR = 'Clear where private notes go for studio.';

function stand() {
  let destination: NoteDestination = { state: 'none' };
  const typed: (Record<string, string> | undefined)[] = [];
  const { client, seen } = clientOver({
    'meetings.companion.slack.status': () => ok(destination),
    'meetings.companion.slack.set': () => pending('approval-set-0001'),
    'meetings.companion.slack.verify': () => pending('approval-verify-0001'),
    'meetings.companion.slack.clear': (body) => {
      if (body.confirm !== CLEAR) return needsConfirm(CLEAR);
      destination = { state: 'none' };
      return ok({ cleared: true });
    },
  });
  const services = fakeServices({
    client,
    person: {
      look: async (id) =>
        id === 'approval-verify-0001'
          ? {
              summary: 'Verify the Slack direct message for private notes of studio.',
              details: [],
              terminal_only: false,
              keys: [
                {
                  name: CODE,
                  label: 'The six-digit code Cardea sent to the Slack direct message',
                  required: true,
                  about: 'Cardea sent it to the Slack direct message a moment ago.',
                  looks_like: '123456',
                },
              ],
            }
          : { summary: 'Send private notes of studio to a Slack direct message.', details: [], terminal_only: false },
      approve: async (id, keys) => {
        typed.push(keys);
        if (id === 'approval-set-0001') {
          destination = { state: 'pending', user: 'U0OPERATOR1', expires_at: '2026-12-25T10:10:00.000Z' };
        } else {
          if (keys?.[CODE] !== '424242') {
            throw new OperationError('invalid_input', 'That is not the code. Nothing changed.', 400);
          }
          destination = { state: 'verified', user: 'U0OPERATOR1', channel: 'D0OPERATOR1' };
        }
        return { data: {}, untrusted: {} };
      },
    },
  });
  const { container } = renderWithServices(<NotesDestination slug={SLUG} />, services);
  const slack = () => container.querySelector('[data-destination="slack"]') as HTMLElement;
  return { seen, typed, slack, container };
}

describe('PANT-3505 where private notes go', () => {
  it('sets, verifies and clears the Slack direct message; a wrong code changes nothing', async () => {
    const user = userEvent.setup();
    const { seen, typed, slack, container } = stand();
    expect(await screen.findByRole('heading', { name: 'Where your private notes go' })).toBeTruthy();
    expect(container.querySelector('[data-destination="live"]')?.textContent).toContain('always');
    await waitFor(() => expect(slack().dataset.state).toBe('none'));
    expect(slack().textContent).toContain('none');

    await user.type(screen.getByLabelText(/Your Slack user id/), 'U0OPERATOR1');
    await user.click(screen.getByRole('button', { name: 'Send me a code' }));
    expect(seen.find((r) => r.name === 'meetings.companion.slack.set')?.body).toMatchObject({
      slug: SLUG,
      destination: 'U0OPERATOR1',
    });
    await user.click(await screen.findByRole('button', { name: 'Approve: send the code' }));

    // Sending the code asks to verify straight away; the code goes with Approve.
    expect(await screen.findByText('Cardea sent a code to that Slack direct message. Type it below.')).toBeTruthy();
    const box = (await screen.findByLabelText(/six-digit code/)) as HTMLInputElement;
    expect(slack().dataset.state).toBe('pending');
    expect(slack().textContent).toContain('a code is waiting for U0OPERATOR1');

    await user.type(box, '111111');
    await user.click(screen.getByRole('button', { name: 'Approve: verify the code' }));
    expect(await screen.findByText('That is not the code. Nothing changed.')).toBeTruthy();
    expect(slack().dataset.state).toBe('pending');
    expect(box.value).toBe('');

    await user.type(box, '424242');
    await user.click(screen.getByRole('button', { name: 'Approve: verify the code' }));
    expect(await screen.findByText('Verified. Private notes go to that Slack direct message too.')).toBeTruthy();
    await waitFor(() => expect(slack().dataset.state).toBe('verified'));
    expect(slack().textContent).toContain('verified: U0OPERATOR1');
    expect(typed).toEqual([{}, { [CODE]: '111111' }, { [CODE]: '424242' }]);
    // The code goes only with the approval, never to the operations API.
    expect(JSON.stringify(seen)).not.toContain('424242');

    await user.click(screen.getByRole('button', { name: 'Clear the Slack direct message' }));
    expect(await screen.findByText(CLEAR)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('Cleared. Private notes wait in the live view only.')).toBeTruthy();
    await waitFor(() => expect(slack().dataset.state).toBe('none'));
  });

  it.each([
    ['C0GENERAL01', 'Notes go to a direct message with one person, never to a channel. Nothing changed.'],
    ['G0PRIVATE01', 'Notes go to a direct message with one person, never to a group. Nothing changed.'],
    ['#general', 'That is not a Slack user or direct message id. It starts with U, W or D. Nothing changed.'],
  ])('refuses %s in plain words and asks nothing', async (destination, words) => {
    const user = userEvent.setup();
    const { seen, slack } = stand();
    await waitFor(() => expect(slack().dataset.state).toBe('none'));
    await user.type(screen.getByLabelText(/Your Slack user id/), destination);
    await user.click(screen.getByRole('button', { name: 'Send me a code' }));
    expect(await screen.findByText(words)).toBeTruthy();
    expect(seen.map((r) => r.name)).not.toContain('meetings.companion.slack.set');
  });
});
