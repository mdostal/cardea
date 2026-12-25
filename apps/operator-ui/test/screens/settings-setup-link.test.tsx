// The way into the setup wizard sits above the settings list (PANT-2703). Ariadne's map of the
// operator UI found "Set up another receptionist" as the 91st of 92 controls on Settings, about ten
// thousand pixels down a test install's page: finishing the wizard began with scrolling past every
// setting, and a crawler that reads a screen's first fifty controls never reached it.
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Route } from 'wouter';
import { DEVICES_PATH, SETUP_PATH, Settings } from '../../src/screens/Settings';
import { openEverySetting } from '../support/every-setting';
import { fakeServices } from '../support/render';
import { renderScreen, SLUG } from '../support/screens';
import { clientOver, ok } from '../support/wizard';

/** Many settings, as a real install shows: each row carries a "Change …" button. */
const SETTINGS = Array.from({ length: 40 }, (_, i) => ({ setting: `sample.setting_${i}`, value: String(i) }));

function precedes(first: Element, second: Element): boolean {
  return (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

describe('Settings: the way into the setup wizard', () => {
  it('comes before the first setting, right under the heading', async () => {
    const { client } = clientOver({
      'settings.show': () =>
        ok({ receptionist: SLUG, revision: 1, knowledge_entries: [], settings: SETTINGS, adapters: [] }),
      'settings.install.show': () => ok({}),
    });
    const { container } = renderScreen(
      <Route path="/settings/:page?/:capability?">
        <Settings />
      </Route>,
      { services: fakeServices({ client }), path: '/settings' },
    );
    await openEverySetting(container);
    await waitFor(() => expect(container.querySelector('[data-setting="sample.setting_39"]')).toBeTruthy());

    const setup = screen.getByRole('link', { name: 'Set up another receptionist' });
    expect(setup.getAttribute('href')).toBe(SETUP_PATH);
    expect(screen.getByRole('link', { name: 'Devices' }).getAttribute('href')).toBe(DEVICES_PATH);

    const changes = screen.getAllByRole('button', { name: /^Change / });
    expect(changes.length).toBeGreaterThanOrEqual(SETTINGS.length);
    const first = changes[0] as HTMLElement;
    expect(precedes(setup, first)).toBe(true);
    expect(precedes(screen.getByRole('heading', { level: 1, name: 'Settings' }), setup)).toBe(true);
    // Nothing a person can press sits between the heading and the link.
    const section = container.querySelector('section.settings-screen') as HTMLElement;
    const pressable = [...section.querySelectorAll('a, button, select, input, textarea')];
    expect(pressable[0]).toBe(setup);
  });
});
