// UI.54: the conversation is held by somebody else's session.
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { push } from '../support/live';
import { OTHER, renderLiveCall, spoken, takeover } from '../support/takeover';

describe('UI.54 a second device', () => {
  it('a second device sees the takeover', async () => {
    const { server, services } = renderLiveCall();
    push(services, [takeover('take', 'operator', OTHER)]);
    expect(screen.getByText('Another device has the conversation')).toBeTruthy();
    expect(screen.queryByText('You have the conversation')).toBeNull();
    // The other session is not named, and this page does not grab the focus.
    expect(document.body.textContent).not.toContain(OTHER);
    expect(document.activeElement).toBe(document.body);

    server.refuse('calls.live.take', 'already_taken');
    await userEvent.click(screen.getByRole('button', { name: 'Take over' }));
    const sheet = await screen.findByRole('alertdialog');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Take over' }));
    expect(await screen.findByText('Another device already has this conversation. Nothing was changed.')).toBeTruthy();
    expect(screen.getByText('Another device has the conversation')).toBeTruthy();

    // A line typed here does not make it this device's conversation.
    push(services, [spoken('Hello.'), takeover('say', 'operator')]);
    expect(screen.getByText('Another device has the conversation')).toBeTruthy();
    // Given back there, it is free here.
    push(services, [takeover('release', 'model', OTHER)]);
    expect(screen.getByText('Cardea is answering')).toBeTruthy();
    expect(screen.queryByText(/Nothing was changed/)).toBeNull();
  });
});
