// UI.52: putting the call through and ending it are confirmed in a sheet; cancelling runs nothing.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { push } from '../support/live';
import { CALL, forwardResult, renderLiveCall, started, takeover, takeoverServer } from '../support/takeover';

const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));

describe('UI.52 put through and end', () => {
  it('put through and end need a confirmation', async () => {
    const { server, ref } = renderLiveCall();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Put through' })).toBeTruthy());

    for (const [button, title, name, input, text, go] of [
      [
        'Put through',
        'Put this call through to Front desk?',
        'calls.live.forward',
        { ...ref, target_id: 'front' },
        `Put live call ${CALL} of front-desk through now to the configured target front?`,
        'Put through',
      ],
      ['End', 'End this call?', 'calls.live.end', ref, `End live call ${CALL} of front-desk now?`, 'End call'],
    ] as const) {
      await press(button);
      let sheet = await screen.findByRole('alertdialog', { name: title });
      expect(within(sheet).getByText(text)).toBeTruthy();
      expect(sheet.textContent).not.toMatch(/\d{5}|\+\d/);
      expect(within(sheet).getAllByRole('button')).toHaveLength(2);
      await userEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(server.ran.filter((r) => r.name === name)).toEqual([]);
      // A choice, not a failure: nothing is reported.
      expect(screen.queryByText(/Nothing was done|did not work/)).toBeNull();

      // Escape is a no as well.
      await press(button);
      sheet = await screen.findByRole('alertdialog', { name: title });
      fireEvent(sheet, new Event('cancel', { cancelable: true }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(server.ran.filter((r) => r.name === name)).toEqual([]);

      await press(button);
      sheet = await screen.findByRole('alertdialog', { name: title });
      await userEvent.click(within(sheet).getByRole('button', { name: go }));
      await waitFor(() =>
        expect(server.ran.filter((r) => r.name === name)).toEqual([{ name, input: { ...input, confirm: text } }]),
      );
    }
  });

  it('the end button is in the danger style and the sheet opens on Cancel', async () => {
    renderLiveCall();
    await press('End');
    const sheet = await screen.findByRole('alertdialog', { name: 'End this call?' });
    expect(sheet.textContent).toContain('This cannot be undone.');
    expect(within(sheet).getByRole('button', { name: 'End call' }).className).toContain('btn-danger');
    expect(document.activeElement).toBe(within(sheet).getByRole('button', { name: 'Cancel' }));
  });

  it('a target label that could be a number is not shown', async () => {
    const server = takeoverServer();
    server.forwardTarget = { id: 'front', label: '+1 415 555 0100' };
    renderLiveCall({ server });
    await press('Put through');
    const sheet = await screen.findByRole('alertdialog');
    expect(sheet.textContent).toContain('Put this call through to the forward target?');
    expect(document.body.textContent).not.toContain('555');
  });

  it('with more than one phone the person picks which one rings', async () => {
    const server = takeoverServer();
    server.forwardTargets = [
      { id: 'front', label: 'Front desk' },
      { id: 'back', label: 'Back office' },
    ];
    renderLiveCall({ server });
    await userEvent.selectOptions(await screen.findByLabelText('Put through to'), 'Back office');
    await press('Put through');
    const sheet = await screen.findByRole('alertdialog', { name: 'Put this call through to Back office?' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Put through' }));
    await waitFor(() => expect(server.ran.at(-1)?.input).toMatchObject({ target_id: 'back' }));
  });

  it('with no target, or after a failed put-through, the control says so', async () => {
    const server = takeoverServer();
    server.forwardTarget = null;
    const { unmount } = renderLiveCall({ server });
    await waitFor(() =>
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Put through' }).disabled).toBe(true),
    );
    expect(screen.getByText('Put through: no forward target is set up.')).toBeTruthy();
    unmount();

    renderLiveCall({ events: [started(['say', 'take', 'release', 'end', 'stop_recording'], 'message_only')] });
    expect(screen.getByText('Put through: nobody took this call before, so it is not put through again.')).toBeTruthy();
  });

  it('once the call is leaving, the controls give way to what is happening', () => {
    const { services } = renderLiveCall();
    push(services, [takeover('forward_now', 'model')]);
    expect(screen.getByText('Putting the call through')).toBeTruthy();
    for (const name of ['Take over', 'Put through', 'End', 'Send'])
      expect(screen.queryByRole('button', { name })).toBeNull();
    push(services, [forwardResult('no')]);
    expect(screen.getByText('Nobody took the call')).toBeTruthy();
    expect(screen.queryByText('Putting the call through')).toBeNull();
    push(services, [forwardResult('yes')]);
    expect(screen.getByText('Somebody took the call. It is no longer with Cardea.')).toBeTruthy();
  });
});
