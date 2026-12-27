// The way into the setup wizard sits above the settings list (PANT-2703). Ariadne's map of the
// operator UI found "Add another receptionist" as the 91st of 92 controls on Settings, about ten
// thousand pixels down a test install's page: finishing the wizard began with scrolling past every
// setting, and a crawler that reads a screen's first fifty controls never reached it.
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Route } from 'wouter';
import { DEVICES_PATH, SETUP_PATH, Settings } from '../../src/screens/Settings';
import { fakeServices } from '../support/render';
import { renderScreen, SLUG } from '../support/screens';
import { clientOver, ok } from '../support/wizard';

/** Many settings, as a real install shows: each row carries a "Change …" button. */
const SETTINGS = Array.from({ length: 40 }, (_, i) => ({ setting: `sample.setting_${i}`, value: String(i) }));

describe('Settings: the way into the setup wizard', () => {
  it('is on the first page of Settings, not under the long list of every setting', async () => {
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
    const setup = await screen.findByRole('link', { name: 'Add another receptionist' });
    expect(setup.getAttribute('href')).toBe(SETUP_PATH);
    expect(screen.getByRole('link', { name: 'Devices' }).getAttribute('href')).toBe(DEVICES_PATH);
    expect(screen.getByRole('link', { name: 'Every setting' }).getAttribute('href')).toBe('/settings/all');
    expect(container.querySelector('[data-setting="sample.setting_39"]')).toBeNull();
  });
});
