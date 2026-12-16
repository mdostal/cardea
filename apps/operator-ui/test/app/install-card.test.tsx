// S12.01 on the dashboard: until Cardea runs as an installed app, the live panel carries a card with
// the install steps for the device it is on (phone or computer), the browser's install offer as a
// button on a secure page, and a link to the full install page. "Not now" puts it away for good in
// this browser. It is on the dashboard only.
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { INSTALL_CARD_KEY } from '../../src/app/InstallCard';
import { captureInstallPrompt, STEPS } from '../../src/screens/InstallHint';
import { restoreNotifications, stubNotifications } from '../support/notifications';
import { renderApp } from '../support/render';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36';

captureInstallPrompt();

afterEach(() => {
  restoreNotifications();
  window.localStorage.removeItem(INSTALL_CARD_KEY);
  vi.restoreAllMocks();
});

function card() {
  return screen.queryByRole('region', { name: /^(Install Cardea on this computer|Put Cardea on this phone)$/ });
}

function asDevice(userAgent: string) {
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(userAgent);
}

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

describe('S12.01 install guidance on the dashboard', () => {
  it('computer: the steps, the install button, the full page', async () => {
    stubNotifications('default', true);
    const user = userEvent.setup();
    const event = offerInstall();
    const { location } = renderApp({ path: '/live', width: 1200 });

    const region = card() as HTMLElement;
    expect(region).toBeTruthy();
    expect(within(region).getByRole('heading', { level: 2 }).textContent).toBe('Install Cardea on this computer');
    expect(region.textContent).toContain(STEPS.desktop);
    expect(region.textContent).toContain('No app store is involved.');
    // How to get it onto a phone as well.
    expect(region.textContent).toContain('On a phone, open Cardea at the https address you set up for this install');
    // The live panel is still the screen.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Live');

    await user.click(within(region).getByRole('button', { name: 'Install Cardea' }));
    expect(event.prompt).toHaveBeenCalledTimes(1);

    await user.click(within(region).getByRole('link', { name: 'All the steps' }));
    expect(location.history.at(-1)).toBe('/install');
    expect(card()).toBeNull();
  });

  it('phone: the steps for that phone', () => {
    stubNotifications('default', true);
    asDevice(IPHONE);
    const iphone = renderApp({ path: '/live' });
    let region = card() as HTMLElement;
    expect(within(region).getByRole('heading', { level: 2 }).textContent).toBe('Put Cardea on this phone');
    expect(region.dataset.device).toBe('iphone');
    expect(region.textContent).toContain(STEPS.iphone);
    expect(region.textContent).not.toContain(STEPS.android);
    // No browser offer (Safari makes none): no button, the steps only.
    expect(within(region).queryByRole('button', { name: 'Install Cardea' })).toBeNull();

    iphone.unmount();
    vi.restoreAllMocks();
    asDevice(ANDROID);
    renderApp({ path: '/live' });
    region = card() as HTMLElement;
    expect(region.dataset.device).toBe('android');
    expect(region.textContent).toContain(STEPS.android);
  });

  it('plain http says what installing needs and offers no button', () => {
    stubNotifications('default', false);
    offerInstall();
    asDevice(ANDROID);
    renderApp({ path: '/live' });
    const region = card() as HTMLElement;
    expect(region.textContent).toContain('Installing on a phone needs an https address of your own');
    expect(region.textContent).toContain('Everything else works as it is.');
    expect(within(region).queryByRole('button', { name: 'Install Cardea' })).toBeNull();
  });

  it('not now puts it away; installed, or on another screen, it is not there', async () => {
    stubNotifications('default', true);
    const user = userEvent.setup();
    const first = renderApp({ path: '/live' });
    await user.click(within(card() as HTMLElement).getByRole('button', { name: 'Not now' }));
    expect(card()).toBeNull();
    expect(window.localStorage.getItem(INSTALL_CARD_KEY)).toBe('hidden');
    first.unmount();
    renderApp({ path: '/live' }).unmount();
    expect(card()).toBeNull();
    window.localStorage.removeItem(INSTALL_CARD_KEY);

    // Running as the installed app.
    const media = window.matchMedia;
    window.matchMedia = ((query: string) =>
      query === '(display-mode: standalone)' ? ({ matches: true } as MediaQueryList) : media(query)) as typeof media;
    try {
      renderApp({ path: '/live' }).unmount();
      expect(card()).toBeNull();
    } finally {
      window.matchMedia = media;
    }

    // Only on the dashboard.
    renderApp({ path: '/calls' });
    expect(card()).toBeNull();
  });
});
