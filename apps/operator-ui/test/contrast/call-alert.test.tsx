// PANT-2703 (S11.23): the Ariadne judge's contrast pass (axe color-contrast, WCAG 2 AA) found the Dismiss button of
// the call banner at 3.5:1 in light and 1.2:1 in dark: the secondary button's teal on the banner's amber. On every
// screen, while a call is in progress. The banner's text and its buttons now all read at 4.5:1 or more.
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { declared, ratio, resolve, type Scheme } from '../support/contrast';
import { callStarted, restoreNotifications, stubNotifications } from '../support/notifications';
import { fakeServices, renderApp } from '../support/render';

afterEach(() => {
  restoreNotifications();
  document.title = 'Cardea';
});

const AA_TEXT = 4.5;
const AA_NON_TEXT = 3;

describe('PANT-2703 contrast of the call banner', () => {
  it('draws Dismiss as a secondary button inside the banner, which is what the rule below covers', async () => {
    stubNotifications('denied');
    const services = fakeServices();
    renderApp({ services, path: '/settings' });
    await waitFor(() => expect(services.stream.open()).toBe(1));
    act(() => services.stream.push(callStarted()));
    const banner = screen.getByRole('alert');
    expect(banner.classList.contains('call-alert')).toBe(true);
    expect(within(banner).getByRole('button', { name: 'Dismiss' }).classList.contains('btn-secondary')).toBe(true);
  });

  for (const scheme of ['light', 'dark'] as Scheme[]) {
    it(`${scheme}: the banner's text, link and Dismiss button read on its amber`, () => {
      const banner = declared('.call-alert');
      const amber = resolve(banner.background, scheme);
      expect(ratio(resolve(banner.color, scheme), amber)).toBeGreaterThanOrEqual(AA_TEXT);
      // The link inherits the banner's colour.
      expect(declared('.call-alert .open-live').color).toBe('inherit');
      const dismiss = declared('.call-alert .btn-secondary');
      expect(ratio(resolve(dismiss.color, scheme), amber)).toBeGreaterThanOrEqual(AA_TEXT);
      expect(ratio(resolve(dismiss['border-color'], scheme), amber)).toBeGreaterThanOrEqual(AA_NON_TEXT);
    });
  }

  it('measures the failure it fixes: the plain secondary button on the amber', () => {
    const plain = declared('.btn-secondary');
    expect(ratio(resolve(plain.color, 'light'), resolve(declared('.call-alert').background, 'light'))).toBeLessThan(4);
    expect(ratio(resolve(plain.color, 'dark'), resolve(declared('.call-alert').background, 'dark'))).toBeLessThan(2);
  });
});
