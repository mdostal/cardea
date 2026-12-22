// UI.91: over plain http the install page says what is needed (an https address) and offers no
// install button; on a secure page the browser's install offer becomes the button.
import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { captureInstallPrompt } from '../../src/screens/InstallHint';
import { restoreNotifications, stubNotifications } from '../support/notifications';
import { renderApp } from '../support/render';

afterEach(() => restoreNotifications());

function offerInstall() {
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt: vi.fn(async () => {}),
    userChoice: Promise.resolve({ outcome: 'accepted' as const }),
  });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

captureInstallPrompt();

describe('UI.91 install hint', () => {
  it('plain http is explained, not broken', async () => {
    stubNotifications('default', false);
    offerInstall();
    renderApp({ path: '/install' });

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Install and alerts');
    const text = document.body.textContent ?? '';
    expect(text).toContain('Adding the Cardea app and call notifications need an https address.');
    expect(text).toContain('On a phone, put an https address of your own in front of the operator listener.');
    expect(text).toContain('Over plain http this page works as it is');
    expect(screen.queryByRole('button', { name: /install/i })).toBeNull();
    // The notification switch says why instead of offering a prompt that would fail.
    expect(screen.queryByRole('button', { name: 'Turn on call notifications' })).toBeNull();
    expect(text).toContain('Notifications need an https address.');
    // The rest of the app is still there.
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy();
  });

  it('a secure page turns the browser offer into the install button', async () => {
    stubNotifications('default', true);
    const user = userEvent.setup();
    const event = offerInstall();
    expect(event.defaultPrevented).toBe(true);
    renderApp({ path: '/install' });
    await user.click(screen.getByRole('button', { name: 'Add the Cardea app' }));
    expect(event.prompt).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Add the Cardea app' })).toBeNull();
    expect(screen.getByText(/Safari's Share button/)).toBeTruthy();
  });
});
