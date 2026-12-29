// UI.90: the permission prompt never opens by itself, and the banner and tab title work whatever the
// browser allows: not asked yet, denied, plain http, or no Notification API at all.
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { ALERT_TITLE_PREFIX } from '../../src/notify/CallAlerts';
import {
  callStarted,
  INJECTION,
  restoreNotifications,
  type Support,
  stubNotifications,
} from '../support/notifications';
import { fakeServices, renderApp } from '../support/render';

const CASES: { name: string; support: Support; secure: boolean }[] = [
  { name: 'not asked yet', support: 'default', secure: true },
  { name: 'denied', support: 'denied', secure: true },
  { name: 'plain http', support: 'default', secure: false },
  { name: 'no notification support', support: 'unsupported', secure: true },
];

afterEach(() => {
  restoreNotifications();
  document.title = 'Cardea';
});

describe('UI.90 in-page alert', () => {
  it('never asks on load', async () => {
    for (const { name, support, secure } of CASES) {
      const fake = stubNotifications(support, secure);
      for (const path of ['/live', '/settings', '/install']) {
        const services = fakeServices();
        const app = renderApp({ services, path });
        // The call alert's stream, plus the live panel's own on /live.
        await waitFor(() => expect(services.stream.open()).toBe(path === '/live' ? 2 : 1));
        expect(fake.requestPermission, `${name} at ${path}`).not.toHaveBeenCalled();
        app.unmount();
      }
      restoreNotifications();
    }

    // The prompt opens from the button, and only then.
    const fake = stubNotifications('default');
    const user = userEvent.setup();
    renderApp({ path: '/install' });
    expect(fake.requestPermission).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Turn on call notifications' }));
    expect(fake.requestPermission).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Call notifications are on.')).toBeTruthy();
    // Twelve full app renders, one of them the live panel each time: slow on a busy machine.
  });

  it('in-page alert always works', async () => {
    for (const { name, support, secure } of CASES) {
      const fake = stubNotifications(support, secure);
      document.title = 'Cardea';
      const services = fakeServices();
      const app = renderApp({ services, path: '/settings' });
      await waitFor(() => expect(services.stream.open()).toBe(1));
      expect(screen.queryByRole('alert'), name).toBeNull();

      act(() => services.stream.push(callStarted()));
      const banner = screen.getByRole('alert');
      expect(banner.textContent, name).toContain('A call has started on front-desk.');
      expect(banner.textContent).not.toContain(INJECTION);
      const link = within(banner).getByRole('link', { name: 'Open the live panel' });
      expect(link.getAttribute('href')).toBe('/live/s-0142?of=front-desk');
      expect(document.title, name).toBe(`${ALERT_TITLE_PREFIX}Settings · front-desk · Cardea`);
      expect(fake.shown, name).toHaveLength(0);

      // The call ends: the banner goes and the title comes back.
      act(() => services.stream.push({ ...callStarted(), type: 'session.ended', seq: 54 }));
      expect(screen.queryByRole('alert'), name).toBeNull();
      expect(document.title, name).toBe('Settings · front-desk · Cardea');
      app.unmount();
      restoreNotifications();
    }
  });

  it('dismiss hides the banner until the next call', async () => {
    const user = userEvent.setup();
    const services = fakeServices();
    renderApp({ services, path: '/settings' });
    await waitFor(() => expect(services.stream.open()).toBe(1));
    act(() => services.stream.push(callStarted()));
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.title).toBe('Settings · front-desk · Cardea');
    act(() => services.stream.push(callStarted('s-0143')));
    expect(screen.getByRole('alert').textContent).toContain('A call has started');
  });
});
