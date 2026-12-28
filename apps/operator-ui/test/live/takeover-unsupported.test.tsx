// UI.53: a control the call cannot take is off and says why; the others work.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderLiveCall, started } from '../support/takeover';

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });

describe('UI.53 unsupported controls', () => {
  it('unsupported controls explain themselves', async () => {
    const { server } = renderLiveCall({ events: [started(['forward_now', 'end', 'stop_recording'])] });
    expect(button('Take over').disabled).toBe(true);
    const why = document.getElementById(button('Take over').getAttribute('aria-describedby') ?? '');
    expect(why?.textContent).toBe('Take over: not available on this channel.');
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Type a line for Cardea to say' });
    expect(box.disabled).toBe(true);
    expect(document.getElementById(box.getAttribute('aria-describedby') ?? '')?.textContent).toContain(
      'Typing a line: not available on this channel.',
    );
    expect(button('Send').disabled).toBe(true);

    expect(button('Put through').disabled).toBe(false);
    expect(button('End').disabled).toBe(false);
    await userEvent.click(button('End'));
    const sheet = await screen.findByRole('alertdialog');
    await userEvent.click(within(sheet).getByRole('button', { name: 'End call' }));
    await waitFor(() => expect(server.ran.map((r) => r.name)).toEqual(['calls.live.end']));
  });

  it('the answer of a runtime that cannot speak is shown in fixed words', async () => {
    const { server } = renderLiveCall();
    server.refuse('calls.live.take', 'unsupported_by_runtime', 'whatever <b>the server</b> said');
    await userEvent.click(button('Take over'));
    const sheet = await screen.findByRole('alertdialog');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Take over' }));
    expect(
      await screen.findByText('Not available on this channel: its voice cannot speak a line of yours.'),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain('whatever');
  });
});
