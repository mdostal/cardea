// UI.50: "Take over" is confirmed with the operation's exact text, and the panel follows the event:
// nothing changes until `takeover.state` arrives.
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { lineTexts, push } from '../support/live';
import { fakeServices, renderApp } from '../support/render';
import { CALL, ended, renderLiveCall, started, takeover } from '../support/takeover';
import { mockViewport } from '../support/viewport';

describe('UI.50 take over', () => {
  it('take over is confirmed and follows the event', async () => {
    const user = userEvent.setup();
    const { server, services, ref } = renderLiveCall();
    expect(screen.getByText('Cardea is answering')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Release' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Take over' }));
    const sheet = await screen.findByRole('alertdialog', { name: 'Take over this call?' });
    const text = `Take live call ${CALL} of front-desk? The receptionist stops answering until you release it.`;
    expect(within(sheet).getByText(text)).toBeTruthy();
    expect(server.ran).toEqual([]);

    await user.click(within(sheet).getByRole('button', { name: 'Take over' }));
    await waitFor(() => expect(server.ran).toEqual([{ name: 'calls.live.take', input: { ...ref, confirm: text } }]));
    // The operation answered, and the panel still says what the stream says.
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByText('You have the conversation')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Release' })).toBeNull();

    push(services, [takeover('take', 'operator')]);
    expect(screen.getByText('You have the conversation')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Release' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Take over' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Type a line for Cardea to say' }));
  });

  it('release needs no confirmation, follows the event and moves the focus to what replaced it', async () => {
    const user = userEvent.setup();
    const { server, services, ref } = renderLiveCall();
    push(services, [takeover('take', 'operator')]);
    await user.click(screen.getByRole('button', { name: 'Release' }));
    expect(server.ran).toEqual([{ name: 'calls.live.release', input: ref }]);
    expect(screen.getByText('You have the conversation')).toBeTruthy();

    push(services, [takeover('release', 'model')]);
    expect(screen.getByText('Cardea is answering')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Take over' }));
  });

  it('a takeover that ran out goes back to Cardea and says why', () => {
    const { services } = renderLiveCall();
    push(services, [takeover('take', 'operator'), takeover('release', 'model', 'system')]);
    expect(screen.getByText('Cardea is answering')).toBeTruthy();
    expect(lineTexts().at(-1)).toBe('handed back to Cardea after two minutes without a line');
  });

  it('turning the device keeps the typed line', async () => {
    const user = userEvent.setup();
    const services = fakeServices();
    const { container } = renderApp({ services, width: 400 });
    await waitFor(() => expect(services.stream.open()).toBe(2));
    push(services, [started()]);
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Type a line for Cardea to say' });
    await user.type(box, 'Good mor');
    act(() => mockViewport(1200));
    expect(container.querySelector('[data-layout="two-pane"]')).toBeTruthy();
    expect(screen.getByRole('textbox')).toBe(box);
    expect(box.value).toBe('Good mor');
  });

  it('a call that ends under an open confirmation closes it and runs nothing', async () => {
    const user = userEvent.setup();
    const { server, services } = renderLiveCall();
    await user.click(screen.getByRole('button', { name: 'Take over' }));
    await screen.findByRole('alertdialog');
    push(services, [ended()]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Take over' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Call outcome' })).toBeTruthy();
    expect(server.ran).toEqual([]);
  });
});
